/**
 * Browser half of @local/dsh-router-extras.
 *
 * Registers the settings card for this bundle's Host row into the Plugins
 * page's `plugins.row.config` slot, under the row key
 * `<package name>#<row id>`. The page owner supplies the row's configuration
 * form (`form.state` plus `form.mutate`), so this module renders plain React
 * controls over the shared form and never imports a Harness Client package.
 *
 * The card edits four volatile Host fields and, through the Host's own
 * `/router-extras/api` route, stores key values in the credential store.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-router-extras',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    /** Locale namespace of this card. */
    const NS = 'routerExtras'
    /** Row key the Plugins page looks up: bundle package name plus row id. */
    const ROW_KEY = '@local/dsh-router-extras#router-extras'
    /** Same-origin route the Host half registers. */
    const API = '/router-extras/api'

    const EN = {
      title: 'Router extras',
      summary: 'Round-robin key pools and a Cloudflare relay for provider traffic.',
      description: 'Rotate several API keys per provider and route outbound model traffic through a Cloudflare Worker relay.',
      pools: 'Key pools',
      poolsHint: 'Each pool maps the credential reference a provider resolves (apiKeyEnv) to the keys rotating behind it. Key values stay in the credential store.',
      addPool: 'Add pool',
      baseRef: 'Base reference',
      pasteKeys: 'Paste keys here, one per line',
      addKeys: 'Add keys',
      keysAdded: 'Keys stored and added to the pool.',
      remove: 'Remove',
      cooling: 'cooling down after a provider limit',
      relay: 'Cloudflare relay',
      relayHint: 'Send outbound requests through your relay Worker. The Worker must implement the 9router relay contract (x-relay-target / x-relay-path).',
      relayEnabled: 'Relay enabled',
      relayUrl: 'Relay URL',
      relayHosts: 'Relay hosts',
      relayHostsHint: 'Comma-separated host suffixes. Empty relays every non-local host.',
      save: 'Save',
      discard: 'Discard',
      saved: 'Saved.',
      rejected: 'The Host rejected the change.',
      failed: 'Could not reach the Host.',
      noForm: 'This entry is not served by the settings service.',
      invalidPools: 'Not valid JSON yet; the text is kept as typed.',
      noPools: 'No pools yet.',
    }

    const FA = {
      title: 'افزونه‌های روتر',
      summary: 'چرخش چند کلید و رله کلادفلر برای ترافیک پرووایدرها.',
      description: 'چند API key برای هر پرووایدر با چرخش نوبتی، و عبور ترافیک خروجی مدل از رله Cloudflare Worker.',
      pools: 'استخر کلیدها',
      poolsHint: 'هر استخر، reference‌ای که پرووایدر resolve می‌کند (apiKeyEnv) را به کلیدهای چرخشی پشت آن نگاشت می‌کند. مقدار کلیدها فقط در مخزن credentials می‌ماند.',
      addPool: 'افزودن استخر',
      baseRef: 'reference پایه',
      pasteKeys: 'کلیدها را اینجا بچسبانید، هر خط یک کلید',
      addKeys: 'افزودن کلیدها',
      keysAdded: 'کلیدها ذخیره و به استخر اضافه شدند.',
      remove: 'حذف',
      cooling: 'پس از محدودیت پرووایدر در حال استراحت',
      relay: 'رله کلادفلر',
      relayHint: 'درخواست‌های خروجی را از Worker رله‌تان رد کنید. Worker باید قرارداد رله 9router را پیاده کرده باشد (x-relay-target / x-relay-path).',
      relayEnabled: 'رله فعال',
      relayUrl: 'آدرس رله',
      relayHosts: 'هاست‌های رله',
      relayHostsHint: 'پسوندهای هاست جداشده با ویرگول. خالی یعنی همه هاست‌های غیرمحلی.',
      save: 'ذخیره',
      discard: 'لغو تغییرات',
      saved: 'ذخیره شد.',
      rejected: 'میزبان تغییر را نپذیرفت.',
      failed: 'ارتباط با میزبان برقرار نشد.',
      noForm: 'این ورودی توسط سرویس تنظیمات سرو نمی‌شود.',
      invalidPools: 'هنوز JSON معتبر نیست؛ متن همان‌طور که نوشته شده نگه داشته می‌شود.',
      noPools: 'هنوز استخری نیست.',
    }

    const box = { border: '1px solid rgba(127,127,127,.35)', borderRadius: 10, padding: '12px 14px', marginBottom: 12 }
    const titleStyle = { margin: '0 0 4px', fontSize: 14, fontWeight: 600 }
    const hint = { margin: '0 0 10px', fontSize: 12, opacity: 0.7, lineHeight: 1.6 }
    const row = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }
    const input = { font: 'inherit', padding: '6px 8px', borderRadius: 8, border: '1px solid rgba(127,127,127,.4)', background: 'transparent', color: 'inherit', minWidth: 0, flex: '1 1 200px' }
    const button = { font: 'inherit', padding: '6px 12px', borderRadius: 8, border: '1px solid rgba(127,127,127,.4)', background: 'transparent', color: 'inherit', cursor: 'pointer' }
    const primary = { ...button, background: 'var(--dsw-alias-button-primary-background, #3b6cf6)', color: '#fff', borderColor: 'transparent' }
    const chip = { display: 'inline-flex', alignItems: 'center', gap: 6, padding: '2px 8px', borderRadius: 999, border: '1px solid rgba(127,127,127,.35)', fontSize: 12, marginInlineEnd: 6, marginBottom: 6 }
    const dot = on => ({ width: 8, height: 8, borderRadius: 999, background: on ? '#2fbf71' : 'rgba(127,127,127,.5)', display: 'inline-block' })
    const noticeStyle = { fontSize: 12, marginTop: 8 }

    /**
     * Parse the pool document, keeping invalidity visible to the caller.
     * @param text - the JSON text.
     * @returns the pools object, or null when the text is not a JSON object.
     */
    function parsePools(text) {
      try {
        const raw = JSON.parse(text || '{}')
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
        const pools = {}
        for (const [base, members] of Object.entries(raw)) {
          if (!Array.isArray(members)) continue
          pools[base] = members.filter(member => typeof member === 'string' && member.trim() !== '')
        }
        return pools
      } catch {
        return null
      }
    }

    function Section(props) {
      return h('section', { style: box },
        h('h4', { style: titleStyle }, props.title),
        props.hint ? h('p', { style: hint }, props.hint) : null,
        props.children)
    }

    /**
     * One pool: its base reference, rotating members with their stored state,
     * a paste box that stores new keys and appends them to the pool, and the
     * controls to remove members and the pool itself.
     */
    function PoolRow(props) {
      const { pool, statuses, t } = props
      const [pasted, setPasted] = useState('')
      const [busy, setBusy] = useState(false)
      const addKeys = async () => {
        const keys = pasted.split('\n').map(line => line.trim()).filter(Boolean)
        if (keys.length === 0 || busy) return
        setBusy(true)
        try {
          const response = await fetch(API, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'addKeys', base: pool.base, keys }),
          })
          const body = await response.json().catch(() => ({}))
          props.onResult(body?.ok ? t('keysAdded') : (body?.error || t('failed')))
          if (body?.ok) {
            setPasted('')
            props.onStored()
          }
        } catch {
          props.onResult(t('failed'))
        } finally {
          setBusy(false)
        }
      }
      return h('div', { style: { ...box, marginBottom: 8, padding: '10px 12px' } },
        h('div', { style: row },
          h('code', { style: { fontSize: 12 } }, pool.base),
          h('span', { style: { flex: 1 } }),
          h('button', { style: button, onClick: props.onRemove }, t('remove'))),
        h('div', null, pool.members.map(memberRef => {
          const status = statuses[memberRef]
          const cooling = Number(status?.cooldownMs) > 0
          return h('span', { key: memberRef, style: chip, title: cooling ? t('cooling') : undefined },
            h('span', { style: dot(Boolean(status?.configured)) }),
            memberRef,
            cooling ? h('span', { 'aria-hidden': 'true' }, '⏳') : null,
            h('button', {
              style: { border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', padding: 0, opacity: 0.7 },
              title: t('remove'),
              onClick: () => props.onChange(pool.members.filter(entry => entry !== memberRef)),
            }, '×'))
        })),
        h('textarea', {
          style: { ...input, width: '100%', minHeight: 56, resize: 'vertical', marginBottom: 8, fontFamily: 'var(--ds-font-family-code, ui-monospace, monospace)' },
          dir: 'ltr',
          placeholder: t('pasteKeys'),
          value: pasted,
          onChange: event => setPasted(event.target.value),
        }),
        h('button', { style: button, disabled: busy, onClick: addKeys }, t('addKeys')))
    }

    /**
     * The row's configuration card. Owner props carry the view to render and,
     * on the page view, the Host-owned form.
     */
    function RouterExtrasCard(props) {
      const { view, form } = props
      const t = typeof props.t === 'function' ? props.t : key => EN[key] ?? key
      const snapshot = form?.state
      const revision = snapshot?.revision
      const value = snapshot?.value ?? {}
      const [draft, setDraft] = useState(null)
      const [statuses, setStatuses] = useState({})
      const [notice, setNotice] = useState(null)
      const [newPool, setNewPool] = useState('')

      // A Host-side replacement (save accepted elsewhere, reset) drops stale drafts.
      useEffect(() => { setDraft(null) }, [revision])

      const refreshKeys = async () => {
        try {
          const response = await fetch(API, { headers: { accept: 'application/json' } })
          const body = await response.json()
          if (body?.ok) {
            const next = {}
            for (const entry of body.keys || []) next[entry.ref] = entry
            setStatuses(next)
          }
        } catch {
          /* the card stays usable without the status read */
        }
      }

      useEffect(() => { refreshKeys() }, [])

      if (view === 'summary') return h('span', null, t('summary'))
      if (!form) return h('p', { style: hint }, t('noForm'))

      const field = (name, fallback) => draft?.[name] ?? value[name] ?? fallback
      const edit = (name, next) => setDraft(current => ({ ...(current || {}), [name]: next }))
      const poolsText = String(field('keyPools', '{}'))
      const pools = parsePools(poolsText)
      const writePools = next => edit('keyPools', JSON.stringify(next))
      const dirty = draft !== null && Object.keys(draft).length > 0

      const save = async () => {
        const ops = Object.entries(draft || {}).map(([name, next]) => ({ op: 'set', path: [name], value: next }))
        try {
          const accepted = await form.mutate(ops)
          setNotice(accepted ? t('saved') : t('rejected'))
          if (accepted) setDraft(null)
        } catch {
          setNotice(t('failed'))
        }
      }

      return h('div', null,
        h('p', { style: hint }, t('description')),

        h(Section, { title: t('pools'), hint: t('poolsHint') },
          pools === null
            ? h('p', { style: { ...hint, color: '#d9822b' } }, t('invalidPools'))
            : Object.keys(pools).length === 0
              ? h('p', { style: hint }, t('noPools'))
              : Object.entries(pools).map(([base, members]) => h(PoolRow, {
                key: base,
                t,
                statuses,
                pool: { base, members },
                onChange: next => writePools({ ...pools, [base]: next }),
                onRemove: () => {
                  const next = { ...pools }
                  delete next[base]
                  writePools(next)
                },
                onResult: message => {
                  setNotice(message)
                  refreshKeys()
                },
                onStored: () => { setTimeout(refreshKeys, 700) },
              })),
          h('div', { style: row },
            h('input', {
              style: input,
              dir: 'auto',
              placeholder: t('baseRef'),
              value: newPool,
              onChange: event => setNewPool(event.target.value),
            }),
            h('button', {
              style: button,
              onClick: () => {
                const base = newPool.trim()
                if (!base) return
                writePools({ ...(pools || {}), [base]: pools?.[base] || [base] })
                setNewPool('')
              },
            }, t('addPool')))),

        h(Section, { title: t('relay'), hint: t('relayHint') },
          h('label', { style: { ...row, cursor: 'pointer' } },
            h('input', {
              type: 'checkbox',
              checked: Boolean(field('relayEnabled', false)),
              onChange: event => edit('relayEnabled', event.target.checked),
            }),
            t('relayEnabled')),
          h('div', { style: row },
            h('input', {
              style: input,
              dir: 'ltr',
              placeholder: t('relayUrl'),
              value: String(field('relayUrl', '')),
              onChange: event => edit('relayUrl', event.target.value),
            })),
          h('div', { style: { ...row, marginBottom: 0 } },
            h('input', {
              style: input,
              dir: 'ltr',
              placeholder: t('relayHosts'),
              value: String(field('relayHosts', '')),
              onChange: event => edit('relayHosts', event.target.value),
            })),
          h('p', { style: { ...hint, marginTop: 8, marginBottom: 0 } }, t('relayHostsHint'))),

        h('div', { style: row },
          h('button', { style: primary, disabled: !dirty, onClick: save }, t('save')),
          h('button', { style: button, disabled: !dirty, onClick: () => setDraft(null) }, t('discard'))),
        notice ? h('p', { style: noticeStyle }, notice) : null)
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en: EN, fa: FA }), 'router-extras: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: ROW_KEY,
          locale: NS,
          label: () => t('title'),
        }, RouterExtrasCard))
      },
    }
  },
})
