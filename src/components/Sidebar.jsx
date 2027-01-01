import Avatar from './Avatar.jsx'
import {
  Users,
  Phone,
  ArrowDownUp,
  Ban,
  KeyRound,
  Code,
  User,
  Settings,
  RefreshCw,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-preact'

const STATUS_TEXT = {
  open: 'Live',
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  unauthorized: 'Signed out',
}

export default function Sidebar({ me, page, onNavigate, counts, sseStatus, refreshing, onRefresh, collapsed, onToggleSidebar }) {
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
    { id: 'transfers', label: 'Transfers', icon: ArrowDownUp, count: counts.transfers },
    { id: 'blocked', label: 'Blocked', icon: Ban, count: counts.blocked },
    { id: 'apps', label: 'Apps', icon: KeyRound, count: 0 },
    { id: 'developer', label: 'Developer', icon: Code, count: 0 },
    { id: 'profile', label: 'Profile', icon: User, count: 0 },
    { id: 'settings', label: 'Settings', icon: Settings, count: 0 },
  ]

  return (
    <aside class={`sidebar ${collapsed ? 'collapsed' : ''}`}>
      <div class="brand brand-small">
        <img src="cyrus.png" alt="" />
        <button
          type="button"
          class="btn ghost small icon-only brand-toggle"
          onClick={onToggleSidebar}
          title={collapsed ? 'Show sidebar' : 'Hide sidebar'}
          aria-label={collapsed ? 'Show sidebar' : 'Hide sidebar'}
          aria-expanded={!collapsed}
        >
          {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
        </button>
      </div>

      {me && (
        <div class="me-card">
          <button type="button" class="me-card-main" onClick={() => onNavigate('profile')}>
            <Avatar profile={myProfile} username={me.username} size="md" status={presence.status} />
            <span class="me-text">
              <strong>{myProfile.display_name}</strong>
              <span class="muted">@{me.username}</span>
            </span>
          </button>
          <button
            type="button"
            class={`btn ghost small icon-only me-refresh ${refreshing ? 'is-busy' : ''}`}
            onClick={onRefresh}
            disabled={refreshing || !counts.contacts}
            title={refreshing ? 'Refreshing presence…' : "Refresh everyone's presence"}
            aria-label="Refresh presence"
          >
            <RefreshCw size={15} />
          </button>
        </div>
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
              title={collapsed ? item.label : undefined}
              aria-label={collapsed ? item.label : undefined}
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
      </div>
    </aside>
  )
}
