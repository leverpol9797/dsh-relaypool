# Router extras

Round-robin key pools and a Cloudflare relay for provider traffic, configured from **Plugins → Router extras**.

## What it does

- **Key pools.** Each pool maps a credential reference (the `apiKeyEnv` a provider resolves) to several member references. When a model request carries one of the members' keys in its authentication header, the Host rewrites that header with the next member before the request leaves the process. Rotation is per request and shared across every provider using the pool.
- **Quota failover.** When the provider answers 401, 402, 403, or 429, the member that served the attempt cools down (honoring `Retry-After` for 429) and the same request is retried with the next member, up to four attempts. The key's remaining quota is not known in advance, so the switch happens on the provider's refusal.
- **Cloudflare relay.** When enabled, requests to matching hosts are sent to your relay Worker with `x-relay-target` and `x-relay-path` headers. The Worker forwards the request to the target origin and streams the response back, so streaming replies keep working. Local hosts are never relayed and the relay never relays itself.

## Using it

1. Open the row's page and add a pool: a base reference.
2. Paste the keys into the pool's paste box (one per line) and press **Add keys**; each key is stored in the credential store under a generated reference and appended to the pool.
3. Optionally enable the relay and enter its URL and host filter.
4. Press **Save** for the relay fields; key additions are saved immediately.

Member references show a green dot when the credential store has a value for them, and an hourglass while the key cools down after a provider limit.

## Limits

- Only `authorization`, `x-api-key`, `x-goog-api-key`, and `api-key` headers are recognized for rotation.
- A pool is identified by the key a request carries, so the base reference should be a member of its own pool.
- The relay rewrites `globalThis.fetch`; anything that bypasses it is sent directly.
- Key values are write-only from the card: the Host never returns them.
