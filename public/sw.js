const ACTIONS = [
  { action: 'accept', title: 'Accept' },
  { action: 'reject', title: 'Decline' },
]
const AUTH_DB = 'cyrus-push'
const AUTH_STORE = 'auth'

function notificationFor(data) {
  const from = data.from || 'Someone'
  if (data.type === 'missed') {
    if (data.kind === 'transfer') {
      return {
        title: `Missed file transfer from ${from}`,
        body: `${from} tried to send you files on Cyrus.`,
        requireInteraction: false,
      }
    }
    return {
      title: `Missed call from ${from}`,
      body: 'Tap to open Cyrus.',
      requireInteraction: false,
    }
  }
  if (data.kind === 'transfer') {
    return {
      title: `${from} wants to send you files`,
      body: 'Accept or decline the transfer.',
      requireInteraction: true,
      actions: ACTIONS,
    }
  }
  return {
    title: `Incoming ${data.video ? 'video ' : ''}call from ${from}`,
    body: 'Accept or decline the call.',
    requireInteraction: true,
    actions: ACTIONS,
  }
}

function notificationTag(data) {
  return data.connection_id ? `cyrus-${data.connection_id}` : 'cyrus-call'
}

async function showPush(data) {
  const content = notificationFor(data)
  const scope = self.registration.scope
  const options = {
    body: content.body,
    tag: notificationTag(data),
    renotify: true,
    requireInteraction: content.requireInteraction,
    icon: new URL('cyrus.png', scope).href,
    badge: new URL('cyrus.png', scope).href,
    data: {
      connection_id: data.connection_id || null,
      from: data.from || '',
      type: data.type || 'invited',
    },
  }
  if (content.actions) options.actions = content.actions
  if (content.requireInteraction) options.vibrate = [200, 100, 200, 100, 200]
  await self.registration.showNotification(content.title, options)
}

async function pushIsHandled(data) {
  try {
    const windows = await scopeClients()
    if (windows.some((client) => client.visibilityState === 'visible')) return true
  } catch {
  }
  try {
    const existing = await self.registration.getNotifications({ tag: notificationTag(data) })
    if (existing && existing.length) return true
  } catch {
  }
  return false
}

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = {}
  }
  event.waitUntil(
    (async () => {
      if (await pushIsHandled(data)) return
      await showPush(data)
    })(),
  )
})

async function scopeClients() {
  const scope = new URL(self.registration.scope)
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  return windows.filter((client) => {
    try {
      const target = new URL(client.url)
      return target.origin === scope.origin && target.pathname.startsWith(scope.pathname)
    } catch {
      return false
    }
  })
}

function actionMessage(action) {
  if (action === 'accept') return 'cyrus-push-accept'
  if (action === 'reject') return 'cyrus-push-reject'
  return 'cyrus-push-click'
}

async function tellWindows(message) {
  for (const client of await scopeClients()) {
    if (typeof client.postMessage === 'function') client.postMessage(message)
  }
}

async function openClient(data, action) {
  const message = {
    type: actionMessage(action),
    connection_id: data.connection_id || null,
    from: data.from || '',
  }
  for (const client of await scopeClients()) {
    try {
      await client.focus()
    } catch {
    }
    if (typeof client.postMessage === 'function') client.postMessage(message)
    return
  }
  const target = new URL('./', self.registration.scope)
  if (action === 'accept' || action === 'reject') target.searchParams.set(action, data.connection_id || '')
  await self.clients.openWindow(target.href)
}

function readAuth() {
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(AUTH_DB, 1)
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(AUTH_STORE)) request.result.createObjectStore(AUTH_STORE)
      }
      request.onerror = () => resolve(null)
      request.onsuccess = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(AUTH_STORE)) {
          db.close()
          resolve(null)
          return
        }
        try {
          const get = db.transaction(AUTH_STORE, 'readonly').objectStore(AUTH_STORE).get('session')
          get.onsuccess = () => {
            db.close()
            resolve(get.result || null)
          }
          get.onerror = () => {
            db.close()
            resolve(null)
          }
        } catch {
          db.close()
          resolve(null)
        }
      }
    } catch {
      resolve(null)
    }
  })
}

async function rejectInvite(data) {
  const id = data.connection_id
  if (!id) return false
  const auth = await readAuth()
  if (!auth?.server || !auth?.token) return false
  try {
    const server = String(auth.server).replace(/\/+$/, '')
    const res = await fetch(`${server}/connections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${auth.token}` },
    })
    return res.ok || res.status === 404
  } catch {
    return false
  }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data || {}
  const action = event.action || 'default'
  event.waitUntil(
    (async () => {
      if (action === 'reject') {
        const rejected = await rejectInvite(data)
        await tellWindows({
          type: 'cyrus-push-reject',
          connection_id: data.connection_id || null,
          from: data.from || '',
        })
        if (!rejected) await openClient(data, 'reject')
        return
      }
      await openClient(data, action === 'accept' ? 'accept' : 'default')
    })(),
  )
})

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const client of windows) {
        if (typeof client.postMessage === 'function') client.postMessage({ type: 'cyrus-push-resubscribe' })
      }
    })(),
  )
})
