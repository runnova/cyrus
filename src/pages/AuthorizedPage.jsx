import { useState } from 'preact/hooks'
import Avatar from '../components/Avatar.jsx'
import { presenceWord, sameName } from '../format.js'
import { ShieldCheck, Shield, Ban, Plus } from 'lucide-preact'

export default function AuthorizedPage({ users, profiles, blocked, onAdd, onRemove, onBlock }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event) {
    event.preventDefault()
    if (busy) return
    const value = name.trim()
    if (!value) return
    setBusy(true)
    const added = await onAdd(value)
    setBusy(false)
    if (added) setName('')
  }

  return (
    <section class="page">
      <header class="page-head">
        <div>
          <h1>Authorized</h1>
          <p class="muted">
            People you’ve let in. They can call you or start a connection. To call them, you need to be on
            their authorized list too.
          </p>
        </div>
      </header>

      <form class="add-row" onSubmit={submit}>
        <div class="input-icon">
          <Shield size={16} />
          <input
            value={name}
            onInput={(event) => setName(event.currentTarget.value)}
            placeholder="Authorize someone by username"
            spellcheck={false}
            autocomplete="off"
          />
        </div>
        <button class="btn primary" type="submit" disabled={busy || !name.trim()}>
          <Plus size={16} />
          {busy ? 'Adding…' : 'Authorize'}
        </button>
      </form>

      {users.length === 0 ? (
        <div class="empty">
          <h2>Nobody authorized yet</h2>
          <p class="muted">
            Authorize a friend above (or from their contact card) so they can ring you. Blocked users are
            removed automatically.
          </p>
        </div>
      ) : (
        <ul class="people-list">
          {users.map((username) => {
            const profile = profiles[username.toLowerCase()]
            const presence = profile?.presence
            const isBlocked = blocked.some((entry) => sameName(entry, username))
            return (
              <li class="person-row" key={username.toLowerCase()}>
                <Avatar profile={profile} username={username} size="sm" />
                <div class="person-main">
                  <strong>{profile?.display_name || username}</strong>
                  <span class="handle">@{username}</span>
                </div>
                {profile && (
                  <span class={`status-chip status-${presence?.status || 'OFFLINE'}`}>
                    <span class="dot" />
                    {presenceWord(presence?.status || 'OFFLINE')}
                  </span>
                )}
                <div class="person-actions">
                  <button
                    type="button"
                    class="btn ghost small"
                    onClick={() => onRemove(username)}
                    title="Revoke authorization"
                  >
                    <ShieldCheck size={15} />
                    Revoke
                  </button>
                  {!isBlocked && (
                    <button
                      type="button"
                      class="btn ghost small danger"
                      onClick={() => onBlock(username)}
                      title="Block instead"
                    >
                      <Ban size={15} />
                      Block
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
