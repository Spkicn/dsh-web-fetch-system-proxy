/**
 * Read the current user's static WinINET proxy settings on Windows. No values
 * are cached: a change in Settings takes effect on the next web_fetch call.
 */

import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { ProxySettingsError } from './errors.js'

/** The registry key edited by Windows Settings → Network & Internet → Proxy. */
export const WININET_SETTINGS_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'

const defaultExecFile = promisify(execFile)

/**
 * Parse `reg.exe query <key>` output into a value-name → raw-data map.
 * Only value rows are returned; the key header and blank lines are ignored.
 * @param {string} output stdout from reg.exe
 * @returns {Record<string, string>}
 */
export function parseRegistryQuery(output) {
  /** @type {Record<string, string>} */
  const values = {}
  const lines = String(output).replace(/^\uFEFF/, '').split(/\r?\n/)
  for (const line of lines) {
    const match = /^\s+(\S+)\s+(REG_[A-Z0-9_]+)(?:\s+(.*))?$/.exec(line)
    if (match === null) continue
    values[match[1]] = (match[3] ?? '').trimEnd()
  }
  return values
}

function parseDword(values, name) {
  const raw = values[name]
  if (raw === undefined || raw === '') return undefined
  const match = /^(?:0x([0-9a-f]+)|(\d+))$/i.exec(raw.trim())
  if (match === null) throw new ProxySettingsError(`Windows registry value ${name} is not a valid DWORD`, 'invalid')
  const value = Number.parseInt(match[1] ?? match[2], match[1] === undefined ? 10 : 16)
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new ProxySettingsError(`Windows registry value ${name} is outside the DWORD range`, 'invalid')
  }
  return value
}

/**
 * Turn a parsed registry snapshot into the small settings object consumed by
 * `routeForSettings`.
 * @param {Record<string, string>} values
 * @param {string} [platform]
 */
export function settingsFromRegistryValues(values, platform = process.platform) {
  if (platform !== 'win32') {
    throw new ProxySettingsError('Windows system proxy discovery is only available on Windows', 'unsupported')
  }
  const enabled = parseDword(values, 'ProxyEnable') ?? 0
  if (enabled !== 0 && enabled !== 1) {
    throw new ProxySettingsError('Windows registry value ProxyEnable is neither 0 nor 1', 'invalid')
  }
  const autoDetect = parseDword(values, 'AutoDetect') ?? 0
  return {
    proxyEnable: enabled === 1,
    proxyServer: values.ProxyServer ?? '',
    proxyOverride: values.ProxyOverride ?? '',
    autoConfigUrl: values.AutoConfigURL ?? '',
    autoDetect: autoDetect !== 0,
  }
}

function registryExecutable(env) {
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir
  return typeof systemRoot === 'string' && systemRoot !== ''
    ? path.join(systemRoot, 'System32', 'reg.exe')
    : 'reg.exe'
}

/**
 * Query the current user's static proxy settings with the operating system's
 * own `reg.exe`. The command and arguments are fixed; no request-controlled
 * value ever reaches the child process.
 *
 * @param {object} [options]
 * @param {AbortSignal} [options.signal] cancels the short-lived registry query
 * @param {typeof defaultExecFile} [options.execFile] injectable for tests
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {NodeJS.Platform} [options.platform]
 */
export async function readWindowsProxySettings({
  signal,
  execFile: run = defaultExecFile,
  env = process.env,
  platform = process.platform,
} = {}) {
  if (platform !== 'win32') {
    throw new ProxySettingsError('Windows system proxy discovery is only available on Windows', 'unsupported')
  }
  let stdout
  try {
    const result = await run(registryExecutable(env), ['query', WININET_SETTINGS_KEY], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3000,
      maxBuffer: 65_536,
      signal,
    })
    stdout = result.stdout
  } catch (error) {
    const detail = error instanceof Error ? error.message.split(/\r?\n/, 1)[0].slice(0, 240) : 'unknown error'
    throw new ProxySettingsError(`could not query Windows proxy settings: ${detail}`, 'unavailable', { cause: error })
  }
  return settingsFromRegistryValues(parseRegistryQuery(stdout), platform)
}
