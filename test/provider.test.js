import assert from 'node:assert/strict'
import test from 'node:test'
import { ProxyAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici'
import { ProxySettingsError } from '../src/errors.js'
import {
  DEFAULT_LIMITS,
  SystemProxyFetchProvider,
  resolveLimits,
  validateFetchUrl,
} from '../src/provider.js'
import { settings, startHttpProxy, startHttpServer } from './helpers/http-fixtures.js'

function viaSettings(overrides, config, readSettings) {
  return new SystemProxyFetchProvider(config, {
    readSettings: readSettings ?? (async () => settings(overrides)),
  })
}

function plain(response, body, contentType = 'text/plain; charset=utf-8', status = 200) {
  response.writeHead(status, { 'content-type': contentType })
  response.end(body)
}

function pathOf(request) {
  return new URL(request.url, 'http://proxy.fixture').pathname
}

test('enabled proxy: the real fetch goes through Windows selected proxy', async t => {
  const proxy = await startHttpProxy({
    onRequest(request, response) {
      assert.equal(request.url, 'http://public.example.test:8080/article')
      assert.equal(request.headers.host, 'public.example.test:8080')
      plain(response, '<h1>through the proxy</h1>', 'text/html; charset=utf-8')
    },
  })
  t.after(() => proxy.close())

  let reads = 0
  const provider = viaSettings({ proxyServer: `127.0.0.1:${proxy.port}` }, {}, async () => {
    reads += 1
    return settings({ proxyServer: `127.0.0.1:${proxy.port}` })
  })
  const result = await provider.fetch({ url: 'http://public.example.test:8080/article' })

  assert.equal(reads, 1)
  assert.equal(proxy.requests.length, 1)
  assert.equal(result.statusCode, 200)
  assert.equal(result.url, 'http://public.example.test:8080/article')
  assert.equal(result.body.kind, 'html')
  assert.equal(result.body.content, '<h1>through the proxy</h1>')
  assert.equal(result.truncated, false)
})

test('disabled proxy: direct explicitly ignores a proxy in the global dispatcher', async () => {
  let originHits = 0
  const origin = await startHttpServer((request, response) => {
    originHits += 1
    plain(response, 'origin-direct')
  })
  const wrongProxy = await startHttpProxy({
    onRequest(_request, response) {
      plain(response, 'wrongly-proxied')
    },
  })
  const fallback = new ProxyAgent(wrongProxy.url)
  const previous = getGlobalDispatcher()
  setGlobalDispatcher(fallback)
  try {
    const provider = viaSettings({ proxyEnable: false, proxyServer: wrongProxy.url }, { timeoutMs: 5000 })
    const local = await provider.fetch({ url: `${origin.url}/resource` })
    assert.equal(local.body.content, 'origin-direct')
    assert.equal(local.statusCode, 200)

    await assert.rejects(
      provider.fetch({ url: 'http://must-be-direct.invalid/resource' }),
      error => error.name === 'WebError' && error.code === 'WEB_FETCH_DNS_FAILED',
    )
    assert.equal(wrongProxy.requests.length, 0, 'neither request used the process-wide proxy')
    assert.equal(originHits, 1)
  } finally {
    setGlobalDispatcher(previous)
    await fallback.close()
    await wrongProxy.close()
    await origin.close()
  }
})

test('an unreachable configured proxy fails instead of falling back to a direct connection', async t => {
  const proxy = await startHttpProxy()
  const port = proxy.port
  await proxy.close()
  const provider = viaSettings({ proxyServer: `127.0.0.1:${port}` }, { timeoutMs: 5000 })
  await assert.rejects(
    provider.fetch({ url: 'http://unreachable-proxy-case.invalid/resource' }),
    error => error.name === 'WebError' && error.code === 'WEB_FETCH_CONNECTION_REFUSED',
  )
})

test('HTTPS targets send CONNECT to the selected proxy', async t => {
  const proxy = await startHttpProxy({
    onConnect(_request, socket) {
      socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    },
  })
  t.after(() => proxy.close())
  const provider = viaSettings({ proxyServer: `127.0.0.1:${proxy.port}` }, { timeoutMs: 5000 })

  await assert.rejects(
    provider.fetch({ url: 'https://secure.example.test/private' }),
    error => error.name === 'WebError' && error.code.startsWith('WEB_FETCH_'),
  )
  assert.deepEqual(proxy.connects.map(item => item.url), ['secure.example.test:443'])
  assert.equal(proxy.requests.length, 0)
})

test('settings are read afresh for every fetch, including after proxy is turned off', async t => {
  let enabled = true
  let reads = 0
  const proxy = await startHttpProxy({
    onRequest(_request, response) {
      plain(response, 'first call proxied')
    },
  })
  t.after(() => proxy.close())
  const provider = viaSettings({}, { timeoutMs: 5000 }, async () => {
    reads += 1
    return settings({ proxyEnable: enabled, proxyServer: `127.0.0.1:${proxy.port}` })
  })

  const proxied = await provider.fetch({ url: 'http://proxy-toggle.example.test/' })
  assert.equal(proxied.body.content, 'first call proxied')

  enabled = false
  await assert.rejects(
    provider.fetch({ url: 'http://toggled-off.invalid/' }),
    error => error.name === 'WebError' && error.code === 'WEB_FETCH_DNS_FAILED',
  )
  assert.equal(reads, 2)
  assert.equal(proxy.requests.length, 1)
})

test('same-origin redirects stay on the proxy; cross-origin and over-budget hops are blocked', async t => {
  const proxy = await startHttpProxy({
    onRequest(request, response) {
      const path = pathOf(request)
      if (path === '/start') {
        response.writeHead(302, { location: '/final' })
        response.end()
      } else if (path === '/final') {
        plain(response, 'redirect destination')
      } else if (path === '/cross') {
        response.writeHead(302, { location: 'https://other.example.test/' })
        response.end()
      } else if (path === '/missing') {
        plain(response, 'not here', 'text/plain', 404)
      }
    },
  })
  t.after(() => proxy.close())
  let reads = 0
  const provider = viaSettings({ proxyServer: `127.0.0.1:${proxy.port}` }, { timeoutMs: 5000 }, async () => {
    reads += 1
    return settings({ proxyServer: `127.0.0.1:${proxy.port}` })
  })

  const ok = await provider.fetch({ url: 'http://redirect.example.test/start' })
  assert.equal(ok.url, 'http://redirect.example.test/final')
  assert.equal(ok.body.content, 'redirect destination')
  assert.equal(reads, 1, 'registry is read once for the whole redirect chain')

  await assert.rejects(
    provider.fetch({ url: 'http://redirect.example.test/cross' }),
    error => error.name === 'WebError' && error.code === 'WEB_REDIRECT_BLOCKED',
  )
  const notFound = await provider.fetch({ url: 'http://redirect.example.test/missing' })
  assert.equal(notFound.statusCode, 404)
  assert.equal(notFound.body.content, 'not here')

  const zero = viaSettings({ proxyServer: `127.0.0.1:${proxy.port}` }, { timeoutMs: 5000, maxRedirects: 0 })
  await assert.rejects(
    zero.fetch({ url: 'http://redirect.example.test/start' }),
    error => error.name === 'WebError' && error.code === 'WEB_REDIRECT_BLOCKED',
  )
  assert.equal(proxy.requests.filter(item => item.url.endsWith('/final')).length, 1)
})

test('response size, character, type, and charset limits match the web fetch contract', async t => {
  const proxy = await startHttpProxy({
    onRequest(request, response) {
      const path = pathOf(request)
      if (path === '/declared') {
        response.writeHead(200, { 'content-type': 'text/plain', 'content-length': '20' })
        response.end('01234567890123456789')
      } else if (path === '/stream') {
        response.writeHead(200, { 'content-type': 'text/plain' })
        response.write('abcdefghij')
        response.end('klmnopqrst')
      } else if (path === '/chars') {
        plain(response, '你好世界')
      } else if (path === '/pdf') {
        plain(response, '%PDF-bytes', 'application/pdf')
      } else if (path === '/structured') {
        plain(response, '{"ok":true}', 'application/problem+json; charset=utf-8')
      }
    },
  })
  t.after(() => proxy.close())
  const limits = { proxyServer: `127.0.0.1:${proxy.port}`, maxResponseBytes: 12, maxBodyChars: 50 }
  const provider = viaSettings({ proxyServer: `127.0.0.1:${proxy.port}` }, limits)
  const at = path => `http://limits.example.test${path}`

  await assert.rejects(provider.fetch({ url: at('/declared') }), error => error.code === 'WEB_FETCH_TOO_LARGE')
  const streamed = await provider.fetch({ url: at('/stream') })
  assert.equal(streamed.body.content, 'abcdefghijkl')
  assert.equal(streamed.truncated, true)

  const compact = viaSettings({ proxyServer: `127.0.0.1:${proxy.port}` }, { maxBodyChars: 2 })
  const chars = await compact.fetch({ url: at('/chars') })
  assert.equal(chars.body.content, '你好')
  assert.equal(chars.truncated, true)

  const structured = await provider.fetch({ url: at('/structured') })
  assert.equal(structured.body.kind, 'text')
  assert.equal(structured.body.content, '{"ok":true}')
  await assert.rejects(compact.fetch({ url: at('/pdf') }), error => error.code === 'WEB_UNSUPPORTED_CONTENT_TYPE')
})

test('timeout and caller cancellation have distinct stable error codes and clean up the request', async t => {
  const proxy = await startHttpProxy({
    onRequest(_request, _response) {
      // Deliberately never respond. The provider must abort and close its agent.
    },
  })
  t.after(() => proxy.close())

  const timed = viaSettings({ proxyServer: `127.0.0.1:${proxy.port}` }, { timeoutMs: 60 })
  await assert.rejects(timed.fetch({ url: 'http://slow.example.test/' }), error => error.code === 'WEB_FETCH_TIMEOUT')

  const controller = new AbortController()
  const aborted = viaSettings({ proxyServer: `127.0.0.1:${proxy.port}` }, { timeoutMs: 5000 })
  const pending = aborted.fetch({ url: 'http://slow.example.test/' }, controller.signal)
  setTimeout(() => controller.abort(), 30)
  await assert.rejects(pending, error => error.code === 'WEB_ABORTED')
  assert.ok(proxy.requests.length >= 2)
})

test('invalid URLs are rejected before the registry or any network is touched', async () => {
  let reads = 0
  const provider = viaSettings({}, {}, async () => {
    reads += 1
    return settings()
  })
  for (const url of ['ftp://example.com/file', 'mailto:user@example.com', 'https://user:pass@example.com/']) {
    await assert.rejects(provider.fetch({ url }), error => error.name === 'WebError' && error.code.startsWith('WEB_'))
  }
  await assert.rejects(provider.fetch({ url: 'https://example.com/' + 'a'.repeat(2100) }), error => error.code === 'WEB_INVALID_URL')
  assert.equal(reads, 0)
  assert.throws(() => validateFetchUrl('file:///etc/passwd'), error => error.code === 'WEB_INVALID_URL')
  assert.throws(() => validateFetchUrl('https://user:pass@example.com/'), error => error.code === 'WEB_BLOCKED_URL')
})

test('settings failures and unsupported proxy modes are surfaced, not hidden as direct', async () => {
  const cases = [
    [new ProxySettingsError('registry unavailable', 'unavailable'), 'WEB_PROXY_SETTINGS_UNAVAILABLE'],
    [new ProxySettingsError('bad proxy value', 'invalid'), 'WEB_PROXY_SETTINGS_INVALID'],
    [new ProxySettingsError('not Windows', 'unsupported'), 'WEB_PROXY_UNSUPPORTED'],
  ]
  for (const [failure, expected] of cases) {
    const provider = viaSettings({}, {}, async () => { throw failure })
    await assert.rejects(provider.fetch({ url: 'https://example.com/' }), error => error.code === expected)
  }
  const socks = viaSettings({ proxyServer: 'socks5://127.0.0.1:1080' })
  await assert.rejects(socks.fetch({ url: 'https://example.com/' }), error => error.code === 'WEB_PROXY_UNSUPPORTED')
  const pac = viaSettings({ autoConfigUrl: 'http://pac.example/proxy.pac' })
  await assert.rejects(pac.fetch({ url: 'https://example.com/' }), error => error.code === 'WEB_PROXY_UNSUPPORTED')
})

test('limit validation is strict and defaults match the shipped provider', () => {
  assert.equal(DEFAULT_LIMITS.timeoutMs, 30_000)
  assert.equal(DEFAULT_LIMITS.maxResponseBytes, 5_000_000)
  for (const invalid of [
    { maxResponseBytes: 0 },
    { maxBodyChars: Number.NaN },
    { timeoutMs: 2_147_483_648 },
    { maxRedirects: -1 },
    { maxRedirects: 1.5 },
    { userAgent: ' ' },
  ]) {
    assert.throws(() => resolveLimits(invalid), TypeError)
  }
})
