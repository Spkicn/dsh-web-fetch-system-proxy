import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import * as plugin from '../src/index.js'
import { startHttpProxy, startHttpServer } from './helpers/http-fixtures.js'

function createContext() {
  const registrations = []
  const listeners = new Map()
  const cleanups = []
  const ctx = {
    web: {
      registerFetchProvider(provider) {
        registrations.push(provider)
        return () => {}
      },
    },
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const current = listeners.get(event) ?? []
        const index = current.indexOf(listener)
        if (index !== -1) current.splice(index, 1)
      }
    },
    effect(factory) {
      const cleanup = factory()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return () => {}
    },
  }
  return {
    ctx,
    registrations,
    listeners,
    async dispose() {
      for (const cleanup of cleanups.reverse()) await cleanup()
      cleanups.length = 0
      listeners.clear()
    },
  }
}

test('the host plugin registers the http provider and the model stream listener', async () => {
  const harness = createContext()
  const originalFetch = globalThis.fetch
  try {
    const config = plugin.Config({ timeoutMs: 1234, userAgent: 'test-agent/1.0', modelApiProxy: 'system' })
    plugin.apply(harness.ctx, config)
    assert.equal(plugin.name, 'web-fetch-system-proxy')
    assert.deepEqual(plugin.inject, ['web'])
    assert.equal(harness.registrations.length, 1)
    assert.equal(harness.registrations[0].id, 'http')
    assert.equal(harness.registrations[0].limits.timeoutMs, 1234)
    assert.equal(harness.registrations[0].limits.userAgent, 'test-agent/1.0')
    assert.equal(harness.registrations[0].description.en.includes('Windows'), true)
    assert.equal(harness.registrations[0].available(), process.platform === 'win32')
    assert.equal(harness.listeners.get('llm/stream')?.length, 1)
    assert.equal(typeof config.modelApiProxy.get, 'function')
    assert.equal(config.modelApiProxy.get(), 'system')
    for (const field of ['maxResponseBytes', 'maxBodyChars', 'timeoutMs', 'maxRedirects', 'userAgent']) {
      assert.equal(typeof config[field]?.get, 'undefined', `${field} stays an ordinary field`)
    }
    assert.equal(plugin.Config.dict.modelApiProxy.meta.volatile, true)
    assert.equal(plugin.resolveModelApiProxy(plugin.Config({}).modelApiProxy.get()).mode, 'direct')
    assert.equal(plugin.resolveModelApiProxy(plugin.Config({ modelApiProxy: 7890 }).modelApiProxy.get()).proxyUrl, 'http://127.0.0.1:7890/')
    assert.notEqual(globalThis.fetch, originalFetch)
  } finally {
    await harness.dispose()
    assert.equal(globalThis.fetch, originalFetch)
  }
})

test('a volatile modelApiProxy update applies to the next stream without remounting, and an invalid live value fails closed', async t => {
  let directHits = 0
  let proxyHits = 0
  const origin = await startHttpServer((_request, response) => {
    directHits += 1
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('live-direct')
  })
  t.after(() => origin.close())
  const proxy = await startHttpProxy({
    onRequest(_request, response) {
      proxyHits += 1
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end('live-proxy')
    },
  })
  t.after(() => proxy.close())
  const harness = createContext()
  const originalFetch = globalThis.fetch
  try {
    const config = plugin.Config({ modelApiProxy: 'direct' })
    const write = Reflect.ownKeys(config.modelApiProxy).find(key =>
      typeof key === 'symbol' && key.description === 'cosmokit.volatile.write')
    assert.equal(typeof write, 'symbol', 'DSH supplies a stable writable volatile reference')
    plugin.apply(harness.ctx, config)
    const listener = harness.listeners.get('llm/stream')[0]
    const consumeModel = async () => {
      let result = ''
      for await (const chunk of listener({}, async function* () {
        yield await (await globalThis.fetch(`${origin.url}/v1/chat/completions`)).text()
      })) result += chunk
      return result
    }

    assert.equal(await consumeModel(), 'live-direct')
    assert.equal(directHits, 1)
    assert.equal(proxyHits, 0)

    // This is the write DSH's Loader performs for a volatile-only settings update.
    config.modelApiProxy[write](String(proxy.port))
    assert.equal(await consumeModel(), 'live-proxy')
    assert.equal(directHits, 1)
    assert.equal(proxyHits, 1)

    config.modelApiProxy[write]('socks5://127.0.0.1:1080')
    await assert.rejects(consumeModel(), error =>
      error instanceof plugin.WebFetchError
      && error.code === 'WEB_PROXY_SETTINGS_INVALID'
      && error.message.startsWith('model API proxy: invalid configuration:'))

    // The invalid live value did not silently fall back to direct.
    assert.equal(directHits, 1)
    assert.equal(proxyHits, 1)
    assert.equal(harness.listeners.get('llm/stream')[0], listener)
    assert.equal(harness.registrations.length, 1)
  } finally {
    await harness.dispose()
    assert.equal(globalThis.fetch, originalFetch)
  }
})

test('invalid plugin configuration fails before registering a provider', () => {
  let registered = false
  assert.throws(
    () => plugin.apply({ web: { registerFetchProvider() { registered = true } } }, { timeoutMs: 0 }),
    TypeError,
  )
  assert.throws(
    () => plugin.apply({ web: { registerFetchProvider() { registered = true } } }, { modelApiProxy: 'socks5://127.0.0.1:1080' }),
    TypeError,
  )
  assert.throws(
    () => plugin.apply({ web: { registerFetchProvider() { registered = true } } }, plugin.Config({ modelApiProxy: 'socks5://127.0.0.1:1080' })),
    TypeError,
  )
  assert.equal(registered, false)
})

test('the bundle patch replaces the shipped backend without overriding the web service row', async () => {
  const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /id: web-fetch-http\s+name: "@deepseek-ai\/dsh-web-fetch-http"\s+disabled: true/)
  assert.match(patch, /id: web-fetch-system-proxy\s+name: dsh-web-fetch-system-proxy/)
  assert.doesNotMatch(patch, /^\s*- id: web\s*$/m)
})
