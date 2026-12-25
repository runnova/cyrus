export const DEFAULT_SERVER = 'http://localhost:8080'

const SESSION_KEY = 'cyrus.session'
const CALLLOG_KEY = 'cyrus.calllog'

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
