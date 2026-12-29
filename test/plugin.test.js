import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import * as plugin from '../src/index.js'

test('the host plugin registers the drop-in http provider through ctx.web', () => {
  const registrations = []
  const ctx = {
    web: {
      registerFetchProvider(provider) {
        registrations.push(provider)
        return () => {}
      },
    },
  }
  plugin.apply(ctx, { timeoutMs: 1234, userAgent: 'test-agent/1.0' })
  assert.equal(plugin.name, 'web-fetch-system-proxy')
  assert.deepEqual(plugin.inject, ['web'])
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].id, 'http')
  assert.equal(registrations[0].limits.timeoutMs, 1234)
  assert.equal(registrations[0].limits.userAgent, 'test-agent/1.0')
  assert.equal(registrations[0].description.en.includes('Windows'), true)
  assert.equal(registrations[0].available(), process.platform === 'win32')
})

test('invalid plugin configuration fails before registering a provider', () => {
  let registered = false
  assert.throws(
    () => plugin.apply({ web: { registerFetchProvider() { registered = true } } }, { timeoutMs: 0 }),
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
