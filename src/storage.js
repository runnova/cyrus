export const DEFAULT_SERVER = 'https://darkdot.rotur.page'

const SESSION_KEY = 'cyrus.session'
const CALLLOG_KEY = 'cyrus.calllog'
const SETTINGS_KEY = 'cyrus.settings'
const SICNORP_KEY = 'cyrus.sicnorp'
export const SICNORP_MAX_SECONDS = 10
export const AUTO_SICNORP_SECONDS = 30

export const VIDEO_QUALITIES = [
  { value: '360', label: '360p' },
  { value: '480', label: '480p' },
  { value: '720', label: '720p' },
  { value: '1080', label: '1080p' },
]

function settingsShape(source) {
  const amount = Number(source?.noiseAmount)
  const quality = String(source?.videoQuality ?? '')
  return {
    forceTurn: source?.forceTurn === true,
    notifications: source?.notifications === true,
    sicnorpAuto: source?.sicnorpAuto === true,
    sounds: source?.sounds !== false,
    micId: typeof source?.micId === 'string' ? source.micId : '',
    speakerId: typeof source?.speakerId === 'string' ? source.speakerId : '',
    cameraId: typeof source?.cameraId === 'string' ? source.cameraId : '',
    noiseCancel: source?.noiseCancel !== false,
    noiseAmount: Number.isFinite(amount) ? Math.min(100, Math.max(0, Math.round(amount))) : 50,
    videoQuality: VIDEO_QUALITIES.some((option) => option.value === quality) ? quality : '720',
  }
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    return settingsShape(raw ? JSON.parse(raw) : {})
  } catch {
    return settingsShape({})
  }
}

export function saveSettings(settings) {
  const next = settingsShape(settings || {})
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next))
  } catch {
  }
  return next
}

export function loadSicnorp() {
  try {
    const value = localStorage.getItem(SICNORP_KEY)
    return typeof value === 'string' && value.startsWith('data:') ? value : ''
  } catch {
    return ''
  }
}

export function saveSicnorp(dataUrl) {
  try {
    localStorage.setItem(SICNORP_KEY, String(dataUrl))
    return true
  } catch {
    return false
  }
}

export function clearSicnorp() {
  try {
    localStorage.removeItem(SICNORP_KEY)
  } catch {
  }
}

export function normalizeServer(input) {
  let value = String(input || '').trim()
  if (!value) return ''
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`
  return value.replace(/\/+$/, '')
}

export function serverOverride() {
  try {
    const params = new URLSearchParams(window.location.search)
    return normalizeServer(params.get('server') || params.get('sever')) || ''
  } catch {
    return ''
  }
}

export function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const session = JSON.parse(raw)
    if (!session || typeof session.token !== 'string' || !session.token) return null
    if (session.expiry) {
      const expiry = new Date(session.expiry).getTime()
      if (Number.isFinite(expiry) && expiry < Date.now()) {
        localStorage.removeItem(SESSION_KEY)
        return null
      }
    }
    return {
      server: normalizeServer(session.server) || DEFAULT_SERVER,
      token: session.token,
      expiry: session.expiry || null,
    }
  } catch {
    return null
  }
}

export function saveSession(session) {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
  } catch {
  }
}

export function clearSession() {
  try {
    localStorage.removeItem(SESSION_KEY)
  } catch {
  }
}

export function loadCallLog() {
  try {
    const raw = localStorage.getItem(CALLLOG_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((entry) => entry && entry.peer) : []
  } catch {
    return []
  }
}

export function saveCallLog(entries) {
  try {
    localStorage.setItem(CALLLOG_KEY, JSON.stringify(entries.slice(0, 50)))
  } catch {
  }
}

export function loadProfileCache(server) {
  try {
    const raw = localStorage.getItem(`cyrus.profiles.${server}`)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function saveProfileCache(server, profiles) {
  try {
    localStorage.setItem(`cyrus.profiles.${server}`, JSON.stringify(profiles))
  } catch {
  }
}

function fingerprint(value) {
  let hash = 5381
  const text = String(value || '')
  for (let index = 0; index < text.length; index++) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0
  }
  return hash.toString(36)
}

function stringList(value) {
  return Array.isArray(value) ? value.filter((name) => typeof name === 'string' && name) : []
}

export function loadWorkspaceCache(server, token) {
  try {
    const raw = localStorage.getItem(`cyrus.workspace.${server}`)
    if (!raw) return null
    const cached = JSON.parse(raw)
    if (!cached || cached.tk !== fingerprint(token)) return null
    if (!cached.me || typeof cached.me.username !== 'string') return null
    return {
      me: cached.me,
      contacts: stringList(cached.contacts),
      authorized: stringList(cached.authorized),
      blocked: stringList(cached.blocked),
      at: Number(cached.at) || 0,
    }
  } catch {
    return null
  }
}

export function saveWorkspaceCache(server, token, data) {
  if (!data || !data.me) return
  try {
    localStorage.setItem(
      `cyrus.workspace.${server}`,
      JSON.stringify({
        tk: fingerprint(token),
        at: Date.now(),
        me: data.me,
        contacts: stringList(data.contacts),
        authorized: stringList(data.authorized),
        blocked: stringList(data.blocked),
      }),
    )
  } catch {
  }
}

export function clearWorkspaceCache(server) {
  try {
    localStorage.removeItem(`cyrus.workspace.${server}`)
  } catch {
  }
}

export function loadEventId(server) {
  try {
    return localStorage.getItem(`cyrus.events.${server}`) || null
  } catch {
    return null
  }
}

export function saveEventId(server, id) {
  if (id === null || id === undefined || id === '') return
  try {
    localStorage.setItem(`cyrus.events.${server}`, String(id))
  } catch {
  }
}

export function loadConnection() {
  try {
    const raw = sessionStorage.getItem('cyrus.connection')
    const parsed = raw ? JSON.parse(raw) : null
    if (!parsed || typeof parsed.id !== 'string' || !parsed.id) return null
    return parsed
  } catch {
    return null
  }
}

export function saveConnection(connection) {
  try {
    if (!connection) {
      sessionStorage.removeItem('cyrus.connection')
      return
    }
    sessionStorage.setItem('cyrus.connection', JSON.stringify(connection))
  } catch {
  }
}
