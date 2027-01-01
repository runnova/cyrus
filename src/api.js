import { getGateToken } from './turnstile.js'

export class ApiError extends Error {
  constructor(status, message, code = '') {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

function trimServer(server) {
  return String(server || '').trim().replace(/\/+$/, '')
}

function encodeKeyPath(path) {
  return path.split('/').map(encodeURIComponent).join('/')
}

export function ngrokHeaders(server) {
  try {
    const host = new URL(server).hostname
    if (/\.ngrok(?:-free)?\.(?:dev|app|io)$/i.test(host)) return { 'ngrok-skip-browser-warning': '1' }
  } catch {
  }
  return {}
}

export function createApi(server, token) {
  const base = trimServer(server)
  const hostHeaders = ngrokHeaders(base)

  async function request(method, path, body, options = {}) {
    const headers = { ...hostHeaders }
    if (token) headers.Authorization = `Bearer ${token}`
    if (options.gate) {
      const gateToken = await getGateToken(base, options.signal)
      if (gateToken) headers['X-Turnstile-Token'] = gateToken
    }

    let payload
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      payload = JSON.stringify(body)
    }

    let res
    try {
      res = await fetch(base + path, { method, headers, body: payload, signal: options.signal })
    } catch (err) {
      if (err?.name === 'AbortError') throw err
      throw new ApiError(0, 'could not reach the Cyrus server')
    }

    if (res.status === 204) return null

    const text = await res.text()
    let data = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = null
      }
    }

    if (!res.ok) {
      const message = (data && data.error) || `request failed (${res.status})`
      throw new ApiError(res.status, message, data?.code || '')
    }

    return data
  }

  return {
    server: base,
    request,

    register: (email, username, password, invite) =>
      request('POST', '/register', { email, username, password, invite }, { gate: true }),
    login: (username, password) => request('POST', '/login', { username, password }, { gate: true }),
    logout: () => request('POST', '/logout'),

    me: () => request('GET', '/me'),

    listKeys: () => request('GET', '/keys'),
    getKey: (path) => request('GET', `/keys/${encodeKeyPath(path)}`),
    putKey: (path, value) => request('PUT', `/keys/${encodeKeyPath(path)}`, { value }),
    deleteKey: (path) => request('DELETE', `/keys/${encodeKeyPath(path)}`),

    getUser: (username) => request('GET', `/users/${encodeURIComponent(username)}`),
    getUserKey: (username, path) =>
      request('GET', `/users/${encodeURIComponent(username)}/${encodeKeyPath(path)}`),
    setPresence: (status, text) => request('POST', '/presence', { status, text }),

    authorized: () => request('GET', '/authorized'),
    blocked: () => request('GET', '/blocked'),
    authorize: (username) => request('POST', `/authorize/${encodeURIComponent(username)}`),
    unauthorize: (username) => request('DELETE', `/authorize/${encodeURIComponent(username)}`),
    block: (username) => request('POST', `/block/${encodeURIComponent(username)}`),
    unblock: (username) => request('DELETE', `/block/${encodeURIComponent(username)}`),

    connect: (username, options) =>
      request('POST', `/connect/${encodeURIComponent(username)}`, options || undefined),
    accept: (id) => request('POST', `/accept/${encodeURIComponent(id)}`),
    reject: (id) => request('POST', `/reject/${encodeURIComponent(id)}`),
    disconnect: (id) => request('DELETE', `/connections/${encodeURIComponent(id)}`),
    connections: () => request('GET', '/connections'),
    signal: (connectionId, payload) => request('POST', '/signal', { connection_id: connectionId, payload }),

    createConference: (username, options) =>
      request('POST', '/conferences', { username, video: Boolean(options?.video) }),
    listConferences: () => request('GET', '/conferences'),
    conferenceCandidates: () => request('GET', '/conferences/candidates'),
    acceptConference: (id) => request('POST', `/conferences/${encodeURIComponent(id)}/accept`),
    inviteToConference: (id, username) =>
      request('POST', `/conferences/${encodeURIComponent(id)}/invite`, { username }),
    conferenceSignal: (id, to, payload) =>
      request('POST', `/conferences/${encodeURIComponent(id)}/signal`, { to, payload }),
    leaveConference: (id) => request('DELETE', `/conferences/${encodeURIComponent(id)}`),

    pushKey: () => request('GET', '/push/key'),
    pushSubscribe: (subscription) => request('POST', '/push/subscribe', subscription),
    pushUnsubscribe: (endpoint) => request('POST', '/push/unsubscribe', { endpoint }),

    listApps: () => request('GET', '/apps'),
    createApp: (name, perms) => request('POST', '/apps', { name, perms }),
    updateApp: (id, patch) => request('PATCH', `/apps/${encodeURIComponent(id)}`, patch),
    deleteApp: (id) => request('DELETE', `/apps/${encodeURIComponent(id)}`),

    listDevApps: () => request('GET', '/dev/apps'),
    createDevApp: (app) => request('POST', '/dev/apps', app),
    updateDevApp: (id, patch) => request('PATCH', `/dev/apps/${encodeURIComponent(id)}`, patch),
    deleteDevApp: (id) => request('DELETE', `/dev/apps/${encodeURIComponent(id)}`),
    listDevAppUsers: (id) => request('GET', `/dev/apps/${encodeURIComponent(id)}/users`),
    banDevAppUser: (id, username) =>
      request('POST', `/dev/apps/${encodeURIComponent(id)}/bans`, { username }),
    unbanDevAppUser: (id, username) =>
      request('DELETE', `/dev/apps/${encodeURIComponent(id)}/bans/${encodeURIComponent(username)}`),

    oauthRequest: (payload) => request('POST', '/oauth/request', payload, { gate: true }),
    oauthAuthorize: (payload) => request('POST', '/oauth/authorize', payload),
    oauthToken: (payload) => request('POST', '/oauth/token', payload),
    listOAuthGrants: () => request('GET', '/oauth/apps'),
    revokeOAuthGrant: (appId) => request('DELETE', `/oauth/apps/${encodeURIComponent(appId)}`),
  }
}
