# dsh-relaypool

Router-style extras for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) provider traffic:

- **Key pools with round-robin rotation.** Map a provider's credential reference (`apiKeyEnv`) to several key references; every outbound model request carrying one of those keys rotates to the next one.
- **Quota failover.** When the provider answers `401`, `402`, `403`, or `429`, the key that served the attempt cools down (`Retry-After` is honored for 429) and the same request is retried with the next key, up to four attempts.
- **Cloudflare / Vercel relay.** Send outbound requests through a relay Worker with an optional host filter. The relay speaks the 9router contract (`x-relay-target` / `x-relay-path`), so a Cloudflare Worker, a Vercel app, or any equivalent relay works.

The settings card lives in the DSH Plugins page and edits the Host's volatile configuration live.

## Requirements

- DeepSeek Harness `0.2.2-rc.5` with the `web` profile
- Node.js 20+

## Install

This is a local bundle. From the DSH profile directory (`$DSH_HOME/profiles/web`):

1. Add the package to `package.json` dependencies:
   ```json
   "@local/dsh-router-extras": "file:/absolute/path/to/this/plugin"
   ```
2. Add it to `dsh.profile.bundles` in the same file:
   ```json
   "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "@local/dsh-router-extras"]
   ```
3. Install and restart DSH:
   ```bash
   pnpm install
   ```

The bundle's `cordis.patch.yml` inserts the `router-extras` row; its row id is also the Settings namespace.

## Usage

1. Open **Plugins → Router extras → Configure**.
2. **Key pools**:
   - Enter the provider's credential reference (the `apiKeyEnv` shown in Models settings, for example `GOOGLE_API_KEY` or `SUBQ_API_KEY`) as **Base reference**, then press **Add pool**.
   - Paste the keys into the pool box, one per line, and press **Add keys**. Each value is stored in the credential store under a generated reference (`<BASE>_K2`, `<BASE>_K3`, …) and appended to the pool. Values never enter the configuration file.
   - A member chip shows a green dot when its value is set, and an hourglass while it cools down after a provider limit.
3. **Relay** (optional):
   - **Relay enabled**: route matching requests through the relay.
   - **Relay URL**: the relay base URL with its scheme, for example `https://dsh-relay.example.workers.dev`.
   - **Relay hosts**: comma-separated host suffixes without a scheme, for example `generativelanguage.googleapis.com, api.subq.ai`. Leave empty to relay every non-local host.
4. Press **Save**. Relay fields are staged until Save; key additions are written immediately.

### Relay contract

The relay receives the original request with two added headers:

| Header | Value |
|---|---|
| `x-relay-target` | Upstream origin, e.g. `https://generativelanguage.googleapis.com` |
| `x-relay-path` | Path and query, e.g. `/v1beta/models?pageSize=1` |

It must forward method, headers, and body to `target + path` and stream the response back. [`cloudflare-relay-worker.js`](./cloudflare-relay-worker.js) is a complete Cloudflare Worker implementation; deploy it with the dashboard or `npx wrangler deploy`.

Local hosts (`localhost`, `127.*`, `::1`) are never relayed, and the relay never relays itself.

### Host API

The Host half also serves a same-origin route at `/router-extras/api`:

| Request | Purpose |
|---|---|
| `GET` | Key presence and cooldown per pooled reference, plus the relay fields |
| `POST {"action":"addKeys","base":"…","keys":["…"]}` | Store keys and append them to the pool |
| `POST {"action":"removeKey","ref":"…"}` | Remove a reference from every pool and from the credential store |
| `POST {"action":"setKey","ref":"…","value":"…"}` | Store one key value |
| `POST {"action":"unsetKey","ref":"…"}` | Remove one stored key value |

## Limits

- Rotation recognizes keys carried in `authorization`, `x-api-key`, `x-goog-api-key`, or `api-key` headers. Providers that sign requests differently (for example AWS signatures) are not rotated.
- A pool is identified by the key a request carries, so the base reference should be a member of its own pool.
- A key's remaining quota is not known in advance: the switch happens on the provider's refusal.
- Failover needs a replayable body (string or buffer), which covers JSON model requests.
- The relay rewrites `globalThis.fetch`; clients that bypass it are sent directly.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `keyPools` | `{}` | JSON object mapping a base reference to its member references |
| `relayEnabled` | `false` | Route matching requests through the relay |
| `relayUrl` | `""` | Relay base URL |
| `relayHosts` | `""` | Comma-separated host suffixes; empty means every non-local host |

---

## راهنمای استفاده (فارسی)

این پلاگین دو قابلیت به DSH اضافه می‌کند: چرخش چند API key برای هر پرووایدر (با سوییچ خودکار وقتی سهمیه تمام شود) و عبور ترافیک از یک رله (Cloudflare Worker یا Vercel).

### نصب
پوشه‌ی پلاگین را در `package.json` پروفایل `web` به‌عنوان dependency اضافه کنید، نامش را در `dsh.profile.bundles` بگذارید، `pnpm install` بزنید و DSH را ری‌استارت کنید.

### استفاده
1. **Plugins → Router extras → Configure**
2. **Key pools**: نام reference پرووایدر (همان `apiKeyEnv` در تنظیمات Models، مثل `GOOGLE_API_KEY` یا `SUBQ_API_KEY`) را در **Base reference** بزنید → **Add pool**
3. کلیدها را (هر خط یکی) در کادر همان استخر بچسبانید → **Add keys**
   - کلیدها در مخزن credentials ذخیره می‌شوند، نه در فایل کانفیگ.
   - نقطه‌ی سبز = کلید تنظیم شده، ⏳ = کلید پس از خطای پرووایدر در حال استراحت.
4. **Relay** (اختیاری):
   - **Relay enabled** را تیک بزنید
   - **Relay URL**: آدرس رله با `https://`، مثل `https://dsh-relay.example.workers.dev`
   - **Relay hosts**: هاست‌ها با ویرگول و **بدون** `https://`، مثل `generativelanguage.googleapis.com, api.subq.ai` (خالی = همه‌ی هاست‌های غیرمحلی)
5. **Save**

### نکات
- چرخش فقط برای هدرهای `authorization`، `x-api-key`، `x-goog-api-key` و `api-key` انجام می‌شود.
- reference پایه باید عضو استخر خودش باشد.
- سهمیه‌ی کلید از قبل معلوم نیست؛ سوییچ روی پاسخ خطای پرووایدر (401/402/403/429) انجام می‌شود.
- هاست‌های محلی هیچ‌وقت رله نمی‌شوند.
