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
          <button
            class={`btn primary small icon-only ${busy ? 'is-busy' : ''}`}
            type="submit"
            disabled={busy || !name.trim()}
            title="Block"
            aria-label="Block"
          >
            <Plus size={16} />
          </button>
        </div>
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
