/**
 * A WebFetchProvider with an explicit transport choice per invocation.
 *
 * The shipped provider inherits undici's process-wide dispatcher. That makes
 * web_fetch follow environment variables resolved at launch, but gives this
 * operation no way to select the current Windows system proxy without changing
 * transport for every other request in the process. This implementation owns a
 * short-lived Agent or ProxyAgent for one fetch (including its same-origin
 * redirects), reads system settings afresh, and closes the agent afterwards.
 */

import { Agent, ProxyAgent, fetch as undiciFetch } from 'undici'
import { ProxySettingsError, WebFetchError } from './errors.js'
import { routeForSettings } from './proxy-route.js'
import { classifyTransportFailure } from './transport-failure.js'
import { readWindowsProxySettings } from './windows-registry.js'

export const SYSTEM_PROXY_FETCH_PROVIDER_ID = 'http'
export const WEB_FETCH_MAX_URL_LENGTH = 2048
const MAX_NODE_TIMER_DELAY_MS = 2_147_483_647
export const DEFAULT_USER_AGENT = 'deepseek-harness/0.4.0-alpha.1 (+https://github.com/deepseek-ai)'

/** Provider defaults mirror the shipped HTTP fetch backend. */
export const DEFAULT_LIMITS = Object.freeze({
  maxResponseBytes: 5_000_000,
  maxBodyChars: 100_000,
  timeoutMs: 30_000,
  maxRedirects: 5,
  userAgent: DEFAULT_USER_AGENT,
})

function positiveFinite(name, value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new TypeError(`web-fetch-system-proxy: ${name} must be a positive finite number`)
  }
}

/**
 * Validate and fill plugin limits. Kept as a plain function so a malformed
 * installed configuration fails loudly without needing schemastery.
 * @param {Partial<typeof DEFAULT_LIMITS>} [config]
 * @returns {typeof DEFAULT_LIMITS}
 */
export function resolveLimits(config = {}) {
  const limits = {}
  for (const [name, fallback] of Object.entries(DEFAULT_LIMITS)) {
    limits[name] = Object.hasOwn(config, name) ? config[name] : fallback
  }
  positiveFinite('maxResponseBytes', limits.maxResponseBytes)
  positiveFinite('maxBodyChars', limits.maxBodyChars)
  positiveFinite('timeoutMs', limits.timeoutMs)
  if (limits.timeoutMs > MAX_NODE_TIMER_DELAY_MS) {
    throw new TypeError('web-fetch-system-proxy: timeoutMs exceeds the Node timer limit')
  }
  if (!Number.isInteger(limits.maxRedirects) || limits.maxRedirects < 0) {
    throw new TypeError('web-fetch-system-proxy: maxRedirects must be a non-negative integer')
  }
  if (typeof limits.userAgent !== 'string' || limits.userAgent.trim() === '') {
    throw new TypeError('web-fetch-system-proxy: userAgent must be a non-empty string')
  }
  return limits
}

/**
 * Restrict a request URL to HTTP(S), without embedded credentials, within a
 * bounded length. Redirect targets pass through the same validation.
 * @param {string} input
 * @returns {URL}
 */
export function validateFetchUrl(input) {
  if (typeof input !== 'string') throw new WebFetchError('invalid URL: expected a string', 'WEB_INVALID_URL')
  if (input.length > WEB_FETCH_MAX_URL_LENGTH) {
    throw new WebFetchError(`URL exceeds the maximum length of ${WEB_FETCH_MAX_URL_LENGTH}`, 'WEB_INVALID_URL')
  }
  let url
  try {
    url = new URL(input)
  } catch (error) {
    throw new WebFetchError('invalid URL', 'WEB_INVALID_URL', { cause: error })
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new WebFetchError(`unsupported URL scheme "${url.protocol}" (only http and https are allowed)`, 'WEB_INVALID_URL')
  }
  if (url.username !== '' || url.password !== '') {
    throw new WebFetchError('credentials in URLs are not allowed', 'WEB_BLOCKED_URL')
  }
  return url
}

function isSameOrigin(a, b) {
  return a.protocol === b.protocol && a.hostname === b.hostname && a.port === b.port
}

function parseCharset(contentType) {
  const match = /;\s*charset\s*=\s*"?([^";]+)"?/i.exec(contentType ?? '')
  return match?.[1]?.trim().toLowerCase()
}

function decoderForCharset(charset) {
  const declared = charset ?? 'utf-8'
  try {
    return new TextDecoder(declared)
  } catch (error) {
    const hasUtf8Label = declared.split(/[\s,]+/).some(label => {
      try {
        return new TextDecoder(label).encoding === 'utf-8'
      } catch {
        return false
      }
    })
    if (hasUtf8Label) return new TextDecoder('utf-8', { fatal: true })
    throw new WebFetchError(`unsupported charset "${declared}"`, 'WEB_UNSUPPORTED_CONTENT_TYPE', { cause: error })
  }
}

function classifyContentType(contentType) {
  const mime = (contentType ?? '').replace(/;.*$/s, '').trim().toLowerCase()
  if (mime === 'text/html' || mime === 'application/xhtml+xml') return 'html'
  if (mime.startsWith('text/')) return 'text'
  if (mime === 'application/json' || mime === 'application/xml' || mime.endsWith('+json') || mime.endsWith('+xml')) return 'text'
  return undefined
}

function isRedirectStatus(status) {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308
}

function createDeadline(externalSignal, timeoutMs) {
  const controller = new AbortController()
  let timedOut = false
  const onExternalAbort = () => controller.abort(externalSignal?.reason)
  if (externalSignal !== undefined) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason)
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
  }
  const timer = setTimeout(() => {
    if (controller.signal.aborted) return
    timedOut = true
    controller.abort(new Error('web fetch timeout'))
  }, timeoutMs)
  timer.unref?.()

  return {
    signal: controller.signal,
    get timedOut() { return timedOut },
    dispose() {
      clearTimeout(timer)
      externalSignal?.removeEventListener('abort', onExternalAbort)
    },
  }
}

function translateFailure(error, deadline, externalSignal) {
  if (error instanceof WebFetchError) return error
  if (deadline.timedOut) return new WebFetchError('web fetch timed out', 'WEB_FETCH_TIMEOUT', { cause: error })
  if (externalSignal?.aborted || deadline.signal.aborted) {
    return new WebFetchError('web fetch aborted', 'WEB_ABORTED', { cause: error })
  }
  const failure = classifyTransportFailure(error)
  return new WebFetchError(`web fetch failed: ${failure.message}`, failure.code, { cause: error })
}

function settingsFailure(error, signal) {
  if (signal?.aborted) return new WebFetchError('web fetch aborted', 'WEB_ABORTED', { cause: error })
  if (error instanceof ProxySettingsError) {
    const code = error.kind === 'unsupported'
      ? 'WEB_PROXY_UNSUPPORTED'
      : error.kind === 'unavailable'
        ? 'WEB_PROXY_SETTINGS_UNAVAILABLE'
        : 'WEB_PROXY_SETTINGS_INVALID'
    return new WebFetchError(error.message, code, { cause: error })
  }
  const detail = error instanceof Error ? error.message : String(error)
  return new WebFetchError(`could not read Windows proxy settings: ${detail}`, 'WEB_PROXY_SETTINGS_UNAVAILABLE', { cause: error })
}

export class SystemProxyFetchProvider {
  id = SYSTEM_PROXY_FETCH_PROVIDER_ID
  title = 'HTTP (Windows system proxy)'
  description = {
    en: 'Follows the active Windows HTTP system proxy per web_fetch call, or connects directly when it is disabled. Only static HTTP(S) proxies are supported.',
    zh: '每次 web_fetch 时遵循当前 Windows HTTP 系统代理，未启用时显式直连。仅支持静态 HTTP(S) 代理。',
  }

  /**
   * @param {Partial<typeof DEFAULT_LIMITS>} [config]
   * @param {object} [options]
   * @param {typeof readWindowsProxySettings} [options.readSettings]
   * @param {typeof undiciFetch} [options.fetchImpl]
   */
  constructor(config = {}, { readSettings = readWindowsProxySettings, fetchImpl = undiciFetch } = {}) {
    this.limits = resolveLimits(config)
    this.readSettings = readSettings
    this.fetchImpl = fetchImpl
  }

  available() {
    return process.platform === 'win32'
  }

  /**
   * @param {{ url: string }} request
   * @param {AbortSignal} [signal]
   */
  async fetch(request, signal) {
    if (signal?.aborted) throw new WebFetchError('web fetch aborted', 'WEB_ABORTED')
    // Validate before touching the registry so malformed URLs never spawn a child process.
    const initialUrl = validateFetchUrl(request.url)

    let settings
    try {
      settings = await this.readSettings({ signal })
    } catch (error) {
      throw settingsFailure(error, signal)
    }

    const route = routeForSettings(settings, initialUrl)
    if (route.kind === 'unsupported') throw new WebFetchError(route.message, route.errorCode)

    const deadline = createDeadline(signal, this.limits.timeoutMs)
    let dispatcher
    try {
      // Every arm is explicit. In particular, the direct Agent does not consult
      // HTTP_PROXY/HTTPS_PROXY or the process-wide dispatcher installed at launch.
      dispatcher = route.kind === 'proxied'
        ? new ProxyAgent({ uri: route.proxyUrl, allowH2: false })
        : new Agent({ allowH2: false })
      return await this.followAndRead(initialUrl, deadline, dispatcher)
    } catch (error) {
      throw translateFailure(error, deadline, signal)
    } finally {
      deadline.dispose()
      if (dispatcher !== undefined) {
        await dispatcher.close().catch(() => {
          dispatcher.destroy()
        })
      }
    }
  }

  /** Follow same-origin redirects up to the cap, then decode the final body. */
  async followAndRead(initialUrl, deadline, dispatcher) {
    let currentUrl = initialUrl
    let redirects = 0
    for (;;) {
      const response = await this.requestOnce(currentUrl, deadline.signal, dispatcher)
      if (!isRedirectStatus(response.status)) return await this.readBody(response, currentUrl, deadline.signal)

      if (redirects >= this.limits.maxRedirects) {
        await response.body?.cancel()
        throw new WebFetchError(`exceeded the maximum of ${this.limits.maxRedirects} redirects`, 'WEB_REDIRECT_BLOCKED')
      }
      const location = response.headers.get('location')
      if (location === null) {
        await response.body?.cancel()
        throw new WebFetchError(`redirect response (HTTP ${response.status}) without a Location header`, 'WEB_PROVIDER_ERROR')
      }
      let target
      try {
        let resolved
        try {
          resolved = new URL(location, currentUrl)
        } catch (error) {
          throw new WebFetchError(`invalid redirect Location "${location.slice(0, 200)}"`, 'WEB_PROVIDER_ERROR', { cause: error })
        }
        target = validateFetchUrl(resolved.href)
        if (!isSameOrigin(target, currentUrl)) {
          throw new WebFetchError(
            `cross-origin redirect to ${target.origin} is not followed automatically; retry against that URL directly`,
            'WEB_REDIRECT_BLOCKED',
          )
        }
      } catch (error) {
        await response.body?.cancel()
        throw error
      }
      await response.body?.cancel()
      currentUrl = target
      redirects += 1
    }
  }

  async requestOnce(url, signal, dispatcher) {
    return await this.fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': this.limits.userAgent,
        'accept': 'text/html,application/xhtml+xml,text/*;q=0.9,application/json;q=0.8',
      },
      signal,
      dispatcher,
    })
  }

  async readBody(response, finalUrl, signal) {
    const contentType = response.headers.get('content-type')
    const kind = classifyContentType(contentType)
    if (kind === undefined) {
      await response.body?.cancel()
      throw new WebFetchError(`unsupported content type "${contentType ?? 'unknown'}"`, 'WEB_UNSUPPORTED_CONTENT_TYPE')
    }

    let decoder
    try {
      decoder = decoderForCharset(parseCharset(contentType))
    } catch (error) {
      await response.body?.cancel()
      throw error
    }
    const { bytes, truncatedByBytes } = await this.readCapped(response, signal)
    let decoded
    try {
      decoded = decoder.decode(bytes, { stream: decoder.fatal && truncatedByBytes })
    } catch (error) {
      throw new WebFetchError(
        'response body is not valid UTF-8 for the malformed charset declaration',
        'WEB_UNSUPPORTED_CONTENT_TYPE',
        { cause: error },
      )
    }
    const truncatedByChars = decoded.length > this.limits.maxBodyChars
    const content = truncatedByChars ? decoded.slice(0, this.limits.maxBodyChars) : decoded
    return {
      url: finalUrl.toString(),
      statusCode: response.status,
      body: kind === 'html' ? { kind: 'html', content } : { kind: 'text', content },
      truncated: truncatedByBytes || truncatedByChars,
    }
  }

  async readCapped(response, signal) {
    const declared = response.headers.get('content-length')
    if (declared !== null) {
      const length = Number(declared)
      if (Number.isFinite(length) && length > this.limits.maxResponseBytes) {
        await response.body?.cancel()
        throw new WebFetchError(`response exceeds the maximum of ${this.limits.maxResponseBytes} bytes`, 'WEB_FETCH_TOO_LARGE')
      }
    }
    if (response.body === null) return { bytes: new Uint8Array(0), truncatedByBytes: false }

    const reader = response.body.getReader()
    const chunks = []
    let total = 0
    let truncatedByBytes = false
    try {
      for (;;) {
        if (signal.aborted) throw signal.reason
        const { done, value } = await reader.read()
        if (done) break
        const remaining = this.limits.maxResponseBytes - total
        if (value.byteLength > remaining) {
          if (remaining > 0) chunks.push(value.subarray(0, remaining))
          total += remaining
          truncatedByBytes = true
          break
        }
        chunks.push(value)
        total += value.byteLength
      }
    } finally {
      await reader.cancel().catch(() => {})
    }

    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return { bytes, truncatedByBytes }
  }
}
