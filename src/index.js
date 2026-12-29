/**
 * DSH host-only bundle entry.
 */

import { SystemProxyFetchProvider, resolveLimits } from './provider.js'

export {
  DEFAULT_LIMITS,
  DEFAULT_USER_AGENT,
  SYSTEM_PROXY_FETCH_PROVIDER_ID,
  SystemProxyFetchProvider,
  resolveLimits,
  validateFetchUrl,
} from './provider.js'
export { bypassesSystemProxy, isLoopbackHostname, routeForSettings } from './proxy-route.js'
export { parseRegistryQuery, readWindowsProxySettings, settingsFromRegistryValues, WININET_SETTINGS_KEY } from './windows-registry.js'
export { WebFetchError } from './errors.js'

export const name = 'web-fetch-system-proxy'
export const inject = ['web']

/**
 * Register the drop-in `http` fetch provider. The bundle patch disables the
 * shipped env-proxy provider, so this registration keeps the public id stable
 * and does not disturb searchProvider or unrelated network traffic.
 * @param {any} ctx Cordis context with `web`
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const provider = new SystemProxyFetchProvider(resolveLimits(config))
  ctx.web.registerFetchProvider(provider)
}
