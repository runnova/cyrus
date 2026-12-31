import { useCallback, useEffect, useState } from 'preact/hooks'
import { AppWindow, Check, Copy, KeyRound, Plus, Trash2 } from 'lucide-preact'
import { formatWhen } from '../format.js'
import { PERM_LABELS, PERM_ORDER, sortPerms } from '../perms.js'

export default function AppsPage({ api, toast, report }) {
  const [apps, setApps] = useState([])
  const [permInfo, setPermInfo] = useState({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [name, setName] = useState('')
  const [perms, setPerms] = useState(['read'])
  const [busy, setBusy] = useState(false)
  const [pendingId, setPendingId] = useState(null)
  const [confirmId, setConfirmId] = useState(null)
  const [created, setCreated] = useState(null)
  const [copied, setCopied] = useState(false)
  const [grants, setGrants] = useState([])
  const [grantsSupported, setGrantsSupported] = useState(true)
  const [grantPending, setGrantPending] = useState(null)
  const [grantConfirm, setGrantConfirm] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const data = await api.listApps()
      setApps(data?.apps || [])
      setPermInfo(data?.permissions || {})
    } catch (err) {
      if (err?.status === 401) {
        report(err, 'Your session expired. Log in again.')
      } else {
        setLoadError(err?.message || 'Could not load your app tokens.')
      }
    } finally {
      setLoading(false)
    }
  }, [api, report])

  useEffect(() => {
    load()
  }, [load])

  const loadGrants = useCallback(async () => {
    try {
      const data = await api.listOAuthGrants()
      setGrants(data?.apps || [])
      setGrantsSupported(true)
    } catch (err) {
      if (err?.status === 401) {
        report(err, 'Your session expired. Log in again.')
      } else if (err?.status === 404) {
        setGrantsSupported(false)
      } else {
        report(err, 'Could not load the apps you signed in to.')
      }
    }
  }, [api, report])

  useEffect(() => {
    loadGrants()
  }, [loadGrants])

  async function revokeGrant(grant) {
    if (grantPending) return
    if (grantConfirm !== grant.app.id) {
      setGrantConfirm(grant.app.id)
      return
    }
    setGrantConfirm(null)
    setGrantPending(grant.app.id)
    try {
      await api.revokeOAuthGrant(grant.app.id)
      setGrants((list) => list.filter((item) => item.app.id !== grant.app.id))
      toast(`Signed out of ${grant.app.name}.`, 'info')
    } catch (err) {
      if (err?.status === 404) {
        setGrants((list) => list.filter((item) => item.app.id !== grant.app.id))
      } else {
        report(err, 'Could not revoke that app.')
      }
    } finally {
      setGrantPending(null)
    }
  }

  function toggleDraftPerm(perm) {
    setPerms((prev) =>
      prev.includes(perm) ? prev.filter((item) => item !== perm) : sortPerms([...prev, perm]),
    )
  }

  async function create(event) {
    event.preventDefault()
    if (busy) return

    const label = name.trim()
    if (!label) {
      toast('Name the app first.', 'error')
      return
    }
    if (!perms.length) {
      toast('Pick at least one permission.', 'error')
      return
    }

    setBusy(true)
    try {
      const data = await api.createApp(label, sortPerms(perms))
      setApps((list) => [data.app, ...list])
      setCreated({ id: data.app.id, name: data.app.name, token: data.token })
      setCopied(false)
      setName('')
      setPerms(['read'])
      toast(`Made a token for ${data.app.name}.`, 'good')
    } catch (err) {
      report(err, 'Could not create the app token.')
    } finally {
      setBusy(false)
    }
  }

  async function copyToken() {
    if (!created) return
    try {
      await navigator.clipboard.writeText(created.token)
      setCopied(true)
    } catch {
      toast('Could not copy it. Select the token and copy it yourself.', 'error')
    }
  }

  async function toggleAppPerm(app, perm) {
    if (pendingId) return
    const next = app.perms.includes(perm)
      ? app.perms.filter((item) => item !== perm)
      : sortPerms([...app.perms, perm])

    setPendingId(app.id)
    try {
      const data = await api.updateApp(app.id, { perms: next })
      setApps((list) => list.map((item) => (item.id === data.app.id ? data.app : item)))
    } catch (err) {
      report(err, 'Could not change the permissions.')
    } finally {
      setPendingId(null)
    }
  }

  async function revoke(app) {
    if (confirmId !== app.id) {
      setConfirmId(app.id)
      return
    }
    if (pendingId) return

    setConfirmId(null)
    setPendingId(app.id)
    try {
      await api.deleteApp(app.id)
      setApps((list) => list.filter((item) => item.id !== app.id))
      setCreated((current) => (current && current.id === app.id ? null : current))
      toast(`Revoked ${app.name}.`, 'info')
    } catch (err) {
      report(err, 'Could not revoke the token.')
    } finally {
      setPendingId(null)
    }
  }

  return (
    <section class="page">
      <div class="card">
        <h2>New app token</h2>
        <p class="hint">
          Hand a token to another app so it can act as you on this server. It gets only the
          permissions you pick, you can change them whenever you like, and it stops working the
          moment this session ends.
        </p>
        <form class="app-form" onSubmit={create}>
          <label class="field">
            <span>App name</span>
            <input
              value={name}
              maxLength={60}
              onInput={(event) => setName(event.currentTarget.value)}
              placeholder="e.g. rotur launcher"
              spellcheck={false}
              autocomplete="off"
            />
          </label>
          <div class="field">
            <span>Permissions</span>
            <div class="perm-row">
              {PERM_ORDER.map((perm) => (
                <button
                  type="button"
                  key={perm}
                  class={`perm-chip ${perms.includes(perm) ? 'on' : ''}`}
                  aria-pressed={perms.includes(perm)}
                  title={permInfo[perm] || ''}
                  onClick={() => toggleDraftPerm(perm)}
                >
                  {PERM_LABELS[perm]}
                </button>
              ))}
            </div>
            {perms.length > 0 && (
              <p class="perm-notes">
                {sortPerms(perms)
                  .map((perm) => `${PERM_LABELS[perm]}: ${permInfo[perm] || ''}`)
                  .join(' · ')}
              </p>
            )}
          </div>
          <div class="row-actions">
            <button class="btn primary" type="submit" disabled={busy || !name.trim()}>
              <Plus size={16} />
              {busy ? 'Creating…' : 'Create token'}
            </button>
          </div>
        </form>
      </div>

      {created && (
        <div class="card token-card">
          <h2>Token for {created.name}</h2>
          <div class="token-row">
            <code class="token-value">{created.token}</code>
            <button type="button" class="btn ghost small" onClick={copyToken}>
              {copied ? <Check size={15} /> : <Copy size={15} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p class="hint">
            Copy it now. The server keeps only a hash, so it can never show this token again.
          </p>
          <div class="row-actions">
            <button type="button" class="btn ghost small" onClick={() => setCreated(null)}>
              Done
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div class="empty">
          <h2>Loading app tokens…</h2>
        </div>
      ) : loadError ? (
        <div class="empty">
          <h2>Could not load app tokens</h2>
          <p class="muted">{loadError}</p>
          <div class="row-actions">
            <button type="button" class="btn ghost" onClick={load}>
              Try again
            </button>
          </div>
        </div>
      ) : apps.length === 0 ? (
        <div class="empty">
          <h2>No app tokens</h2>
          <p class="muted">Nothing else can act as you yet.</p>
        </div>
      ) : (
        <ul class="people-list">
          {apps.map((app) => (
            <li class="person-row app-row" key={app.id}>
              <span class="app-icon">
                <KeyRound size={16} />
              </span>
              <div class="person-main">
                <strong>{app.name}</strong>
                <span class="muted">
                  made {formatWhen(app.created_at)} ·{' '}
                  {app.last_used_at ? `last used ${formatWhen(app.last_used_at)}` : 'never used'}
                </span>
              </div>
              <div class="perm-row">
                {PERM_ORDER.map((perm) => (
                  <button
                    type="button"
                    key={perm}
                    class={`perm-chip ${app.perms.includes(perm) ? 'on' : ''}`}
                    aria-pressed={app.perms.includes(perm)}
                    title={permInfo[perm] || ''}
                    disabled={Boolean(pendingId)}
                    onClick={() => toggleAppPerm(app, perm)}
                  >
                    {PERM_LABELS[perm]}
                  </button>
                ))}
              </div>
              <div class="person-actions">
                <button
                  type="button"
                  class={`btn ghost small ${confirmId === app.id ? 'danger-on' : ''}`}
                  disabled={Boolean(pendingId)}
                  onClick={() => revoke(app)}
                  title="Revoke this token"
                >
                  <Trash2 size={15} />
                  {confirmId === app.id ? 'Sure?' : 'Revoke'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {grantsSupported && grants.length > 0 && (
        <div class="card">
          <h2>Apps you signed in to</h2>
          <p class="hint">
            Apps that got access through a consent screen. Revoking signs the app out: its token
            stops working right away and it has to ask again.
          </p>
          <ul class="people-list">
            {grants.map((grant) => (
              <li class="person-row app-row" key={grant.app.id}>
                <span class="app-icon">
                  {grant.app.icon_url ? (
                    <img
                      src={grant.app.icon_url}
                      alt=""
                      onError={(event) => {
                        event.currentTarget.style.display = 'none'
                      }}
                    />
                  ) : (
                    <AppWindow size={16} />
                  )}
                </span>
                <div class="person-main">
                  <strong>{grant.app.name}</strong>
                  <span class="muted">
                    by @{grant.app.owner} · allowed {formatWhen(grant.created_at)}
                    {grant.last_used_at
                      ? ` · last used ${formatWhen(grant.last_used_at)}`
                      : ' · never used'}
                  </span>
                </div>
                <div class="perm-row">
                  {sortPerms(grant.perms).map((perm) => (
                    <span class="perm-chip on" key={perm}>
                      {PERM_LABELS[perm] || perm}
                    </span>
                  ))}
                </div>
                <div class="person-actions">
                  <button
                    type="button"
                    class={`btn ghost small ${grantConfirm === grant.app.id ? 'danger-on' : ''}`}
                    disabled={Boolean(grantPending)}
                    onClick={() => revokeGrant(grant)}
                    title="Revoke this app's access"
                  >
                    {grantConfirm === grant.app.id ? 'Sure?' : 'Revoke'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
