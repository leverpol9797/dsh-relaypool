/**
 * Cloudflare Worker relay for @local/dsh-router-extras.
 *
 * Contract: the caller sends its request to this Worker with two headers:
 *   x-relay-target: the upstream origin, e.g. https://generativelanguage.googleapis.com
 *   x-relay-path:   the path and query to append, e.g. /v1beta/models?pageSize=1
 * The Worker forwards method, headers, and body to `target + path` and streams
 * the response back unchanged.
 *
 * Deploy: Cloudflare Dashboard -> Workers & Pages -> your Worker -> Edit code,
 * paste this file, Deploy. Or `npx wrangler deploy` with this file as the entry.
 *
 * Test after deploy:
 *   curl -i "https://<your-worker>.workers.dev/" \
 *     -H "x-relay-target: https://generativelanguage.googleapis.com" \
 *     -H "x-relay-path: /v1beta/models?pageSize=1" \
 *     -H "x-goog-api-key: <your key>"
 */
export default {
  async fetch(request) {
    const target = request.headers.get('x-relay-target')
    const relayPath = request.headers.get('x-relay-path') || '/'

    if (!target) {
      return new Response(JSON.stringify({ error: 'Missing x-relay-target header' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    }

    let origin
    try {
      origin = new URL(target)
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid x-relay-target header' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (origin.protocol !== 'https:' && origin.protocol !== 'http:') {
      return new Response(JSON.stringify({ error: 'Only http(s) targets are relayed' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    }

    const targetUrl = target.replace(/\/$/, '') + relayPath
    const headers = new Headers(request.headers)
    headers.delete('x-relay-target')
    headers.delete('x-relay-path')
    headers.delete('host')

    const init = { method: request.method, headers, redirect: 'manual' }
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.body) {
      init.body = request.body
      init.duplex = 'half'
    }

    try {
      const response = await fetch(targetUrl, init)
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    } catch (error) {
      return new Response(JSON.stringify({ error: String(error?.message ?? error) }), {
        status: 502,
        headers: { 'content-type': 'application/json' },
      })
    }
  },
}
