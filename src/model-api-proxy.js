/**
 * Per-inference proxy routing for model API traffic.
 *
 * DSH 0.4 exposes the `llm/stream` waterfall but not pi-ai's lower-level
 * `fetch` option. Inside that waterfall we bind one routing scope with
 * AsyncLocalStorage and install one reversible globalThis.fetch adapter.
 * Calls made inside a model stream receive an explicit undici dispatcher;
 * every call outside a model stream is forwarded unchanged to the fetch that
 * was present before this plugin. Agents and dispatchers are scoped to the
 * stream and closed when it ends, fails, or is cancelled.
 *
 * DSH settings save `modelApiProxy` by updating a volatile reference in place.
 * The optional config getter is evaluated at the start of each model stream,
 * so already-running streams keep their initial route and the next stream sees
 * the latest accepted value.
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { Agent, ProxyAgent, fetch as undiciFetch } from 'undici'
import { ProxySettingsError, WebFetchError } from './errors.js'
import { normalizeProxyEndpoint, routeForSettings } from './proxy-route.js'
import { readWindowsProxySettings } from './windows-registry.js'

export const DEFAULT_MODEL_API_PROXY = 'direct'
export const MODEL_API_PROXY_MODES = Object.freeze(['direct', 'system', 'fixed'])

const BRIDGE_KEY = Symbol.for('dsh-web-fetch-system-proxy.model-fetch-router.v1')

/**
 * Resolve the single user-facing configuration field into one of three modes:
 *
 * - omitted, "", "direct", "off", "none": direct with an explicit Agent
 * - "system": the current Windows static system proxy policy
 * - a TCP port number/string: fixed HTTP proxy on 127.0.0.1 at that port
 * - an HTTP(S) proxy URL (including userinfo and non-default ports): fixed proxy
 *
 * @param {string | number | null | undefined} value
 * @returns {{ readonly mode: 'direct' } | { readonly mode: 'system' } | { readonly mode: 'fixed', readonly proxyUrl: string }}
 */
export function resolveModelApiProxy(value = DEFAULT_MODEL_API_PROXY) {
  if (value === undefined || value === null) return Object.freeze({ mode: 'direct' })
  if (typeof value === 'number') return Object.freeze({ mode: 'fixed', proxyUrl: fixedLocalProxy(value) })
  if (typeof value !== 'string') {
    throw new TypeError('modelApiProxy must be "direct", "system", a TCP port number, or an HTTP(S) proxy URL')
  }

  const text = value.trim()
  if (text === '' || /^(?:direct|off|none)$/i.test(text)) return Object.freeze({ mode: 'direct' })
  if (/^system$/i.test(text)) return Object.freeze({ mode: 'system' })
  if (/^\d+$/.test(text)) return Object.freeze({ mode: 'fixed', proxyUrl: fixedLocalProxy(Number(text)) })
  if (!text.includes('://') && !/^(?:[^/@\s:]+|\[[0-9a-f:]+\]):\d+$/i.test(text)) {
    throw new TypeError('modelApiProxy must be "direct", "system", a TCP port number, host:port, or an HTTP(S) proxy URL')
  }

  try {
    return Object.freeze({ mode: 'fixed', proxyUrl: normalizeProxyEndpoint(text) })
  } catch (error) {
    const detail = error instanceof ProxySettingsError ? error.message : 'invalid proxy endpoint'
    throw new TypeError(`modelApiProxy: ${detail}`)
  }
}

function fixedLocalProxy(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new TypeError('modelApiProxy: fixed proxy port must be an integer from 1 through 65535')
  }
  return `http://127.0.0.1:${port}/`
}

function requestUrl(input) {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  if (input instanceof Request) return input.url
  if (input !== null && typeof input === 'object' && typeof input.url === 'string') return input.url
  return undefined
}

function modelProxySettingsFailure(error) {
  if (error instanceof ProxySettingsError) {
    const code = error.kind === 'unsupported'
      ? 'WEB_PROXY_UNSUPPORTED'
      : error.kind === 'unavailable'
        ? 'WEB_PROXY_SETTINGS_UNAVAILABLE'
        : 'WEB_PROXY_SETTINGS_INVALID'
    return new WebFetchError(`model API proxy: ${error.message}`, code, { cause: error })
  }
  const detail = error instanceof Error ? error.message : String(error)
  return new WebFetchError(`model API proxy: could not read Windows proxy settings: ${detail}`, 'WEB_PROXY_SETTINGS_UNAVAILABLE', { cause: error })
}

/**
 * One model stream's dispatcher and registry snapshot. Not normally constructed
 * directly; exported for focused unit tests of the route lifecycle.
 */
export class ModelFetchScope {
  /**
   * @param {ReturnType<typeof resolveModelApiProxy>} config
   * @param {object} options
   * @param {typeof undiciFetch} [options.fetchImpl]
   * @param {typeof readWindowsProxySettings} [options.readSettings]
   * @param {typeof globalThis.fetch} [options.fallbackFetch] original fetch for non-HTTP(S) calls
   */
  constructor(config, { fetchImpl = undiciFetch, readSettings = readWindowsProxySettings, fallbackFetch } = {}) {
    this.config = config
    this.fetchImpl = fetchImpl
    this.readSettings = readSettings
    this.fallbackFetch = fallbackFetch
    this.dispatchers = new Map()
    this.settings = undefined
  }

  /**
   * Route one global-fetch-compatible call.
   * @param {RequestInfo | URL} input
   * @param {RequestInit} [init]
   */
  async fetch(input, init) {
    const href = requestUrl(input)
    let url
    try {
      url = new URL(href)
    } catch {
      return this.untouched(input, init)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return this.untouched(input, init)

    const route = await this.routeFor(url)
    const dispatcher = route.kind === 'proxied'
      ? this.dispatcherFor(`proxy:${route.proxyUrl}`, () => new ProxyAgent({ uri: route.proxyUrl, allowH2: false }))
      : this.dispatcherFor('direct', () => new Agent({ allowH2: false }))
    return await this.fetchImpl(input, { ...init, dispatcher })
  }

  untouched(input, init) {
    if (typeof this.fallbackFetch !== 'function') return Promise.reject(new TypeError('model API proxy: unsupported fetch input'))
    return this.fallbackFetch(input, init)
  }

  async routeFor(url) {
    if (this.config.mode === 'direct') return { kind: 'direct' }
    if (this.config.mode === 'fixed') return { kind: 'proxied', proxyUrl: this.config.proxyUrl }

    if (this.settings === undefined) {
      this.settings = this.readSettings().then(
        value => ({ ok: true, value }),
        error => ({ ok: false, error }),
      )
    }
    const result = await this.settings
    if (!result.ok) throw modelProxySettingsFailure(result.error)
    const route = routeForSettings(result.value, url)
    if (route.kind === 'unsupported') {
      throw new WebFetchError(`model API proxy: ${route.message}`, route.errorCode)
    }
    return route
  }

  dispatcherFor(key, create) {
    let dispatcher = this.dispatchers.get(key)
    if (dispatcher === undefined) {
      dispatcher = create()
      this.dispatchers.set(key, dispatcher)
    }
    return dispatcher
  }

  async close() {
    const dispatchers = [...this.dispatchers.values()]
    this.dispatchers.clear()
    await Promise.all(dispatchers.map(async dispatcher => {
      try {
        await dispatcher.close()
      } catch {
        dispatcher.destroy()
      }
    }))
  }
}

function acquireModelFetchBridge() {
  const existing = globalThis[BRIDGE_KEY]
  if (existing !== undefined && globalThis.fetch === existing.wrapper) {
    existing.refs += 1
    return existing
  }

  if (typeof globalThis.fetch !== 'function') throw new TypeError('model API proxy requires globalThis.fetch')
  const originalFetch = globalThis.fetch
  /** @type {any} */
  const bridge = {
    originalFetch,
    storage: new AsyncLocalStorage(),
    refs: 1,
    active: 0,
  }
  bridge.wrapper = function routedModelFetch(...args) {
    const scope = bridge.storage.getStore()
    if (scope === undefined) return Reflect.apply(bridge.originalFetch, globalThis, args)
    return scope.fetch(...args)
  }
  globalThis[BRIDGE_KEY] = bridge
  globalThis.fetch = bridge.wrapper
  return bridge
}

function cleanupModelFetchBridge(bridge) {
  if (bridge.refs !== 0 || bridge.active !== 0) return
  if (globalThis[BRIDGE_KEY] === bridge) Reflect.deleteProperty(globalThis, BRIDGE_KEY)
  if (globalThis.fetch === bridge.wrapper) globalThis.fetch = bridge.originalFetch
}

function releaseModelFetchBridge(bridge) {
  bridge.refs -= 1
  cleanupModelFetchBridge(bridge)
}

function failedModelStream(error) {
  const detail = error instanceof Error ? error.message : String(error)
  const failure = new WebFetchError(
    `model API proxy: invalid configuration: ${detail}`,
    'WEB_PROXY_SETTINGS_INVALID',
    { cause: error },
  )
  return (async function* failModelStream() { throw failure })()
}

async function* relayModelStream(bridge, scope, next) {
  bridge.active += 1
  let iterator
  try {
    iterator = bridge.storage.run(scope, () => next()[Symbol.asyncIterator]())
    for (;;) {
      // An async generator resumes from the caller's context. Enter this
      // model stream's store for every pull so SDK await continuations also
      // observe the routed global fetch.
      const item = await bridge.storage.run(scope, () => iterator.next())
      if (item.done) return
      yield item.value
    }
  } finally {
    try {
      if (iterator !== undefined) {
        await bridge.storage.run(scope, () => iterator.return?.())
      }
    } finally {
      await scope.close()
      bridge.active -= 1
      cleanupModelFetchBridge(bridge)
    }
  }
}

/**
 * Create the `llm/stream` listener plus its explicit disposer. Kept separate
 * from Cordis so tests can drive the same lifecycle without a running Host.
 *
 * @param {ReturnType<typeof resolveModelApiProxy> | (() => ReturnType<typeof resolveModelApiProxy>)} config
 *   resolved config, or a getter read once when each new stream starts
 * @param {{ fetchImpl?: typeof undiciFetch, readSettings?: typeof readWindowsProxySettings }} [options]
 */
export function createModelApiRouting(config, options = {}) {
  const bridge = acquireModelFetchBridge()
  const readConfig = typeof config === 'function' ? config : () => config
  let disposed = false
  return {
    handleStream(_options, next) {
      if (disposed) return next()
      let current
      try {
        current = readConfig()
      } catch (error) {
        return failedModelStream(error)
      }
      const scope = new ModelFetchScope(current, {
        ...options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl },
        ...options.readSettings === undefined ? {} : { readSettings: options.readSettings },
        fallbackFetch: bridge.originalFetch,
      })
      return relayModelStream(bridge, scope, next)
    },
    dispose() {
      if (disposed) return
      disposed = true
      releaseModelFetchBridge(bridge)
    },
  }
}

/**
 * Attach model routing to a Cordis context. `llm/stream` is automatically
 * removed on unload; the effect restores globalThis.fetch after the last scope.
 */
export function installModelApiRouting(ctx, config, options = {}) {
  const routing = createModelApiRouting(config, options)
  ctx.on('llm/stream', routing.handleStream)
  ctx.effect(() => () => routing.dispose(), 'modelApiProxy.fetchRouter')
  return routing
}
