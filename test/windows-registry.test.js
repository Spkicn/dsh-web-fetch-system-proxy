import assert from 'node:assert/strict'
import test from 'node:test'
import { ProxySettingsError } from '../src/errors.js'
import {
  WININET_SETTINGS_KEY,
  parseRegistryQuery,
  readWindowsProxySettings,
  settingsFromRegistryValues,
} from '../src/windows-registry.js'

const sample = [
  '',
  `HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings`,
  '    ProxyEnable    REG_DWORD    0x1',
  '    ProxyServer    REG_SZ    127.0.0.1:7897',
  '    ProxyOverride  REG_SZ    <local>;127.*;*.corp.example',
  '    AutoConfigURL    REG_SZ    http://pac.example/proxy.pac',
  '',
].join('\r\n')

test('reg.exe output is parsed by value name without touching the real registry', () => {
  assert.deepEqual(parseRegistryQuery(sample), {
    ProxyEnable: '0x1',
    ProxyServer: '127.0.0.1:7897',
    ProxyOverride: '<local>;127.*;*.corp.example',
    AutoConfigURL: 'http://pac.example/proxy.pac',
  })
})

test('registry values become the routing snapshot and keep ProxyEnable and AutoDetect distinct', () => {
  const parsed = parseRegistryQuery(sample)
  assert.deepEqual(settingsFromRegistryValues(parsed, 'win32'), {
    proxyEnable: true,
    proxyServer: '127.0.0.1:7897',
    proxyOverride: '<local>;127.*;*.corp.example',
    autoConfigUrl: 'http://pac.example/proxy.pac',
    autoDetect: false,
  })
  assert.equal(settingsFromRegistryValues({ ProxyEnable: '0x0', ProxyServer: 'ignored:1' }, 'win32').proxyEnable, false)
  assert.equal(settingsFromRegistryValues({}, 'win32').proxyEnable, false)
  assert.equal(settingsFromRegistryValues({ ProxyEnable: '1', AutoDetect: '1' }, 'win32').autoDetect, true)
  assert.equal(settingsFromRegistryValues({ ProxyEnable: '0x1', ProxyEnableUpper: 'x' }, 'win32').proxyEnable, true)
})

test('an invalid DWORD or non-Windows platform is reported explicitly', () => {
  assert.throws(
    () => settingsFromRegistryValues({ ProxyEnable: 'yes' }, 'win32'),
    error => error instanceof ProxySettingsError && error.kind === 'invalid',
  )
  assert.throws(
    () => settingsFromRegistryValues({ ProxyEnable: '0x2' }, 'win32'),
    error => error instanceof ProxySettingsError && error.kind === 'invalid',
  )
  assert.throws(
    () => settingsFromRegistryValues({}, 'linux'),
    error => error instanceof ProxySettingsError && error.kind === 'unsupported',
  )
})

test('the default reader invokes reg.exe with fixed arguments and an abortable short timeout', async () => {
  let invocation
  const snapshot = await readWindowsProxySettings({
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows' },
    execFile: async (command, args, options) => {
      invocation = { command, args, options }
      return { stdout: sample, stderr: '' }
    },
  })
  assert.equal(invocation.command, 'C:\\Windows\\System32\\reg.exe')
  assert.deepEqual(invocation.args, ['query', WININET_SETTINGS_KEY])
  assert.equal(invocation.options.windowsHide, true)
  assert.equal(invocation.options.timeout, 3000)
  assert.equal(snapshot.proxyEnable, true)
})

test('a failed registry query becomes an unavailable settings error with bounded text', async () => {
  await assert.rejects(
    readWindowsProxySettings({
      platform: 'win32',
      execFile: async () => {
        throw new Error('access denied\r\nsecond line that must not be included')
      },
    }),
    error => error instanceof ProxySettingsError
      && error.kind === 'unavailable'
      && error.message.includes('access denied')
      && !error.message.includes('second line'),
  )
})

test('non-Windows never starts reg.exe', async () => {
  let called = false
  await assert.rejects(
    readWindowsProxySettings({ platform: 'linux', execFile: async () => { called = true } }),
    error => error instanceof ProxySettingsError && error.kind === 'unsupported',
  )
  assert.equal(called, false)
})

test('reads the current user registry on Windows without changing it', { skip: process.platform !== 'win32' }, async () => {
  const snapshot = await readWindowsProxySettings()
  assert.equal(typeof snapshot.proxyEnable, 'boolean')
  assert.equal(typeof snapshot.proxyServer, 'string')
  assert.equal(typeof snapshot.proxyOverride, 'string')
  assert.equal(typeof snapshot.autoConfigUrl, 'string')
  assert.equal(typeof snapshot.autoDetect, 'boolean')
})
