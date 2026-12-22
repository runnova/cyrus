import Avatar from './Avatar.jsx'
import {
  Users,
  Phone,
  ShieldCheck,
  Ban,
  User,
  LogOut,
} from 'lucide-preact'

const STATUS_TEXT = {
  open: 'Live',
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  unauthorized: 'Signed out',
}

export default function Sidebar({ me, page, onNavigate, counts, sseStatus, onLogout }) {
  const myProfile = me
    ? {
        display_name: me.profile?.display_name || me.username,
        avatar: me.profile?.avatar,
      }
    : null
  const presence = me?.presence || { status: 'OFFLINE', text: null }

  const navItems = [
    { id: 'contacts', label: 'Contacts', icon: Users, count: counts.contacts },
    { id: 'calls', label: 'Calls', icon: Phone, count: counts.calls },
    { id: 'authorized', label: 'Authorized', icon: ShieldCheck, count: counts.authorized },
    { id: 'blocked', label: 'Blocked', icon: Ban, count: counts.blocked },
    { id: 'profile', label: 'Profile', icon: User, count: 0 },
  ]

  return (
    <aside class="sidebar">
      <div class="brand">
        <span class="brand-mark">C</span>
        <span class="brand-name">Cyrus</span>
      </div>

      {me && (
        <button type="button" class="me-card" onClick={() => onNavigate('profile')}>
          <Avatar profile={myProfile} username={me.username} size="md" />
          <span class="me-text">
            <strong>{myProfile.display_name}</strong>
            <span class="muted">@{me.username}</span>
          </span>
          <span class={`presence-dot ${presence.status}`} title={presence.status} />
        </button>
      )}

      <nav class="nav">
        {navItems.map((item) => {
          const IconComponent = item.icon
          const active = page === item.id
          return (
            <button
              type="button"
              key={item.id}
              class={`nav-item ${active ? 'active' : ''}`}
              onClick={() => onNavigate(item.id)}
              aria-current={active ? 'page' : undefined}
            >
              <IconComponent />
              <span class="nav-label">{item.label}</span>
              {item.count > 0 && <span class="nav-count">{item.count}</span>}
            </button>
          )
        })}
      </nav>

      <div class="sidebar-foot">
        <div class={`conn conn-${sseStatus}`}>
          <span class="conn-dot" />
          <span>{STATUS_TEXT[sseStatus] || sseStatus}</span>
        </div>
        <button type="button" class="btn ghost small" onClick={onLogout}>
          <LogOut size={16} />
          Log out
        </button>
      </div>
    </aside>
  )
}
