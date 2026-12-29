/**
 * Error shape understood by DSH's web tools. It deliberately carries the same
 * `name` and `message` fields as `@deepseek-ai/dsh-web`'s WebError without
 * importing the harness at runtime, so the bundle stays self-contained.
 */
export class WebFetchError extends Error {
  /**
   * @param {string} message model-visible explanation
   * @param {string} code stable machine-readable error code
   * @param {ErrorOptions} [options]
   */
  constructor(message, code, options) {
    super(message, options)
    this.name = 'WebError'
    this.code = code
  }
}

/** Settings read from Windows cannot be turned into an explicit, safe route. */
export class ProxySettingsError extends Error {
  /**
   * @param {string} message description without proxy credentials
   * @param {'invalid' | 'unsupported' | 'unavailable'} kind
   * @param {ErrorOptions} [options]
   */
  constructor(message, kind, options) {
    super(message, options)
    this.name = 'ProxySettingsError'
    this.kind = kind
  }
}
