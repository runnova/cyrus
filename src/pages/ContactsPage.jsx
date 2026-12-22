import { useState } from 'preact/hooks'
import Avatar from '../components/Avatar.jsx'
import { presenceWord, sameName } from '../format.js'
import {
  RefreshCw,
  UserPlus,
  Phone,
  ShieldCheck,
  Shield,
  Ban,
  Trash2,
  Search,
} from 'lucide-preact'

function ContactCard({
  username,
  profile,
  isAuthorized,
  isBlocked,
  callActive,
  onCall,
  onAuthorize,
  onUnauthorize,
  onBlock,
  onUnblock,
  onRemove,
}) {
  const displayName = profile?.display_name || username
  const presence = profile?.presence
  const status = presence?.status || 'OFFLINE'

  return (
    <article class={`contact-card ${isBlocked ? 'is-blocked' : ''}`}>
      <Avatar profile={profile} username={username} />

      <div class="contact-main">
        <div class="contact-title">
          <strong>{displayName}</strong>
          <span class="handle">@{username}</span>
        </div>
        <div class="contact-sub">
          {profile ? (
            <span class={`status-chip status-${status}`}>
              <span class="dot" />
              {presenceWord(status)}
            </span>
          ) : (
            <span class="status-chip status-unknown">
              <span class="dot" />
              not refreshed yet
            </span>
          )}
          {presence?.text && <span class="presence-text">“{presence.text}”</span>}
          {isAuthorized && <span class="tag tag-good">authorized</span>}
          {isBlocked && <span class="tag tag-bad">blocked</span>}
        </div>
      </div>

      <div class="contact-actions">
        <button
          type="button"
          class="btn primary small"
          disabled={callActive || isBlocked}
          onClick={() => onCall(username)}
          title={isBlocked ? 'Unblock to call' : `Call ${username}`}
        >
          <Phone size={15} />
          Call
        </button>

        {isAuthorized ? (
          <button
            type="button"
            class="btn on small"
            onClick={() => onUnauthorize(username)}
            title="They can call you right now. Click to revoke."
          >
            <ShieldCheck size={15} />
            Authorized
          </button>
        ) : (
          <button
            type="button"
            class="btn ghost small"
            disabled={isBlocked}
            onClick={() => onAuthorize(username)}
            title={isBlocked ? 'Unblock first' : `Allow ${username} to connect to you`}
          >
            <Shield size={15} />
            Authorize
          </button>
        )}

        {isBlocked ? (
          <button
            type="button"
            class="btn danger-on small"
            onClick={() => onUnblock(username)}
            title="Stop blocking them"
          >
            <Ban size={15} />
            Blocked
          </button>
        ) : (
          <button
            type="button"
            class="btn ghost small"
            onClick={() => onBlock(username)}
            title={`Block ${username}`}
          >
            <Ban size={15} />
            Block
          </button>
        )}

        <button
          type="button"
          class="btn ghost small icon-only danger"
          onClick={() => onRemove(username)}
          title="Remove contact"
          aria-label={`Remove ${username}`}
        >
          <Trash2 size={15} />
        </button>
      </div>
    </article>
  )
}

export default function ContactsPage({
  contacts,
  profiles,
  authorized,
  blocked,
  callActive,
  refreshing,
  onRefresh,
  onAdd,
  onRemove,
  onCall,
  onAuthorize,
  onUnauthorize,
  onBlock,
  onUnblock,
}) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')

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

  const lowered = query.trim().toLowerCase()
  const shown = lowered
    ? contacts.filter((username) => {
        const profile = profiles[username.toLowerCase()]
        const displayName = (profile?.display_name || '').toLowerCase()
        return username.toLowerCase().includes(lowered) || displayName.includes(lowered)
      })
    : contacts

  return (
    <section class="page">
      <header class="page-head">
        <div>
          <h1>Contacts</h1>
          <p class="muted">
            Your address book, saved in your Cyrus keys. Calling also needs you on their authorized list.
          </p>
        </div>
        <div class="head-actions">
          <button
            type="button"
            class="btn ghost"
            onClick={onRefresh}
            disabled={refreshing || !contacts.length}
            title="Refresh everyone's presence"
          >
            <RefreshCw size={16} />
            {refreshing ? 'Refreshing…' : 'Refresh presence'}
          </button>
        </div>
      </header>

      <form class="add-row" onSubmit={submit}>
        <div class="input-icon">
          <UserPlus size={16} />
          <input
            value={name}
            onInput={(event) => setName(event.currentTarget.value)}
            placeholder="Add a contact by username"
            spellcheck={false}
            autocomplete="off"
          />
        </div>
        <button class="btn primary" type="submit" disabled={busy || !name.trim()}>
          {busy ? 'Adding…' : 'Add contact'}
        </button>
      </form>

      {contacts.length > 4 && (
        <div class="input-icon search-row">
          <Search size={16} />
          <input
            value={query}
            onInput={(event) => setQuery(event.currentTarget.value)}
            placeholder="Filter contacts"
            spellcheck={false}
            autocomplete="off"
          />
        </div>
      )}

      {contacts.length === 0 ? (
        <div class="empty">
          <h2>No contacts yet</h2>
          <p class="muted">
            Add someone by username to see their presence, authorize them, or give them a call.
          </p>
        </div>
      ) : shown.length === 0 ? (
        <div class="empty">
          <p class="muted">Nobody matches “{query.trim()}”.</p>
        </div>
      ) : (
        <div class="contact-list">
          {shown.map((username) => (
            <ContactCard
              key={username.toLowerCase()}
              username={username}
              profile={profiles[username.toLowerCase()]}
              isAuthorized={authorized.some((entry) => sameName(entry, username))}
              isBlocked={blocked.some((entry) => sameName(entry, username))}
              callActive={callActive}
              onCall={onCall}
              onAuthorize={onAuthorize}
              onUnauthorize={onUnauthorize}
              onBlock={onBlock}
              onUnblock={onUnblock}
              onRemove={onRemove}
            />
          ))}
        </div>
      )}
    </section>
  )
}
