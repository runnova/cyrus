import { useState } from 'preact/hooks'
import Avatar from '../components/Avatar.jsx'
import { formatDate, safeImageUrl, validAccent } from '../format.js'
import { loadSettings, saveSettings } from '../storage.js'
import { enablePush, disablePush, pushPermission, pushSupported } from '../push.js'
import SicnorpMessage from '../components/SicnorpMessage.jsx'
import { LogOut, Save } from 'lucide-preact'

const STATUS_OPTIONS = [
  { value: 'ONLINE', label: 'Online' },
  { value: 'AWAY', label: 'Away' },
  { value: 'OFFLINE', label: 'Offline' },
]

function fromMe(me) {
  return {
    display_name: me.profile?.display_name || me.username,
    avatar: typeof me.profile?.avatar === 'string' ? me.profile.avatar : '',
    banner: typeof me.profile?.banner === 'string' ? me.profile.banner : '',
    accent: typeof me.profile?.accent === 'string' ? me.profile.accent : '',
    status: me.presence?.status || 'ONLINE',
    text: me.presence?.text || '',
  }
}

export default function ProfilePage({ api, me, toast, report, onSaved, onLogout }) {
  const [form, setForm] = useState(() => fromMe(me))
  const [busy, setBusy] = useState(false)
  const [settings, setSettings] = useState(() => loadSettings())
  const [notifications, setNotifications] = useState(() => loadSettings().notifications)
  const [permission, setPermission] = useState(() => pushPermission())

  function toggleForceTurn(value) {
    setSettings(saveSettings({ ...loadSettings(), forceTurn: value }))
    toast(
      value
        ? 'Calls and transfers will always go through TURN.'
        : 'Calls and transfers can connect directly again.',
      'info',
    )
  }

  async function toggleNotifications(value) {
    if (value) {
      if (!pushSupported()) {
        toast('This browser cannot show notifications.', 'error')
        return
      }
      if (pushPermission() === 'denied') {
        setPermission('denied')
        toast('Notifications are blocked for this site. Allow them in your browser settings first.', 'error')
        return
      }
      try {
        await enablePush(api)
      } catch (err) {
        setPermission(pushPermission())
        toast(err?.message || 'Could not turn on call notifications.', 'error')
        return
      }
      setSettings(saveSettings({ ...loadSettings(), notifications: true }))
      setNotifications(true)
      setPermission(pushPermission())
      toast('Call notifications are on for this device.', 'info')
      return
    }
    try {
      await disablePush(api)
    } catch {
    }
    setSettings(saveSettings({ ...loadSettings(), notifications: false }))
    setNotifications(false)
    toast('Call notifications are off.', 'info')
  }

  function setField(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }))
  }

  async function save(event) {
    event.preventDefault()
    if (busy) return

    const displayName = form.display_name.trim()
    const avatar = form.avatar.trim()
    const banner = form.banner.trim()
    const accent = form.accent.trim()
    const status = form.status
    const text = form.text.trim()

    if (!displayName) {
      toast('Pick a display name first.', 'error')
      return
    }
    if (displayName.length > 80) {
      toast('Display names are capped at 80 characters.', 'error')
      return
    }
    if (accent && !validAccent(accent)) {
      toast('Accent has to be a hex color, like #6ea8fe.', 'error')
      return
    }
    if (avatar.length > 400 || banner.length > 400) {
      toast('Avatar and banner URLs must stay under 400 characters.', 'error')
      return
    }
    if (text.length > 200) {
      toast('Presence text is capped at 200 characters.', 'error')
      return
    }

    const profile = me.profile || {}
    const tasks = []

    if (displayName !== (profile.display_name || '')) {
      tasks.push(api.putKey('profile/display_name', displayName))
    }
    if (avatar !== (typeof profile.avatar === 'string' ? profile.avatar : '')) {
      tasks.push(api.putKey('profile/avatar', avatar))
    }
    if (banner !== (typeof profile.banner === 'string' ? profile.banner : '')) {
      tasks.push(api.putKey('profile/banner', banner))
    }
    const currentAccent = typeof profile.accent === 'string' ? profile.accent : ''
    if (accent !== currentAccent) {
      tasks.push(api.putKey('profile/accent', accent))
    }
    const presence = me.presence || {}
    if (status !== presence.status || text !== (presence.text || '')) {
      tasks.push(api.setPresence(status, text))
    }

    if (!tasks.length) {
      toast('Nothing changed.', 'info')
      return
    }

    setBusy(true)
    let failure = null
    try {
      const results = await Promise.allSettled(tasks)
      const rejected = results.find((result) => result.status === 'rejected')
      if (rejected) failure = rejected.reason

      const fresh = await api.me()
      onSaved(fresh)
      setForm(fromMe(fresh))

      if (failure) report(failure, 'Some profile fields could not be saved.')
      else toast('Profile saved.', 'good')
    } catch (err) {
      report(err, 'Could not save the profile.')
    } finally {
      setBusy(false)
    }
  }

  const previewAvatar = {
    display_name: form.display_name.trim() || me.username,
    avatar: form.avatar,
  }
  const banner = safeImageUrl(form.banner)
  const status = STATUS_OPTIONS.some((option) => option.value === form.status) ? form.status : 'ONLINE'

  return (
    <section class="page">
      <div class="profile-grid">
        <form class="card profile-form" onSubmit={save}>
          <label class="field">
            <span>Display name</span>
            <input
              value={form.display_name}
              maxLength={80}
              onInput={(event) => setField('display_name', event.currentTarget.value)}
              placeholder={me.username}
              spellcheck={false}
            />
          </label>

          <label class="field">
            <span>Avatar URL</span>
            <input
              value={form.avatar}
              onInput={(event) => setField('avatar', event.currentTarget.value)}
              placeholder="https://example.com/avatar.png"
              spellcheck={false}
            />
          </label>

          <label class="field">
            <span>Banner URL</span>
            <input
              value={form.banner}
              onInput={(event) => setField('banner', event.currentTarget.value)}
              placeholder="https://example.com/banner.png"
              spellcheck={false}
            />
          </label>

          <div class="field">
            <span>Accent color</span>
            <div class="accent-row">
              <input
                type="color"
                class="color-input"
                value={validAccent(form.accent) ? form.accent : '#6ea8fe'}
                onInput={(event) => setField('accent', event.currentTarget.value)}
                aria-label="Accent color picker"
              />
              <input
                value={form.accent}
                onInput={(event) => setField('accent', event.currentTarget.value)}
                placeholder="#6ea8fe (blank for the default)"
                spellcheck={false}
              />
              <button
                type="button"
                class="btn ghost small"
                onClick={() => setField('accent', '')}
                disabled={!form.accent}
              >
                Default
              </button>
            </div>
          </div>

          <div class="field-row">
            <label class="field">
              <span>Presence</span>
              <select
                value={status}
                onInput={(event) => setField('status', event.currentTarget.value)}
              >
                {STATUS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label class="field grow">
              <span>Presence text</span>
              <input
                value={form.text}
                maxLength={200}
                onInput={(event) => setField('text', event.currentTarget.value)}
                placeholder="what are you up to?"
              />
            </label>
          </div>
          <p class="hint">
            An open live connection marks you online by itself; picking Away or Offline overrides that
            until it reconnects.
          </p>

          <div class="row-actions">
            <button class="btn primary" type="submit" disabled={busy}>
              <Save size={16} />
              {busy ? 'Saving…' : 'Save profile'}
            </button>
          </div>
        </form>

        <div class="profile-side">
          <div class="card preview-card">
            <h2>Preview</h2>
            <div class="profile-preview">
              <div
                class="preview-banner"
                style={
                  banner
                    ? { backgroundImage: `url("${banner.replace(/"/g, '%22')}")` }
                    : undefined
                }
              />
              <div class="preview-body">
                <span class="preview-avatar">
                  <Avatar profile={previewAvatar} username={me.username} size="xl" status={status} />
                </span>
                <div class="preview-text">
                  <strong>{previewAvatar.display_name}</strong>
                  <span class="handle">@{me.username}</span>
                  {form.text.trim() && (
                    <div class="preview-presence">
                      <span class="presence-text">“{form.text.trim()}”</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div class="card info-card">
            <h2>Account</h2>
            <dl class="info-list">
              <div>
                <dt>Username</dt>
                <dd>@{me.username}</dd>
              </div>
              <div>
                <dt>Email</dt>
                <dd>{me.email}</dd>
              </div>
              <div>
                <dt>Joined</dt>
                <dd>{formatDate(me.created_at) || 'unknown'}</dd>
              </div>
            </dl>
          </div>

          <div class="card">
            <h2>Connection</h2>
            <label class="switch">
              <input
                type="checkbox"
                checked={settings.forceTurn}
                onChange={(event) => toggleForceTurn(event.currentTarget.checked)}
              />
              <span class="switch-track" aria-hidden="true" />
              <span class="switch-text">
                <strong>Always use TURN</strong>
                <span>
                  Send calls and file transfers through the TURN relay only, never a direct
                  connection. Applies to the next call or transfer. Saved on this device.
                </span>
              </span>
            </label>
          </div>

          <SicnorpMessage toast={toast} />

          <div class="card">
            <h2>Notifications</h2>
            <label class="switch">
              <input
                type="checkbox"
                checked={notifications}
                disabled={permission === 'unsupported'}
                onChange={(event) => toggleNotifications(event.currentTarget.checked)}
              />
              <span class="switch-track" aria-hidden="true" />
              <span class="switch-text">
                <strong>Call notifications</strong>
                <span>
                  {permission === 'unsupported'
                    ? 'This browser cannot show notifications.'
                    : permission === 'denied'
                      ? 'Notifications are blocked for this site. Allow them in your browser settings, then turn this on again.'
                      : 'Get a system notification when someone calls or sends files, even when Cyrus is closed. Works per device.'}
                </span>
              </span>
            </label>
          </div>
        </div>
      </div>

      <div class="profile-foot">
        <button type="button" class="btn ghost danger" onClick={onLogout}>
          <LogOut size={16} />
          Log out
        </button>
      </div>
    </section>
  )
}
