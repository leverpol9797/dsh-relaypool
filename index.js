/**
 * Host half of @local/dsh-router-extras.
 *
 * Two capabilities layered on the outbound HTTP path of the Harness process,
 * without touching any model adapter:
 *
 * 1. Key pools with quota-aware failover. A pool maps one credential
 *    reference (the `apiKeyEnv` a provider route resolves) to several member
 *    references. When an outbound request carries a member's key in its
 *    authentication header, the header is rewritten with the next member.
 *    When the provider answers with a quota or rate-limit status (401, 402,
 *    403, 429), that member is put on a short cooldown and the same request is
 *    retried with the next member, up to a bounded number of attempts.
 *    Member values live only in the credential store; this plugin reads them
 *    per request through the `credentials` seam and never writes them to
 *    configuration or logs.
 *
 * 2. Cloudflare relay. When enabled, requests to matching hosts are sent to a
 *    Cloudflare Worker relay with `x-relay-target` and `x-relay-path`
 *    headers, the same contract 9router's relay Worker implements: the
 *    Worker forwards the request to the target origin and streams the
 *    response back.
 *
 * Both features act on `globalThis.fetch`, which pi-ai and the Harness HTTP
 * clients use for outbound model traffic. The wrapper is a strict pass-through
 * for anything it does not match, and it restores the original fetch when the
 * plugin unloads.
 */

import z from '@deepseek-ai/schemastery'

/** Plugin configuration. Every field is volatile so the Settings page edits it live. */
export const Config = z.object({
  /** JSON object mapping a base credential ref to its member refs, e.g. {"ZENPROXY_API_KEY":["ZENPROXY_API_KEY","ZENPROXY_API_KEY_K2"]}. */
  keyPools: z.string().default('{}').volatile(),
  /** Send matching outbound requests through the relay. */
  relayEnabled: z.boolean().default(false).volatile(),
  /** Base URL of the deployed relay Worker, e.g. https://relay.example.workers.dev. */
  relayUrl: z.string().default('').volatile(),
  /** Comma-separated host suffixes to relay; empty relays every non-local host. */
  relayHosts: z.string().default('').volatile(),
})

/** Authentication headers whose value is a provider key. */
const AUTH_HEADERS = ['authorization', 'x-api-key', 'x-goog-api-key', 'api-key']

/** Route serving the settings card's reads and writes. */
const API_PATH = '/router-extras/api'

/** Reference shape accepted by the credential store (a POSIX shell identifier). */
const REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Statuses that mean "this key cannot serve right now", triggering a key switch. */
const FAILOVER_STATUSES = new Set([401, 402, 403, 429])

/** Upper bound of attempts for one logical request. */
const MAX_ATTEMPTS = 4

/** Marks a global fetch installed by this plugin, so a reload never stacks wrappers. */
const INSTALLED = Symbol.for('@local/dsh-router-extras/installed')

/**
 * Read one config field, whether it is a live volatile reference or a plain value.
 * @param config - the validated plugin config.
 * @param field - the field name.
 * @param fallback - value used when the field is absent.
 * @returns the current value.
 */
function read(config, field, fallback) {
  const value = config?.[field]
  if (value && typeof value.get === 'function') {
    const current = value.get()
    return current === undefined ? fallback : current
  }
  return value === undefined ? fallback : value
}

/**
 * Parse the pool configuration.
 * @param text - the JSON text stored in the config.
 * @returns base ref to a de-duplicated member list, only for pools with at least two members.
 */
export function parsePools(text) {
  let raw
  try {
    raw = JSON.parse(String(text ?? '{}'))
  } catch {
    return {}
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const pools = {}
  for (const [base, members] of Object.entries(raw)) {
    const name = base.trim()
    if (!REF_PATTERN.test(name) || !Array.isArray(members)) continue
    const refs = [...new Set(members.filter(member => typeof member === 'string' && REF_PATTERN.test(member.trim())).map(member => member.trim()))]
    if (refs.length >= 2) pools[name] = refs
  }
  return pools
}

/**
 * Copy request headers into a lowercase plain object.
 * @param headers - Headers, an array of pairs, or a plain object.
 * @returns a mutable lowercase copy.
 */
function headersToObject(headers) {
  if (!headers) return {}
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    const out = {}
    headers.forEach((value, name) => { out[name.toLowerCase()] = value })
    return out
  }
  if (Array.isArray(headers)) {
    const out = {}
    for (const [name, value] of headers) out[String(name).toLowerCase()] = String(value)
    return out
  }
  const out = {}
  for (const [name, value] of Object.entries(headers)) out[name.toLowerCase()] = String(value)
  return out
}

/**
 * The key inside one authentication header value.
 * @param name - lowercase header name.
 * @param value - header value.
 * @returns the bare key, or undefined for a value this plugin cannot identify.
 */
function keyOf(name, value) {
  const text = String(value).trim()
  if (name === 'authorization') {
    const match = /^Bearer\s+(.+)$/i.exec(text)
    return match ? match[1].trim() : undefined
  }
  return text || undefined
}

/**
 * Whether a hostname names this machine.
 * @param host - URL hostname, IPv6 brackets included.
 * @returns true for loopback and wildcard addresses.
 */
function isLocalHost(host) {
  const name = String(host).toLowerCase()
  return name === 'localhost' || name.endsWith('.localhost')
    || name === '127.0.0.1' || name.startsWith('127.')
    || name === '[::1]' || name === '::1'
    || name === '0.0.0.0' || name === '::' || name === '[::]'
}

/**
 * Decide whether one request goes through the relay.
 * @param url - request URL.
 * @param config - the plugin config.
 * @returns relay URL, target origin, and target path, or undefined to send directly.
 */
export function relayTarget(url, config) {
  if (!read(config, 'relayEnabled', false)) return undefined
  const relayText = String(read(config, 'relayUrl', '') ?? '').trim()
  if (!relayText) return undefined
  let target
  let relay
  try {
    target = new URL(url)
    relay = new URL(relayText)
  } catch {
    return undefined
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return undefined
  if (isLocalHost(target.hostname) || target.hostname === relay.hostname) return undefined
  const host = target.hostname.toLowerCase()
  const allowed = String(read(config, 'relayHosts', '') ?? '')
    .split(',')
    .map(entry => entry.trim().toLowerCase())
    .filter(Boolean)
  if (allowed.length > 0 && !allowed.some(entry => host === entry || host.endsWith(`.${entry}`))) return undefined
  return {
    url: relay.href,
    target: `${target.protocol}//${target.host}`,
    path: `${target.pathname}${target.search}`,
  }
}

/**
 * Resolve every member of a pool through the credential seam.
 * @param credentials - the credential seam, when mounted.
 * @param members - member references.
 * @returns one entry per member, value undefined when unset.
 */
async function resolveMembers(credentials, members) {
  const out = []
  for (const ref of members) {
    let hit
    try {
      hit = await credentials.resolve(ref)
    } catch {
      hit = undefined
    }
    out.push({ ref, value: hit && typeof hit.value === 'string' && hit.value ? hit.value : undefined })
  }
  return out
}

/**
 * Choose the next member to use: the first with a value that is not cooling down,
 * else the first with a value, else nothing.
 * @param values - resolved members.
 * @param counter - current rotation position.
 * @param cooldowns - ref to cooldown end timestamp.
 * @param now - current timestamp.
 * @returns chosen member and how far the counter advanced.
 */
function pickMember(values, counter, cooldowns, now) {
  const count = values.length
  if (count === 0) return undefined
  for (let step = 0; step < count; step += 1) {
    const entry = values[(counter + step) % count]
    if (!entry.value) continue
    if ((cooldowns.get(entry.ref) ?? 0) > now) continue
    return { ...entry, advance: step + 1 }
  }
  for (let step = 0; step < count; step += 1) {
    const entry = values[(counter + step) % count]
    if (entry.value) return { ...entry, advance: step + 1 }
  }
  return undefined
}

/**
 * Rewrite the authentication header of one request to the next pool member.
 * @param credentials - the credential seam, when mounted.
 * @param config - the plugin config.
 * @param state - rotation counters and cooldowns, mutated.
 * @param headers - lowercase request headers, mutated on a match.
 * @returns the pool and member used, or undefined when no pool matched.
 */
export async function rotateAuthHeader(credentials, config, state, headers) {
  if (!credentials || typeof credentials.resolve !== 'function') return undefined
  const pools = parsePools(read(config, 'keyPools', '{}'))
  const now = Date.now()
  for (const [base, members] of Object.entries(pools)) {
    for (const name of AUTH_HEADERS) {
      const raw = headers[name]
      if (!raw) continue
      const key = keyOf(name, raw)
      if (!key) continue
      const values = await resolveMembers(credentials, members)
      if (!values.some(member => member.value === key)) continue
      const counter = state.counters.get(base) ?? 0
      const chosen = pickMember(values, counter, state.cooldowns, now)
      if (!chosen) continue
      state.counters.set(base, counter + chosen.advance)
      headers[name] = name === 'authorization' ? `Bearer ${chosen.value}` : chosen.value
      return { pool: base, ref: chosen.ref }
    }
  }
  return undefined
}

/**
 * Put one member on cooldown after a failing response.
 * @param cooldowns - ref to cooldown end timestamp, mutated.
 * @param ref - the member that served the failing attempt.
 * @param response - the provider response.
 */
function markCooldown(cooldowns, ref, response) {
  let ms = 60_000
  if (response.status === 429) {
    const retryAfter = Number(response.headers.get('retry-after'))
    ms = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 3_600_000) : 60_000
  } else if (response.status === 402) {
    ms = 600_000
  } else {
    // 401/403: most often a dead or revoked key, so keep it out of rotation for longer.
    ms = 600_000
  }
  cooldowns.set(ref, Date.now() + ms)
}

/**
 * Whether the request body can be sent a second time.
 * @param request - a Request input, when one was given.
 * @param init - request init.
 * @returns true for no body or a replayable in-memory body.
 */
function replayable(request, init) {
  if (request) return request.method === 'GET' || request.method === 'HEAD'
  const body = init?.body
  return body === undefined || body === null
    || typeof body === 'string'
    || (typeof Buffer !== 'undefined' && Buffer.isBuffer(body))
    || body instanceof Uint8Array
    || body instanceof ArrayBuffer
    || (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams)
}

/**
 * Send one attempt through the original fetch, applying the relay rewrite.
 * @param original - the untouched fetch.
 * @param input - original input.
 * @param init - original init.
 * @param headers - headers for this attempt.
 * @param relay - relay target, when relaying.
 * @returns the provider response.
 */
function dispatch(original, input, init, headers, relay) {
  const isRequest = typeof Request !== 'undefined' && input instanceof Request
  if (!relay) {
    if (!isRequest) return original(input, { ...init, headers })
    return original(new Request(input, { headers }), init)
  }
  if (!isRequest) return original(relay.url, { ...init, headers })
  const body = input.method === 'GET' || input.method === 'HEAD' ? undefined : input.body
  return original(relay.url, {
    method: input.method,
    headers,
    body,
    ...body === undefined ? {} : { duplex: 'half' },
    signal: init?.signal ?? input.signal,
    redirect: input.redirect,
  })
}

/**
 * Install the outbound-request wrapper for this plugin instance.
 * @param ctx - the plugin context.
 * @param config - the plugin config.
 * @param state - rotation counters and cooldowns.
 * @returns disposer restoring the previous fetch.
 */
function installFetch(ctx, config, state) {
  const global = globalThis
  if (global[INSTALLED]) return () => {}
  const original = global.fetch
  if (typeof original !== 'function') return () => {}

  const wrapped = async function routerExtrasFetch(input, init) {
    try {
      const isRequest = typeof Request !== 'undefined' && input instanceof Request
      const url = isRequest
        ? input.url
        : typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : String(input)
      const headers = headersToObject(init?.headers ?? (isRequest ? input.headers : undefined))
      const relay = relayTarget(url, config)
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const used = await rotateAuthHeader(ctx.get('credentials'), config, state, headers)
        if (!used && !relay) return original(input, init)
        const attemptHeaders = relay === undefined
          ? { ...headers }
          : { ...headers, 'x-relay-target': relay.target, 'x-relay-path': relay.path }
        const response = await dispatch(original, input, init, attemptHeaders, relay)
        if (used && response.ok) state.cooldowns.delete(used.ref)
        const canRetry = used
          && FAILOVER_STATUSES.has(response.status)
          && attempt < MAX_ATTEMPTS - 1
          && replayable(isRequest ? input : undefined, init)
        if (!canRetry) return response
        markCooldown(state.cooldowns, used.ref, response)
        try {
          await response.body?.cancel()
        } catch {
          /* the failed body is disposable */
        }
      }
      return original(input, init)
    } catch {
      // A rotation, relay, or retry failure must never break the request itself.
      return original(input, init)
    }
  }

  global.fetch = wrapped
  global[INSTALLED] = wrapped
  return () => {
    if (global.fetch === wrapped) global.fetch = original
    if (global[INSTALLED] === wrapped) delete global[INSTALLED]
  }
}

/**
 * Read a request body with a bound.
 * @param req - the Node request.
 * @param limit - maximum bytes.
 * @returns the UTF-8 body.
 */
function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/**
 * Persist the pool document into this plugin's own row configuration.
 * @param ctx - the plugin context.
 * @param pools - the pool document.
 */
async function savePools(ctx, pools) {
  const editor = ctx.get('configEditor')
  const entry = ctx.fiber?.entry
  if (!editor || !entry) throw new Error('configuration cannot be saved in this profile')
  await editor.edit(entry, current => ({ ...current, keyPools: JSON.stringify(pools) }))
}

/**
 * Store key values and append their new references to a pool.
 * @param ctx - the plugin context.
 * @param credentials - the credential seam.
 * @param config - the plugin config.
 * @param base - the pool's base reference.
 * @param keys - key values to store.
 * @returns the created references.
 */
async function addKeys(ctx, credentials, config, base, keys) {
  const pools = parsePools(read(config, 'keyPools', '{}'))
  const members = pools[base] ? [...pools[base]] : [base]
  if (!members.includes(base)) members.unshift(base)
  const added = []
  let index = 2
  for (const key of keys) {
    let ref = `${base}_K${index}`
    while (members.includes(ref)) {
      index += 1
      ref = `${base}_K${index}`
    }
    await credentials.set(ref, key)
    members.push(ref)
    added.push(ref)
    index += 1
  }
  pools[base] = members
  await savePools(ctx, pools)
  return added
}

/**
 * Remove one reference from every pool and from the credential store.
 * @param ctx - the plugin context.
 * @param credentials - the credential seam.
 * @param config - the plugin config.
 * @param ref - the reference to remove.
 */
async function removeKey(ctx, credentials, config, ref) {
  const pools = parsePools(read(config, 'keyPools', '{}'))
  if (pools[ref]) throw new Error('this reference is a pool base; delete the pool instead')
  let touched = false
  for (const [base, members] of Object.entries(pools)) {
    if (!members.includes(ref)) continue
    pools[base] = members.filter(member => member !== ref)
    touched = true
  }
  await credentials.unset(ref)
  if (touched) await savePools(ctx, pools)
}

/**
 * Serve the settings card's reads and writes.
 * Values are written to the credential store and never returned.
 * @param req - the Node request.
 * @param res - the Node response.
 * @param ctx - the plugin context.
 * @param config - the plugin config.
 * @param state - rotation counters and cooldowns.
 * @param webServer - the Web carrier, when the composition serves one.
 */
async function handleApi(req, res, ctx, config, state, webServer) {
  const send = (status, payload) => {
    if (res.writableEnded) return
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(payload))
  }
  try {
    const credentials = ctx.get('credentials')
    if (req.method === 'GET') {
      const pools = parsePools(read(config, 'keyPools', '{}'))
      const refs = [...new Set(Object.values(pools).flat())]
      const now = Date.now()
      const keys = []
      for (const ref of refs) {
        let info
        try {
          info = await credentials?.describe(ref)
        } catch {
          info = undefined
        }
        const cooling = state.cooldowns.get(ref) ?? 0
        keys.push({
          ref,
          configured: Boolean(info?.configured),
          source: info?.source ?? null,
          cooldownMs: cooling > now ? cooling - now : 0,
        })
      }
      send(200, {
        ok: true,
        keys,
        relay: {
          enabled: Boolean(read(config, 'relayEnabled', false)),
          url: String(read(config, 'relayUrl', '')),
          hosts: String(read(config, 'relayHosts', '')),
        },
      })
      return
    }
    if (req.method !== 'POST') {
      send(405, { ok: false, error: 'method not allowed' })
      return
    }
    const origin = req.headers.origin
    const served = typeof webServer?.getOrigin === 'function' ? webServer.getOrigin() : undefined
    if (origin && served && origin !== served) {
      send(403, { ok: false, error: 'origin not allowed' })
      return
    }
    let data
    try {
      data = JSON.parse(await readBody(req))
    } catch {
      send(400, { ok: false, error: 'invalid JSON body' })
      return
    }
    if (!credentials) {
      send(503, { ok: false, error: 'credential store unavailable' })
      return
    }
    const ref = typeof data?.ref === 'string' ? data.ref.trim() : ''
    if (data.action === 'setKey') {
      if (!REF_PATTERN.test(ref)) {
        send(400, { ok: false, error: 'invalid credential reference' })
        return
      }
      const value = typeof data.value === 'string' ? data.value : ''
      if (!value || value.length > 16384) {
        send(400, { ok: false, error: 'invalid credential value' })
        return
      }
      await credentials.set(ref, value)
      send(200, { ok: true })
      return
    }
    if (data.action === 'unsetKey') {
      if (!REF_PATTERN.test(ref)) {
        send(400, { ok: false, error: 'invalid credential reference' })
        return
      }
      await credentials.unset(ref)
      send(200, { ok: true })
      return
    }
    if (data.action === 'addKeys') {
      const base = typeof data.base === 'string' ? data.base.trim() : ''
      if (!REF_PATTERN.test(base)) {
        send(400, { ok: false, error: 'invalid credential reference' })
        return
      }
      const keys = Array.isArray(data.keys)
        ? data.keys.filter(key => typeof key === 'string' && key.trim() !== '' && key.length <= 16384).map(key => key.trim())
        : []
      if (keys.length === 0 || keys.length > 64) {
        send(400, { ok: false, error: 'invalid key list' })
        return
      }
      const refs = await addKeys(ctx, credentials, config, base, keys)
      send(200, { ok: true, refs })
      return
    }
    if (data.action === 'removeKey') {
      if (!REF_PATTERN.test(ref)) {
        send(400, { ok: false, error: 'invalid credential reference' })
        return
      }
      await removeKey(ctx, credentials, config, ref)
      send(200, { ok: true })
      return
    }
    send(400, { ok: false, error: 'unknown action' })
  } catch (error) {
    send(500, { ok: false, error: String(error?.message ?? error) })
  }
}

/**
 * Mount the outbound-request wrapper and, when the Web carrier is present,
 * the settings API route.
 * @param ctx - the plugin context.
 * @param config - the validated plugin config.
 */
export function apply(ctx, config) {
  const state = { counters: new Map(), cooldowns: new Map() }
  ctx.effect(() => installFetch(ctx, config, state), 'router-extras: outbound request bridge')
  ctx.inject(['webServer'], (child) => {
    child.effect(() => child.webServer.register({
      kind: 'exact',
      path: API_PATH,
      handler: (req, res) => { void handleApi(req, res, ctx, config, state, child.webServer) },
    }), 'router-extras: settings API route')
  })
}
