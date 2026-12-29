/**
 * Translate Node/undici connection errors into the stable WEB_FETCH_* family
 * used by DSH tools. This module only inspects errors; it performs no I/O.
 */

const CLASSES = [
  {
    code: 'WEB_FETCH_DNS_FAILED',
    summary: 'could not resolve the host name',
    codes: ['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NONAME', 'EAI_NODATA'],
  },
  { code: 'WEB_FETCH_CONNECTION_REFUSED', summary: 'the server refused the connection', codes: ['ECONNREFUSED'] },
  {
    code: 'WEB_FETCH_CONNECTION_TIMEOUT',
    summary: 'the connection timed out',
    codes: ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'],
  },
  {
    code: 'WEB_FETCH_CERTIFICATE_INVALID',
    summary: 'the server certificate could not be verified',
    codes: [
      'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'CERT_REVOKED', 'CERT_UNTRUSTED', 'CERT_REJECTED',
      'CERT_SIGNATURE_FAILURE', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
      'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'UNABLE_TO_DECRYPT_CERT_SIGNATURE', 'CERT_CHAIN_TOO_LONG', 'INVALID_CA', 'HOSTNAME_MISMATCH',
      'ERR_TLS_CERT_ALTNAME_INVALID',
    ],
  },
  {
    code: 'WEB_FETCH_CONNECTION_INTERRUPTED',
    summary: 'the connection was interrupted',
    codes: ['ECONNRESET', 'ECONNABORTED', 'EPIPE', 'UND_ERR_SOCKET'],
  },
  {
    code: 'WEB_FETCH_NETWORK_UNREACHABLE',
    summary: 'the network or host is unreachable',
    codes: ['ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EHOSTDOWN'],
  },
]

const UNREACHABLE = CLASSES.at(-1)
const NETWORK_ERROR = { code: 'WEB_FETCH_NETWORK_ERROR', summary: 'the network request failed' }

function innermost(error) {
  let current = error
  for (let depth = 0; depth < 4 && current instanceof Error && current.cause !== undefined; depth++) current = current.cause
  return current
}

function codeOf(error) {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
}

/** Remove userinfo from any accidental URL echo before exposing an error. */
export function redactUrlCredentials(text) {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@')
}

/**
 * @param {unknown} error
 * @returns {{ code: string, message: string }}
 */
export function classifyTransportFailure(error) {
  const deepest = innermost(error)
  const aggregate = deepest instanceof AggregateError && deepest.errors.length > 0
  const attempts = aggregate ? deepest.errors.map(innermost) : [deepest]
  const codes = attempts.map(codeOf)
  const classes = new Set(codes.map(code => CLASSES.find(candidate => candidate.codes.includes(code))))
  if (classes.size === 2) classes.delete(UNREACHABLE)
  const [only] = classes
  const failure = classes.size === 1 && only !== undefined ? only : NETWORK_ERROR

  const uniqueCodes = new Set(codes)
  const systemCode = uniqueCodes.size === 1 ? codes[0] : undefined
  const names = attempts.slice(0, 4).map(item => {
    const text = item instanceof Error ? item.message : String(item)
    return text === '' ? String(error) : text
  })
  const rest = attempts.length - names.length
  const detail = names.join('; ') + (rest > 0 ? `; ${rest} more` : '')
  const boundedDetail = detail.length > 500 ? `${detail.slice(0, 500)}…` : detail
  return {
    code: failure.code,
    message: `${failure.summary}${systemCode === undefined ? '' : ` (${systemCode})`}: ${redactUrlCredentials(boundedDetail)}`,
  }
}
