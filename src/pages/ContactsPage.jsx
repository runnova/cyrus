import { useEffect, useRef, useState } from 'preact/hooks'
import Avatar from '../components/Avatar.jsx'
import { sameName, safeImageUrl } from '../format.js'
import {
  UserPlus,
  Plus,
  Phone,
  Video,
  Paperclip,
  ShieldCheck,
  Shield,
  Ban,
  Trash2,
  Search,
  EllipsisVertical,
} from 'lucide-preact'

function ContactCard({
  username,
  profile,
  isAuthorized,
  isBlocked,
  callActive,
  onCall,
  onVideoCall,
  onSendFile,
  onAuthorize,
  onUnauthorize,
  onBlock,
  onUnblock,
  onRemove,
}) {
  const displayName = profile?.display_name || username
  const presence = profile?.presence
  const status = presence?.status || 'OFFLINE'
  const banner = safeImageUrl(profile?.banner)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef(null)

  useEffect(() => {
    if (!menuOpen) return

    function onPointerDown(event) {
      if (menuRef.current && !menuRef.current.contains(event.target)) setMenuOpen(false)
    }
    function onKeyDown(event) {
      if (event.key === 'Escape') setMenuOpen(false)
    }

    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  function run(action) {
    setMenuOpen(false)
    action(username)
  }

  return (
    <article class={`contact-card ${isBlocked ? 'is-blocked' : ''} ${banner ? 'has-banner' : ''}`}>
      {banner && (
        <div
          class="contact-banner"
          style={{ backgroundImage: `url("${banner.replace(/"/g, '%22')}")` }}
        />
      )}

      <div class="contact-row">
        <Avatar
          profile={profile}
          username={username}
          status={profile ? status : undefined}
        />

        <div class="contact-main">
          <div class="contact-title">
            <strong>{displayName}</strong>
            <span class="handle">@{username}</span>
          </div>
          <div class="contact-sub">
            {!profile && <span class="muted">not refreshed yet</span>}
            {presence?.text && <span class="presence-text">“{presence.text}”</span>}
            {(isAuthorized == false) && <span class="tag tag-bad">unauthorized</span>}
            {isBlocked && <span class="tag tag-bad">blocked</span>}
          </div>
        </div>

        <div class="contact-actions">
          <button
            type="button"
            class="btn primary small callbtn"
            disabled={callActive || isBlocked}
            onClick={() => onCall(username)}
            title={isBlocked ? 'Unblock to call' : `Call ${username}`}
          >
            <Phone size={15} />
          </button>

          <button
            type="button"
            class="btn ghost small callbtn"
            disabled={callActive || isBlocked}
            onClick={() => onVideoCall(username)}
            title={isBlocked ? 'Unblock to call' : `Video call ${username}`}
          >
            <Video size={15} />
          </button>

          <button
            type="button"
            class="btn ghost small callbtn"
            disabled={callActive || isBlocked}
            onClick={() => onSendFile(username)}
            title={isBlocked ? 'Unblock to send files' : `Send files to ${username}`}
            aria-label={`Send files to ${username}`}
          >
            <Paperclip size={15} />
          </button>

          {isAuthorized ? (
            <button
              type="button"
              class="btn on small"
              onClick={() => onUnauthorize(username)}
              title="They can call you right now. Click to revoke."
            >
              <ShieldCheck size={15} />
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
            </button>
          )}

          <div class="menu-wrap" ref={menuRef}>
            <button
              type="button"
              class="btn ghost small icon-only"
              onClick={() => setMenuOpen((open) => !open)}
              title="More actions"
              aria-label={`More actions for ${username}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
            >
              <EllipsisVertical size={15} />
            </button>

            {menuOpen && (
              <div class="menu" role="menu">
                {isBlocked ? (
                  <button
                    type="button"
                    class="menu-item"
                    role="menuitem"
                    onClick={() => run(onUnblock)}
                  >
                    <Ban size={15} />
                    Unblock
                  </button>
                ) : (
                  <button
                    type="button"
                    class="menu-item danger"
                    role="menuitem"
                    onClick={() => run(onBlock)}
                  >
                    <Ban size={15} />
                    Block
                  </button>
                )}

                <button
                  type="button"
                  class="menu-item danger"
                  role="menuitem"
                  onClick={() => run(onRemove)}
                >
                  <Trash2 size={15} />
                  Remove contact
                </button>
              </div>
            )}
          </div>
        </div>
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
  onAdd,
  onRemove,
  onCall,
  onVideoCall,
  onSendFile,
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
          <button
            class={`btn primary small icon-only ${busy ? 'is-busy' : ''}`}
            type="submit"
            disabled={busy || !name.trim()}
            title="Add contact"
            aria-label="Add contact"
          >
            <Plus size={16} />
          </button>
        </div>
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
              onVideoCall={onVideoCall}
              onSendFile={onSendFile}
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
