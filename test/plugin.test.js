import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import * as plugin from '../src/index.js'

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
    plugin.apply(harness.ctx, { timeoutMs: 1234, userAgent: 'test-agent/1.0', modelApiProxy: 'system' })
    assert.equal(plugin.name, 'web-fetch-system-proxy')
    assert.deepEqual(plugin.inject, ['web'])
    assert.equal(harness.registrations.length, 1)
    assert.equal(harness.registrations[0].id, 'http')
    assert.equal(harness.registrations[0].limits.timeoutMs, 1234)
    assert.equal(harness.registrations[0].limits.userAgent, 'test-agent/1.0')
    assert.equal(harness.registrations[0].description.en.includes('Windows'), true)
    assert.equal(harness.registrations[0].available(), process.platform === 'win32')
    assert.equal(harness.listeners.get('llm/stream')?.length, 1)
    assert.equal(plugin.resolveModelApiProxy(plugin.Config({}).modelApiProxy).mode, 'direct')
    assert.equal(plugin.resolveModelApiProxy(plugin.Config({ modelApiProxy: 'system' }).modelApiProxy).mode, 'system')
    assert.equal(plugin.resolveModelApiProxy(plugin.Config({ modelApiProxy: 7890 }).modelApiProxy).proxyUrl, 'http://127.0.0.1:7890/')
    assert.notEqual(globalThis.fetch, originalFetch)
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
  assert.equal(registered, false)
})

test('the bundle patch replaces the shipped backend without overriding the web service row', async () => {
  const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /id: web-fetch-http\s+name: "@deepseek-ai\/dsh-web-fetch-http"\s+disabled: true/)
  assert.match(patch, /id: web-fetch-system-proxy\s+name: dsh-web-fetch-system-proxy/)
  assert.doesNotMatch(patch, /^\s*- id: web\s*$/m)
})
