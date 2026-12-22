import { useState } from 'preact/hooks'
import Avatar from '../components/Avatar.jsx'
import { Ban, Plus } from 'lucide-preact'

export default function BlockedPage({ users, profiles, onAdd, onRemove }) {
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
          <h1>Blocked</h1>
          <p class="muted">
            Blocked users can’t call you or keep a connection open. Blocking also removes them from your
            authorized list and cuts any active connection.
          </p>
        </div>
      </header>

      <form class="add-row" onSubmit={submit}>
        <div class="input-icon">
          <Ban size={16} />
          <input
            value={name}
            onInput={(event) => setName(event.currentTarget.value)}
            placeholder="Block someone by username"
            spellcheck={false}
            autocomplete="off"
          />
        </div>
        <button class="btn primary" type="submit" disabled={busy || !name.trim()}>
          <Plus size={16} />
          {busy ? 'Blocking…' : 'Block'}
        </button>
      </form>

      {users.length === 0 ? (
        <div class="empty">
          <h2>Nobody blocked</h2>
          <p class="muted">Your block list is empty. Peaceful.</p>
        </div>
      ) : (
        <ul class="people-list">
          {users.map((username) => {
            const profile = profiles[username.toLowerCase()]
            return (
              <li class="person-row" key={username.toLowerCase()}>
                <Avatar profile={profile} username={username} size="sm" />
                <div class="person-main">
                  <strong>{profile?.display_name || username}</strong>
                  <span class="handle">@{username}</span>
                </div>
                <span class="tag tag-bad">blocked</span>
                <div class="person-actions">
                  <button
                    type="button"
                    class="btn ghost small"
                    onClick={() => onRemove(username)}
                    title="Stop blocking"
                  >
                    <Ban size={15} />
                    Unblock
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
