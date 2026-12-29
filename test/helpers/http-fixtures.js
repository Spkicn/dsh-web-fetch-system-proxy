import http from 'node:http'

/** Start a loopback HTTP server on an operating-system assigned port. */
export async function startHttpServer(handler) {
  const server = http.createServer(handler)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    server,
    port: server.address().port,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => closeServer(server),
  }
}

/**
 * Start a minimal plain-HTTP forward proxy. Requests carry an absolute URL;
 * this fixture records them and lets each test decide the response.
 */
export async function startHttpProxy({ onRequest, onConnect } = {}) {
  const requests = []
  const connects = []
  const server = http.createServer(async (request, response) => {
    requests.push({ method: request.method, url: request.url, headers: request.headers })
    try {
      await onRequest?.(request, response)
    } catch (error) {
      if (!response.headersSent) response.writeHead(500, { 'content-type': 'text/plain' })
      response.end(`fixture error: ${error.message}`)
    }
  })
  server.on('connect', (request, socket) => {
    connects.push({ method: request.method, url: request.url })
    if (onConnect !== undefined) onConnect(request, socket)
    else socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  return {
    server,
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    connects,
    close: () => closeServer(server),
  }
}

async function closeServer(server) {
  server.closeAllConnections?.()
  await new Promise(resolve => server.close(resolve))
}

/** A registry snapshot with the given overrides. */
export function settings(overrides = {}) {
  return {
    proxyEnable: true,
    proxyServer: '127.0.0.1:3128',
    proxyOverride: '<local>',
    autoConfigUrl: '',
    autoDetect: false,
    ...overrides,
  }
}
