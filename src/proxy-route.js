/**
 * Pure Windows proxy-setting interpretation: no registry access and no network.
 *
 * Input follows the static WinINET model:
 *   ProxyEnable   REG_DWORD  0 or 1
 *   ProxyServer   REG_SZ     host:port or protocol=proxy;protocol=proxy
 *   ProxyOverride REG_SZ     semicolon-separated host patterns
 *
 * `routeForSettings` always returns one explicit route: proxied, direct, or an
 * unsupported error. It never turns a malformed or unsupported configuration
 * into a silent direct connection.
 */

import { ProxySettingsError } from './errors.js'

/** Loopback and unspecified destinations are always safe to reach directly. */
export function isLoopbackHostname(value) {
  const host = value.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '::1' || host === '::' || host === '0.0.0.0') return true

  const octet = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
  const plain = host.startsWith('::ffff:') ? host.slice('::ffff:'.length) : host
  if (new RegExp(`^127\\.${octet}\\.${octet}\\.${octet}$`).test(plain)) return true

  const mapped = /^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/.exec(host)?.[1]
  return mapped !== undefined && Number.parseInt(mapped, 16) >>> 8 === 127
}

/**
 * Normalize a Windows proxy endpoint into the http(s) URL undici expects.
 * @param {string} value proxy endpoint
 * @returns {string}
 */
export function normalizeProxyEndpoint(value) {
  const endpoint = value.trim()
  if (endpoint === '') throw new ProxySettingsError('ProxyServer contains an empty entry', 'invalid')

  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(endpoint) ? endpoint : `http://${endpoint}`
  let parsed
  try {
    parsed = new URL(candidate)
  } catch (error) {
    throw new ProxySettingsError('ProxyServer contains an invalid proxy endpoint', 'invalid', { cause: error })
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ProxySettingsError(
      `Windows proxy protocol ${parsed.protocol} is not supported; only HTTP and HTTPS proxies can be used`,
      'unsupported',
    )
  }
  if (parsed.hostname === '') {
    throw new ProxySettingsError('ProxyServer contains an endpoint without a host', 'invalid')
  }
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    throw new ProxySettingsError('ProxyServer entries must name a proxy host and port, not a path', 'invalid')
  }
  if (parsed.port === '0') {
    throw new ProxySettingsError('ProxyServer contains an invalid proxy port 0', 'invalid')
  }
  return parsed.href
}

/**
 * Parse both Windows encodings:
 *   "host:port"
 *   "http=host:port;https=host:port;socks=host:port"
 * @param {string} raw ProxyServer value
 * @returns {{ default?: string, http?: string, https?: string, unsupported?: string }}
 */
export function parseProxyServer(raw) {
  const value = String(raw ?? '').trim()
  if (value === '') throw new ProxySettingsError('ProxyEnable is on but ProxyServer is empty', 'invalid')

  if (!/(?:^|;)\s*(?:default|https?|socks|ftp)=/i.test(value)) {
    return { default: normalizeProxyEndpoint(value) }
  }

  /** @type {{ default?: string, http?: string, https?: string, unsupported?: string }} */
  const table = {}
  for (const rawPart of value.split(';')) {
    const part = rawPart.trim()
    if (part === '') continue
    const separator = part.indexOf('=')
    if (separator < 1) throw new ProxySettingsError('ProxyServer has a malformed protocol entry', 'invalid')
    const protocol = part.slice(0, separator).trim().toLowerCase()
    const endpoint = part.slice(separator + 1).trim()
    if (!['default', 'http', 'https', 'socks', 'ftp'].includes(protocol)) continue

    if (protocol === 'socks') {
      table.unsupported = 'socks'
      continue
    }
    if (protocol === 'ftp') continue
    try {
      table[protocol] = normalizeProxyEndpoint(endpoint)
    } catch (error) {
      if (error instanceof ProxySettingsError && error.kind === 'unsupported') {
        table[protocol] = undefined
        table.unsupported = error.message
        continue
      }
      throw error
    }
  }
  if (table.default === undefined && table.http === undefined && table.https === undefined && table.unsupported === undefined) {
    throw new ProxySettingsError('ProxyServer does not configure an HTTP or HTTPS proxy', 'invalid')
  }
  return table
}

/** Escape regex punctuation, then let only `*` act as a WinINET host wildcard. */
function wildcardMatches(pattern, value) {
  const expression = pattern
    .split('*')
    .map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${expression}$`, 'i').test(value)
}

/** Split `host[:port]` without mistaking an IPv6 literal for a port. */
function splitBypassEntry(entry) {
  if (entry.startsWith('[')) {
    const close = entry.indexOf(']')
    if (close !== -1) {
      const rest = entry.slice(close + 1)
      const host = entry.slice(1, close)
      return rest.startsWith(':') ? { host, port: rest.slice(1) } : { host }
    }
  }
  const first = entry.indexOf(':')
  const last = entry.lastIndexOf(':')
  if (first !== -1 && first === last) return { host: entry.slice(0, first), port: entry.slice(first + 1) }
  return { host: entry }
}

function effectivePort(url) {
  if (url.port !== '') return url.port
  return url.protocol === 'https:' ? '443' : '80'
}

/**
 * Windows ProxyOverride matching. Entries are case-insensitive wildcard host
 * patterns; `<local>` matches dotless host names; `host:port` adds a port
 * constraint. Loopback is handled separately so it stays direct even when the
 * override list omits it.
 * @param {string} proxyOverride semicolon-separated Registry value
 * @param {URL} url destination
 * @returns {boolean}
 */
export function bypassesSystemProxy(proxyOverride, url) {
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  const port = effectivePort(url)

  for (const rawEntry of String(proxyOverride ?? '').split(';')) {
    const entry = rawEntry.trim().toLowerCase()
    if (entry === '') continue
    if (entry === '*') return true
    if (entry === '<local>') {
      if (!host.includes('.') && !host.includes(':')) return true
      continue
    }
    const { host: pattern, port: requiredPort } = splitBypassEntry(entry)
    if (requiredPort !== undefined && requiredPort !== port) continue
    if (wildcardMatches(pattern.replace(/^\[|\]$/g, '').replace(/\.$/, ''), host)) return true
  }
  return false
}

/**
 * Decide the transport for one URL from a registry snapshot.
 * @param {{ proxyEnable: boolean, proxyServer?: string, proxyOverride?: string, autoConfigUrl?: string, autoDetect?: boolean }} settings
 * @param {URL} url already validated HTTP(S) request URL
 * @returns {{ kind: 'proxied', proxyUrl: string } | { kind: 'direct', reason: 'disabled' | 'loopback' | 'scheme-not-configured' | 'bypass' } | { kind: 'unsupported', errorCode: 'WEB_PROXY_UNSUPPORTED' | 'WEB_PROXY_SETTINGS_INVALID', message: string }}
 */
export function routeForSettings(settings, url) {
  const unsupportedAutomatic = String(settings.autoConfigUrl ?? '').trim() !== '' || settings.autoDetect === true
  if (unsupportedAutomatic) {
    return {
      kind: 'unsupported',
      errorCode: 'WEB_PROXY_UNSUPPORTED',
      message: 'automatic Windows proxy configuration (PAC or auto-detect) is not supported; configure a static HTTP proxy instead',
    }
  }
  if (!settings.proxyEnable) return { kind: 'direct', reason: 'disabled' }
  if (isLoopbackHostname(url.hostname)) return { kind: 'direct', reason: 'loopback' }
  if (bypassesSystemProxy(settings.proxyOverride ?? '', url)) return { kind: 'direct', reason: 'bypass' }

  let table
  try {
    table = parseProxyServer(settings.proxyServer ?? '')
  } catch (error) {
    if (error instanceof ProxySettingsError) {
      return {
        kind: 'unsupported',
        errorCode: error.kind === 'unsupported' ? 'WEB_PROXY_UNSUPPORTED' : 'WEB_PROXY_SETTINGS_INVALID',
        message: error.message,
      }
    }
    throw error
  }

  const scheme = url.protocol === 'https:' ? 'https' : 'http'
  const selected = table.default ?? table[scheme]
  if (selected !== undefined) return { kind: 'proxied', proxyUrl: selected }
  if (table[scheme] === undefined && table.unsupported !== undefined) {
    return {
      kind: 'unsupported',
      errorCode: 'WEB_PROXY_UNSUPPORTED',
      message: table.unsupported === 'socks'
        ? 'the Windows proxy for this URL uses SOCKS, which is not supported; use an HTTP or HTTPS proxy'
        : table.unsupported,
    }
  }
  return { kind: 'direct', reason: 'scheme-not-configured' }
}
