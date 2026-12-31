import { useCallback, useEffect, useState } from 'preact/hooks'
import { AppWindow, Ban, Check, Copy, Plus, Trash2 } from 'lucide-preact'
import { formatWhen } from '../format.js'
import { PERM_LABELS, sortPerms } from '../perms.js'

function parseURIs(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

function AppIcon({ iconUrl, size = 16 }) {
  return (
    <span class="app-icon">
      {iconUrl ? (
        <img
          src={iconUrl}
          alt=""
          onError={(event) => {
            event.currentTarget.style.display = 'none'
          }}
        />
      ) : (
        <AppWindow size={size} />
      )}
    </span>
  )
}

function DevAppCard({ app, api, toast, fail, onUpdated, onDeleted }) {
  const [name, setName] = useState(app.name)
  const [iconUrl, setIconUrl] = useState(app.icon_url || '')
  const [allowLocalhost, setAllowLocalhost] = useState(app.allow_localhost)
  const [urisText, setUrisText] = useState((app.redirect_uris || []).join('\n'))
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [copied, setCopied] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const [users, setUsers] = useState(null)
  const [usersError, setUsersError] = useState(null)
  const [pendingUser, setPendingUser] = useState(null)
  const [confirmBan, setConfirmBan] = useState(null)

  const dirty =
    name.trim() !== app.name ||
    iconUrl.trim() !== (app.icon_url || '') ||
    allowLocalhost !== app.allow_localhost ||
    parseURIs(urisText).join('\n') !== (app.redirect_uris || []).join('\n')

  const loadUsers = useCallback(async () => {
    setUsersError(null)
    try {
      const data = await api.listDevAppUsers(app.id)
      setUsers(data?.users || [])
    } catch (err) {
      if (err?.status === 401) {
        fail(err, 'Could not load the app users.')
        return
      }
      setUsers([])
      setUsersError(err?.message || 'Could not load the app users.')
    }
  }, [api, app.id, fail])

  useEffect(() => {
    loadUsers()
  }, [loadUsers])

  async function copyId() {
    try {
      await navigator.clipboard.writeText(app.id)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast('Could not copy it. Select the ID and copy it yourself.', 'error')
    }
  }

  async function save(event) {
    event.preventDefault()
    if (saving || !dirty) return
    const label = name.trim()
    if (!label) {
      toast('Name the app first.', 'error')
      return
    }

    setSaving(true)
    try {
      const data = await api.updateDevApp(app.id, {
        name: label,
        icon_url: iconUrl.trim(),
        allow_localhost: allowLocalhost,
        redirect_uris: parseURIs(urisText),
      })
      const next = data.app
      setName(next.name)
      setIconUrl(next.icon_url || '')
      setAllowLocalhost(next.allow_localhost)
      setUrisText((next.redirect_uris || []).join('\n'))
      onUpdated(next)
      setSaved(true)
      toast(`Saved ${next.name}.`, 'good')
    } catch (err) {
      fail(err, 'Could not save the app.')
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (deleting) return
    if (!confirmDelete) {
      setConfirmDelete(true)
      return
    }
    setConfirmDelete(false)
    setDeleting(true)
    try {
      await api.deleteDevApp(app.id)
      onDeleted(app.id)
      toast(`Deleted ${app.name}. Its sign-ins are revoked.`, 'info')
    } catch (err) {
      fail(err, 'Could not delete the app.')
      setDeleting(false)
    }
  }

  async function setBanned(user, banned) {
    if (pendingUser) return
    if (banned && confirmBan !== user.username) {
      setConfirmBan(user.username)
      return
    }
    setConfirmBan(null)
    setPendingUser(user.username)
    try {
      const data = banned
        ? await api.banDevAppUser(app.id, user.username)
        : await api.unbanDevAppUser(app.id, user.username)
      setUsers(data?.users || [])
      toast(
        banned ? `Banned @${user.username} from ${app.name}.` : `Unbanned @${user.username}.`,
        banned ? 'info' : 'good',
      )
    } catch (err) {
      fail(err, banned ? 'Could not ban that user.' : 'Could not unban that user.')
    } finally {
      setPendingUser(null)
    }
  }

  const activeUsers = (users || []).filter((user) => !user.banned)
  const bannedUsers = (users || []).filter((user) => user.banned)

  return (
    <form class="card dev-app" onSubmit={save}>
      <div class="dev-app-head">
        <AppIcon iconUrl={app.icon_url} />
        <div class="person-main">
          <strong>{app.name}</strong>
          <span class="muted">made {formatWhen(app.created_at)}</span>
        </div>
        <div class="person-actions">
          <button
            type="button"
            class={`btn ghost small ${confirmDelete ? 'danger-on' : ''}`}
            disabled={deleting || saving}
            onClick={remove}
            title="Delete this app and revoke everyone's sign-in"
          >
            <Trash2 size={15} />
            {confirmDelete ? 'Sure?' : 'Delete'}
          </button>
        </div>
      </div>

      <label class="field">
        <span>App name</span>
        <input
          value={name}
          maxLength={60}
          spellcheck={false}
          autocomplete="off"
          onInput={(event) => {
            setName(event.currentTarget.value)
            setSaved(false)
          }}
        />
      </label>

      <label class="field">
        <span>Icon URL</span>
        <input
          value={iconUrl}
          spellcheck={false}
          autocomplete="off"
          placeholder="https://example.com/icon.png"
          onInput={(event) => {
            setIconUrl(event.currentTarget.value)
            setSaved(false)
          }}
        />
      </label>

      <div class="field">
        <span>App ID</span>
        <div class="token-row">
          <code class="token-value">{app.id}</code>
          <button type="button" class="btn ghost small" onClick={copyId}>
            {copied ? <Check size={15} /> : <Copy size={15} />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <p class="hint dev-hint">
          Public: it goes in the sign-in URL your app sends people to.
        </p>
      </div>

      <label class="field">
        <span>Redirect URIs</span>
        <textarea
          rows={3}
          value={urisText}
          spellcheck={false}
          autocomplete="off"
          placeholder={'https://myapp.example/callback\nhttp://localhost:3000/callback'}
          onInput={(event) => {
            setUrisText(event.currentTarget.value)
            setSaved(false)
          }}
        />
        <p class="hint dev-hint">
          One per line: each page people sign in from. https://, or http:// on localhost. So
          other urls cant use your app.
        </p>
      </label>

      <label class="switch dev-switch">
        <input
          type="checkbox"
          checked={allowLocalhost}
          onChange={(event) => {
            setAllowLocalhost(event.currentTarget.checked)
            setSaved(false)
          }}
        />
        <span class="switch-track" aria-hidden="true" />
        <span class="switch-text">
          <strong>Allow signing in from localhost</strong>
          <span>
            Any http://localhost or http://127.0.0.1 address can sign in, on any port, without
            adding it here. Handy while you build; turn it off once people use your app.
          </span>
        </span>
      </label>

      <div class="row-actions dev-actions">
        <button class="btn primary small" type="submit" disabled={saving || !dirty}>
          {saving ? 'Saving…' : saved ? 'Saved' : 'Save changes'}
        </button>
        {dirty && (
          <span class="muted dev-dirty">
            Unsaved changes
          </span>
        )}
      </div>

      <div class="dev-users">
        <div class="dev-users-head">
          <strong>Users</strong>
          {users && (
            <span class="muted">
              {activeUsers.length} signed in · {bannedUsers.length} banned
            </span>
          )}
        </div>
        {usersError ? (
          <p class="hint dev-hint">
            {usersError}{' '}
            <button type="button" class="btn ghost small" onClick={loadUsers}>
              Try again
            </button>
          </p>
        ) : users === null ? (
          <p class="muted dev-hint">Loading users…</p>
        ) : users.length === 0 ? (
          <p class="muted dev-hint">Nobody has signed in to this app yet.</p>
        ) : (
          <ul class="people-list">
            {users.map((user) => (
              <li class="person-row dev-user-row" key={user.user_id || user.username}>
                <div class="person-main">
                  <strong>
                    @{user.username}
                    {user.banned && <span class="tag tag-bad dev-tag">banned</span>}
                  </strong>
                  <span class="muted">
                    {user.authorized_at
                      ? `signed in ${formatWhen(user.authorized_at)}`
                      : 'never signed in'}
                    {user.last_used_at ? ` · last used ${formatWhen(user.last_used_at)}` : ''}
                  </span>
                  {user.perms?.length > 0 && (
                    <div class="perm-row dev-user-perms">
                      {sortPerms(user.perms).map((perm) => (
                        <span class="perm-chip on" key={perm}>
                          {PERM_LABELS[perm] || perm}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div class="person-actions">
                  {user.banned ? (
                    <button
                      type="button"
                      class="btn ghost small"
                      disabled={Boolean(pendingUser)}
                      onClick={() => setBanned(user, false)}
                    >
                      Unban
                    </button>
                  ) : (
                    <button
                      type="button"
                      class={`btn ghost small ${confirmBan === user.username ? 'danger-on' : ''}`}
                      disabled={Boolean(pendingUser)}
                      onClick={() => setBanned(user, true)}
                      title="Ban this user and revoke their sign-in"
                    >
                      <Ban size={15} />
                      {confirmBan === user.username ? 'Sure?' : 'Ban'}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </form>
  )
}

export default function DeveloperPage({ api, toast, report }) {
  const [apps, setApps] = useState([])
  const [maxApps, setMaxApps] = useState(3)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [name, setName] = useState('')
  const [iconUrl, setIconUrl] = useState('')
  const [busy, setBusy] = useState(false)

  const fail = useCallback(
    (err, fallback) => {
      if (err?.status === 401) report(err, fallback)
      else toast(err?.message || fallback || 'Something went wrong.', 'error')
    },
    [report, toast],
  )

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const data = await api.listDevApps()
      setApps(data?.apps || [])
      if (Number.isFinite(data?.max_apps)) setMaxApps(data.max_apps)
    } catch (err) {
      if (err?.status === 401) {
        report(err, 'Your session expired. Log in again.')
      } else if (err?.status === 404) {
        setLoadError('This server does not have developer apps yet. Update it first.')
      } else {
        setLoadError(err?.message || 'Could not load your apps.')
      }
    } finally {
      setLoading(false)
    }
  }, [api, report])

  useEffect(() => {
    load()
  }, [load])

  async function create(event) {
    event.preventDefault()
    if (busy) return
    const label = name.trim()
    if (!label) {
      toast('Name the app first.', 'error')
      return
    }

    setBusy(true)
    try {
      const data = await api.createDevApp({ name: label, icon_url: iconUrl.trim() })
      setApps((list) => [...list, data.app])
      setName('')
      setIconUrl('')
      toast(`Made ${data.app.name}.`, 'good')
    } catch (err) {
      fail(err, 'Could not create the app.')
    } finally {
      setBusy(false)
    }
  }

  const atLimit = apps.length >= maxApps

  return (
    <section class="page">
      <div class="card">
        <h2>Developer apps</h2>
        <p class="hint">
          Register an app so other people can sign in to it with their Cyrus account. Each app
          gets an ID and the redirect URIs it may send people back to; people approve it on a
          consent screen and the app gets a token scoped to the permissions they allowed.
        </p>
        <form class="app-form" onSubmit={create}>
          <label class="field">
            <span>App name</span>
            <input
              value={name}
              maxLength={60}
              disabled={atLimit}
              spellcheck={false}
              autocomplete="off"
              placeholder="e.g. pomelo"
              onInput={(event) => setName(event.currentTarget.value)}
            />
          </label>
          <label class="field">
            <span>Icon URL <span class="muted">(optional)</span></span>
            <input
              value={iconUrl}
              disabled={atLimit}
              spellcheck={false}
              autocomplete="off"
              placeholder="https://example.com/icon.png"
              onInput={(event) => setIconUrl(event.currentTarget.value)}
            />
          </label>
          <div class="row-actions">
            <button class="btn primary" type="submit" disabled={busy || atLimit || !name.trim()}>
              <Plus size={16} />
              {busy ? 'Creating…' : 'Create app'}
            </button>
            <span class="muted dev-count">
              {apps.length} of {maxApps} apps
            </span>
          </div>
          {atLimit && (
            <p class="hint dev-hint">
              You have reached the limit of {maxApps} apps. Delete one to add another.
            </p>
          )}
        </form>
      </div>

      {loading ? (
        <div class="empty">
          <h2>Loading your apps…</h2>
        </div>
      ) : loadError ? (
        <div class="empty">
          <h2>Could not load your apps</h2>
          <p class="muted">{loadError}</p>
          <div class="row-actions">
            <button type="button" class="btn ghost" onClick={load}>
              Try again
            </button>
          </div>
        </div>
      ) : apps.length === 0 ? (
        <div class="empty">
          <h2>No apps yet</h2>
          <p class="muted">Register one above to let people sign in with Cyrus.</p>
        </div>
      ) : (
        apps.map((app) => (
          <DevAppCard
            key={app.id}
            app={app}
            api={api}
            toast={toast}
            fail={fail}
            onUpdated={(next) =>
              setApps((list) => list.map((item) => (item.id === next.id ? next : item)))
            }
            onDeleted={(id) => setApps((list) => list.filter((item) => item.id !== id))}
          />
        ))
      )}
    </section>
  )
}
