/**
 * DSH host-only bundle entry.
 */

import z from '@deepseek-ai/schemastery'
import { DEFAULT_MODEL_API_PROXY, installModelApiRouting, resolveModelApiProxy } from './model-api-proxy.js'
import { DEFAULT_LIMITS, DEFAULT_USER_AGENT, SystemProxyFetchProvider, resolveLimits } from './provider.js'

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
export {
  DEFAULT_MODEL_API_PROXY,
  MODEL_API_PROXY_MODES,
  ModelFetchScope,
  createModelApiRouting,
  installModelApiRouting,
  resolveModelApiProxy,
} from './model-api-proxy.js'

export const name = 'web-fetch-system-proxy'
export const inject = ['web']

/** Validated row configuration, including the independent model API proxy mode. */
export const Config = z.object({
  maxResponseBytes: z.number().default(DEFAULT_LIMITS.maxResponseBytes),
  maxBodyChars: z.number().default(DEFAULT_LIMITS.maxBodyChars),
  timeoutMs: z.number().default(DEFAULT_LIMITS.timeoutMs),
  maxRedirects: z.number().default(DEFAULT_LIMITS.maxRedirects),
  userAgent: z.string().default(DEFAULT_USER_AGENT),
  // DSH only exposes volatile fields as editable settings. Updates replace the
  // value behind this stable reference without remounting the plugin, so read
  // it when each new model stream starts rather than capturing it here.
  modelApiProxy: z.union([z.string(), z.number()]).default(DEFAULT_MODEL_API_PROXY).volatile(),
})

/**
 * Register the drop-in `http` fetch provider. The bundle patch disables the
 * shipped env-proxy provider, so this registration keeps the public id stable
 * and does not disturb searchProvider or unrelated network traffic.
 * @param {any} ctx Cordis context with `web`
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const limits = resolveLimits(config)
  const modelProxyConfig = config.modelApiProxy
  const readModelProxy = () => resolveModelApiProxy(
    typeof modelProxyConfig?.get === 'function' ? modelProxyConfig.get() : modelProxyConfig,
  )
  // Preserve fail-fast startup behavior for invalid configuration. Later DSH
  // settings writes update the volatile reference in place; each new stream
  // revalidates the current value in the routing callback.
  readModelProxy()
  const provider = new SystemProxyFetchProvider(limits)
  ctx.web.registerFetchProvider(provider)
  installModelApiRouting(ctx, readModelProxy)
}
