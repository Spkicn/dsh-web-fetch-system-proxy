import assert from 'node:assert/strict'
import test from 'node:test'
import { WebFetchError } from '../src/errors.js'
import {
  DEFAULT_MODEL_API_PROXY,
  ModelFetchScope,
  createModelApiRouting,
  resolveModelApiProxy,
} from '../src/model-api-proxy.js'
import { settings, startHttpProxy, startHttpServer } from './helpers/http-fixtures.js'

function fixed(port) {
  return resolveModelApiProxy(port)
}

function system(readSettings) {
  return createModelApiRouting(resolveModelApiProxy('system'), { readSettings })
}

async function consume(routing, next) {
  let result = ''
  for await (const chunk of routing.handleStream({ provider: 'test', model: 'test-model' }, next)) result += chunk
  return result
}

/** Simulate a model SDK: its async generator reads whatever globalThis.fetch is then. */
async function* oneRequest(url, init) {
  const response = await globalThis.fetch(url, init)
  yield await response.text()
}

test('modelApiProxy accepts direct, system, a fixed local port, and fixed HTTP(S) URLs', () => {
  assert.equal(DEFAULT_MODEL_API_PROXY, 'direct')
  for (const value of [undefined, null, '', 'direct', 'DIRECT', 'off', 'none']) {
    assert.deepEqual(resolveModelApiProxy(value), { mode: 'direct' }, String(value))
  }
  assert.deepEqual(resolveModelApiProxy('system'), { mode: 'system' })
  assert.deepEqual(resolveModelApiProxy('SYSTEM'), { mode: 'system' })
  assert.deepEqual(resolveModelApiProxy(7890), { mode: 'fixed', proxyUrl: 'http://127.0.0.1:7890/' })
  assert.deepEqual(resolveModelApiProxy('7890'), { mode: 'fixed', proxyUrl: 'http://127.0.0.1:7890/' })
  assert.deepEqual(resolveModelApiProxy('http://127.0.0.1:7891'), { mode: 'fixed', proxyUrl: 'http://127.0.0.1:7891/' })
  assert.deepEqual(resolveModelApiProxy('https://proxy.example:8443'), { mode: 'fixed', proxyUrl: 'https://proxy.example:8443/' })
})

test('modelApiProxy rejects malformed ports, unsupported schemes, paths, and non-string values', () => {
  for (const value of [0, 65_536, 1.5, '0', '65536', -1]) {
    assert.throws(() => resolveModelApiProxy(value), TypeError, String(value))
  }
  for (const value of ['socks5://127.0.0.1:1080', '7931/path', 'not-a-proxy', true, {}]) {
    assert.throws(() => resolveModelApiProxy(value), TypeError, String(value))
  }
})

test('direct mode sends model SDK fetch to the origin and ignores the prior global fetch', async () => {
  let posts = 0
  const origin = await startHttpServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    if (request.method === 'POST' && body === '{"ping":true}') posts += 1
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('direct-model-response')
  })
  const actualFetch = globalThis.fetch
  let sentinelCalls = 0
  const sentinel = async () => {
    sentinelCalls += 1
    return new Response('sentinel')
  }
  globalThis.fetch = sentinel
  const routing = createModelApiRouting(resolveModelApiProxy('direct'), {
    readSettings: async () => { throw new Error('direct mode must not read the registry') },
  })
  try {
    const result = await consume(routing, () => oneRequest(`${origin.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"ping":true}',
    }))
    assert.equal(result, 'direct-model-response')
    assert.equal(posts, 1)
    assert.equal(sentinelCalls, 0)

    // The adapter is transparent outside a model stream and delegates to the
    // exact fetch function that existed before installation.
    assert.equal(await (await globalThis.fetch('http://outside.example/')).text(), 'sentinel')
    assert.equal(sentinelCalls, 1)
  } finally {
    routing.dispose()
    assert.equal(globalThis.fetch, sentinel)
    globalThis.fetch = actualFetch
    await origin.close()
  }
})

test('system mode follows the Windows snapshot once per model stream and refreshes on the next stream', async t => {
  let reads = 0
  let enabled = true
  const proxy = await startHttpProxy({
    async onRequest(request, response) {
      let body = ''
      for await (const chunk of request) body += chunk
      assert.equal(request.method, 'POST')
      assert.equal(request.url, 'http://model.example.test/v1/chat/completions')
      assert.equal(body, '{"messages":[]}')
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end('system-proxy-model-response')
    },
  })
  t.after(() => proxy.close())
  let originHits = 0
  const origin = await startHttpServer((_request, response) => {
    originHits += 1
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('direct-after-toggle')
  })
  t.after(() => origin.close())

  const routing = system(async () => {
    reads += 1
    return settings({ proxyEnable: enabled, proxyServer: `127.0.0.1:${proxy.port}` })
  })
  try {
    const result = await consume(routing, async function* () {
      // Two HTTP calls inside one inference scope reuse one snapshot/dispatcher.
      const first = await globalThis.fetch('http://model.example.test/v1/chat/completions', {
        method: 'POST',
        body: '{"messages":[]}',
      })
      const firstBody = await first.text()
      const second = await globalThis.fetch('http://model.example.test/v1/chat/completions', {
        method: 'POST',
        body: '{"messages":[]}',
      })
      yield firstBody
      yield await second.text()
    })
    assert.equal(result, 'system-proxy-model-response'.repeat(2))
    assert.equal(reads, 1)
    assert.equal(proxy.requests.length, 2)

    enabled = false
    const direct = await consume(routing, () => oneRequest(origin.url, { method: 'GET' }))
    assert.equal(direct, 'direct-after-toggle')
    assert.equal(reads, 2)
    assert.equal(proxy.requests.length, 2)
    assert.equal(originHits, 1)
  } finally {
    routing.dispose()
  }
})

test('fixed port and fixed URL routes divert model traffic to that proxy without consulting Windows', async t => {
  let reads = 0
  const seen = []
  const proxy = await startHttpProxy({
    onRequest(request, response) {
      seen.push({ method: request.method, url: request.url })
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end('fixed-proxy-model-response')
    },
  })
  t.after(() => proxy.close())
  const readSettings = async () => {
    reads += 1
    return settings({ proxyEnable: false })
  }

  for (const config of [fixed(proxy.port), fixed(`http://127.0.0.1:${proxy.port}`)]) {
    const routing = createModelApiRouting(config, { readSettings })
    try {
      const result = await consume(routing, () => oneRequest(`http://fixed-target.example.test:${proxy.port}/v1/chat/completions`, { method: 'POST' }))
      assert.equal(result, 'fixed-proxy-model-response')
    } finally {
      routing.dispose()
    }
  }
  assert.equal(reads, 0)
  assert.deepEqual(seen.map(item => item.method), ['POST', 'POST'])
  assert.equal(seen.every(item => item.url.startsWith('http://fixed-target.example.test')), true)
})

test('parallel model streams keep direct and fixed routes isolated and outside calls stay untouched', async t => {
  let directHits = 0
  const origin = await startHttpServer((_request, response) => {
    directHits += 1
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('parallel-direct')
  })
  t.after(() => origin.close())
  const proxy = await startHttpProxy({
    onRequest(_request, response) {
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end('parallel-fixed')
    },
  })
  t.after(() => proxy.close())

  const actualFetch = globalThis.fetch
  let sentinelCalls = 0
  const sentinel = async () => {
    sentinelCalls += 1
    await new Promise(resolve => setTimeout(resolve, 5))
    return new Response('parallel-outside')
  }
  globalThis.fetch = sentinel
  const directRouting = createModelApiRouting(resolveModelApiProxy('direct'))
  const fixedRouting = createModelApiRouting(fixed(proxy.port), { readSettings: async () => settings({ proxyEnable: false }) })
  try {
    const direct = consume(directRouting, async function* () {
      await new Promise(resolve => setTimeout(resolve, 25))
      yield await (await globalThis.fetch(`${origin.url}/direct-stream`)).text()
    })
    const proxied = consume(fixedRouting, async function* () {
      await new Promise(resolve => setTimeout(resolve, 10))
      yield await (await globalThis.fetch('http://parallel-fixed.example.test/v1')).text()
    })
    const outside = (async () => {
      await new Promise(resolve => setTimeout(resolve, 2))
      return await (await globalThis.fetch('http://outside-while-streams-active.example.test/')).text()
    })()

    assert.deepEqual(await Promise.all([direct, proxied, outside]), ['parallel-direct', 'parallel-fixed', 'parallel-outside'])
    assert.equal(directHits, 1)
    assert.equal(proxy.requests.length, 1)
    assert.equal(sentinelCalls, 1)
  } finally {
    directRouting.dispose()
    // Another installed controller still needs the shared adapter.
    assert.notEqual(globalThis.fetch, sentinel)
    fixedRouting.dispose()
    assert.equal(globalThis.fetch, sentinel)
    globalThis.fetch = actualFetch
  }
})

test('a live config getter is read at stream start and an in-flight stream keeps its captured route', async t => {
  let originHits = 0
  let proxyHits = 0
  const origin = await startHttpServer((_request, response) => {
    originHits += 1
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('captured-direct')
  })
  t.after(() => origin.close())
  const proxy = await startHttpProxy({
    onRequest(_request, response) {
      proxyHits += 1
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end('updated-proxy')
    },
  })
  t.after(() => proxy.close())

  let reads = 0
  let current = 'direct'
  const routing = createModelApiRouting(() => {
    reads += 1
    return resolveModelApiProxy(current)
  })
  try {
    let release
    const gate = new Promise(resolve => { release = resolve })
    const first = consume(routing, async function* () {
      await gate
      yield await (await globalThis.fetch(`${origin.url}/v1/captured`)).text()
    })
    // The listener has already read and captured its config before awaiting
    // the first provider pull. Updating the live value must not retarget it.
    current = String(proxy.port)
    release()
    assert.equal(await first, 'captured-direct')
    assert.equal(reads, 1)
    assert.equal(originHits, 1)
    assert.equal(proxyHits, 0)

    assert.equal(await consume(routing, () => oneRequest(`${origin.url}/v1/next`)), 'updated-proxy')
    assert.equal(reads, 2)
    assert.equal(originHits, 1)
    assert.equal(proxyHits, 1)

    current = 'not-a-proxy'
    await assert.rejects(
      consume(routing, () => oneRequest(`${origin.url}/v1/invalid`)),
      error => error instanceof WebFetchError && error.code === 'WEB_PROXY_SETTINGS_INVALID',
    )
    assert.equal(reads, 3)
    assert.equal(originHits, 1)
    assert.equal(proxyHits, 1)
  } finally {
    routing.dispose()
  }
})

test('a failing stream rejects visibly; a cancelled stream releases its scope; dispose restores original fetch', async () => {
  const actualFetch = globalThis.fetch
  const sentinel = async () => new Response('outside')
  globalThis.fetch = sentinel
  const routing = system(async () => settings({ proxyEnable: false, autoConfigUrl: 'http://pac.example/proxy.pac' }))
  try {
    await assert.rejects(
      consume(routing, () => oneRequest('https://model.example.test/v1/chat/completions')),
      error => error instanceof WebFetchError && error.code === 'WEB_PROXY_UNSUPPORTED' && error.message.startsWith('model API proxy:'),
    )
    assert.equal(await (await globalThis.fetch('http://outside.example/')).text(), 'outside')

    const direct = createModelApiRouting(resolveModelApiProxy('direct'))
    try {
      const iterable = direct.handleStream({}, async function* () {
        yield 'first'
        yield 'second'
      })
      const iterator = iterable[Symbol.asyncIterator]()
      assert.deepEqual(await iterator.next(), { value: 'first', done: false })
      await iterator.return()
    } finally {
      direct.dispose()
    }
  } finally {
    routing.dispose()
    // If a cancelled stream left its scope active, dispose would retain the adapter.
    assert.equal(globalThis.fetch, sentinel)
    globalThis.fetch = actualFetch
  }
})

test('non-HTTP(S) and invalid inputs inside a model scope pass through to the original fetch', async () => {
  const actualFetch = globalThis.fetch
  const seen = []
  const sentinel = async (input, init) => {
    seen.push({ input: typeof input === 'string' ? input : input.url ?? String(input), init })
    return new Response('original-fetch')
  }
  globalThis.fetch = sentinel
  const routing = createModelApiRouting(resolveModelApiProxy('direct'))
  try {
    const result = await consume(routing, async function* () {
      yield await (await globalThis.fetch('data:text/plain,inline')).text()
      yield await (await globalThis.fetch('http://[invalid')).text()
    })
    assert.equal(result, 'original-fetch'.repeat(2))
    assert.equal(seen.length, 2)
  } finally {
    routing.dispose()
    globalThis.fetch = sentinel
    globalThis.fetch = actualFetch
  }
})

test('ModelFetchScope maps unavailable or invalid Windows settings into stable errors', async () => {
  const scope = new ModelFetchScope(resolveModelApiProxy('system'), {
    readSettings: async () => { throw new Error('registry read failed') },
  })
  await assert.rejects(scope.fetch('https://model.example.test/v1'), error => error.code === 'WEB_PROXY_SETTINGS_UNAVAILABLE')
  await scope.close()
})
