import assert from 'node:assert/strict'
import test from 'node:test'
import {
  bypassesSystemProxy,
  isLoopbackHostname,
  normalizeProxyEndpoint,
  parseProxyServer,
  routeForSettings,
} from '../src/proxy-route.js'
import { ProxySettingsError } from '../src/errors.js'
import { settings } from './helpers/http-fixtures.js'

const target = (value = 'https://example.com/article') => new URL(value)

test('a disabled ProxyEnable chooses an explicit direct route', () => {
  assert.deepEqual(routeForSettings(settings({ proxyEnable: false }), target()), { kind: 'direct', reason: 'disabled' })
})

test('a bare ProxyServer value applies to http and https', () => {
  const snapshot = settings()
  assert.deepEqual(routeForSettings(snapshot, target('http://example.com/')), {
    kind: 'proxied',
    proxyUrl: 'http://127.0.0.1:3128/',
  })
  assert.deepEqual(routeForSettings(snapshot, target()), {
    kind: 'proxied',
    proxyUrl: 'http://127.0.0.1:3128/',
  })
})

test('per-protocol ProxyServer syntax selects only the configured scheme', () => {
  const snapshot = settings({ proxyServer: 'HTTP=proxy-http.test:8080; https=proxy-https.test:8443; ftp=ignored.test:21' })
  assert.equal(routeForSettings(snapshot, target('http://example.com')).proxyUrl, 'http://proxy-http.test:8080/')
  assert.equal(routeForSettings(snapshot, target()).proxyUrl, 'http://proxy-https.test:8443/')
  assert.deepEqual(
    routeForSettings(settings({ proxyServer: 'http=proxy-http.test:8080' }), target()),
    { kind: 'direct', reason: 'scheme-not-configured' },
  )
})

test('loopback is direct regardless of ProxyOverride', () => {
  const snapshot = settings({ proxyOverride: '' })
  for (const url of ['http://localhost:8080/', 'http://127.0.0.1:12/', 'http://127.9.8.7/', 'http://[::1]:9000/', 'http://[::ffff:127.0.0.1]/', 'http://0.0.0.0/']) {
    assert.deepEqual(routeForSettings(snapshot, target(url)), { kind: 'direct', reason: 'loopback' }, url)
  }
  assert.equal(isLoopbackHostname('127.999.1.1'), false)
  assert.equal(isLoopbackHostname('example.com'), false)
})

test('ProxyOverride supports exact names, wildcards, <local>, ports, and case', () => {
  const url = target('http://Api.Example.COM:8080/a')
  assert.equal(bypassesSystemProxy('api.example.com:8080', url), true)
  assert.equal(bypassesSystemProxy('api.example.com:9090', url), false)
  assert.equal(bypassesSystemProxy('*.example.com', url), true)
  assert.equal(bypassesSystemProxy('API.*', url), true)
  assert.equal(bypassesSystemProxy('*.example.com', target('http://example.com/')), false)
  assert.equal(bypassesSystemProxy('example.com', target('http://sub.example.com/')), false)
  assert.equal(bypassesSystemProxy('<local>', target('http://intranet/')), true)
  assert.equal(bypassesSystemProxy('<LOCAL>', target('http://printer.local/')), false)
  assert.equal(bypassesSystemProxy('other.test; *.example.com', url), true)
  assert.equal(bypassesSystemProxy('*', target('http://anything.example/')), true)
  assert.equal(bypassesSystemProxy('', url), false)
})

test('wildcard punctuation is literal, not executable regular expression syntax', () => {
  assert.equal(bypassesSystemProxy('a.example.com', target('http://aaexample.com/')), false)
  assert.equal(bypassesSystemProxy('proxy.test', target('http://proxyxtest/')), false)
})

test('a bypassed destination is direct before a proxy is selected', () => {
  const route = routeForSettings(settings({ proxyOverride: 'direct.example;*.corp.example' }), target('https://api.corp.example/path'))
  assert.deepEqual(route, { kind: 'direct', reason: 'bypass' })
})

test('WinINET proxy endpoints are normalized for undici', () => {
  assert.equal(normalizeProxyEndpoint('127.0.0.1:7897'), 'http://127.0.0.1:7897/')
  assert.equal(normalizeProxyEndpoint('https://proxy.example:443'), 'https://proxy.example/')
  assert.equal(normalizeProxyEndpoint('https://proxy.example:8443'), 'https://proxy.example:8443/')
  assert.equal(normalizeProxyEndpoint('[::1]:7897'), 'http://[::1]:7897/')
  assert.deepEqual(parseProxyServer('http=proxy-a.test:80;https=proxy-b.test:443'), {
    http: 'http://proxy-a.test/',
    https: 'http://proxy-b.test:443/',
  })
})

for (const endpoint of ['socks5://127.0.0.1:1080', 'socks=127.0.0.1:1080', 'http=socks5://127.0.0.1:1080']) {
  test(`SOCKS is reported as unsupported instead of silently going direct: ${endpoint}`, () => {
    const route = routeForSettings(settings({ proxyServer: endpoint }), target('http://example.com/'))
    assert.equal(route.kind, 'unsupported')
    assert.equal(route.errorCode, 'WEB_PROXY_UNSUPPORTED')
    assert.match(route.message, /SOCKS|socks/)
  })
}

for (const patch of [
  { autoConfigUrl: 'http://127.0.0.1:8080/proxy.pac' },
  { autoDetect: true },
  { proxyEnable: false, autoConfigUrl: 'http://127.0.0.1:8080/proxy.pac' },
]) {
  test('automatic proxy modes fail closed as unsupported', () => {
    const route = routeForSettings(settings(patch), target('http://example.com/'))
    assert.equal(route.kind, 'unsupported')
    assert.equal(route.errorCode, 'WEB_PROXY_UNSUPPORTED')
  })
}

test('malformed or missing enabled proxy settings are invalid, never direct', () => {
  for (const proxyServer of ['', 'http=host:1;bad', 'http://user:pass@host:80/path', 'https://', 'http://host:0']) {
    const route = routeForSettings(settings({ proxyServer }), target('http://example.com/'))
    assert.equal(route.kind, 'unsupported', proxyServer)
    assert.equal(route.errorCode, 'WEB_PROXY_SETTINGS_INVALID', proxyServer)
  }
})

test('proxy endpoint errors do not include credentials', () => {
  assert.throws(
    () => normalizeProxyEndpoint('user:secret-password@host:8080/path'),
    error => error instanceof ProxySettingsError && !error.message.includes('secret-password'),
  )
})
