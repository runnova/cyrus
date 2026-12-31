export function pushSupported() {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  )
}

export function pushPermission() {
  if (!pushSupported()) return 'unsupported'
  return Notification.permission
}

function baseUrl() {
  return import.meta.env.BASE_URL || '/'
}

function swUrl() {
  return `${baseUrl()}sw.js`
}

function iconUrl() {
  return `${baseUrl()}cyrus.png`
}

function urlBase64ToUint8Array(value) {
  const padding = '='.repeat((4 - (value.length % 4)) % 4)
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  const bytes = new Uint8Array(raw.length)
  for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index)
  return bytes
}

export async function registerPushWorker() {
  const registration = await navigator.serviceWorker.register(swUrl(), { scope: baseUrl() })
  await navigator.serviceWorker.ready
  return registration
}

async function getWorker() {
  return (await navigator.serviceWorker.getRegistration(baseUrl())) || registerPushWorker()
}

function payloadOf(subscription) {
  const json = subscription.toJSON()
  return {
    endpoint: subscription.endpoint,
    keys: {
      p256dh: json.keys?.p256dh || '',
      auth: json.keys?.auth || '',
    },
  }
}

async function subscribe(api, registration) {
  let current = await registration.pushManager.getSubscription()
  if (!current) {
    const key = await api.pushKey()
    const applicationServerKey = urlBase64ToUint8Array(key?.public_key || '')
    if (!applicationServerKey.length) throw new Error('This server does not support call notifications.')
    try {
      current = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
    } catch (err) {
      if (err?.name === 'NotAllowedError' || /denied|permission/i.test(String(err?.message || ''))) {
        throw new Error('Notifications are blocked for this site. Allow them in your browser settings first.')
      }
      throw new Error('This browser could not set up call notifications.')
    }
  }
  return current
}

export async function enablePush(api) {
  if (!pushSupported()) throw new Error('This browser cannot show notifications.')
  if (Notification.permission === 'denied') {
    throw new Error('Notifications are blocked for this site. Allow them in your browser settings first.')
  }
  if (Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') {
    throw new Error('Notification permission was not granted.')
  }
  const registration = await registerPushWorker()
  const subscription = await subscribe(api, registration)
  await api.pushSubscribe(payloadOf(subscription))
  return subscription
}

export async function disablePush(api) {
  if (!pushSupported()) return
  try {
    const registration = await navigator.serviceWorker.getRegistration(baseUrl())
    const subscription = registration ? await registration.pushManager.getSubscription() : null
    if (!subscription) return
    const endpoint = subscription.endpoint
    await subscription.unsubscribe().catch(() => {})
    await api.pushUnsubscribe(endpoint).catch(() => {})
  } catch {
  }
}

export async function syncPush(api) {
  if (!pushSupported() || Notification.permission !== 'granted') return false
  try {
    const registration = await getWorker()
    const subscription = await subscribe(api, registration)
    await api.pushSubscribe(payloadOf(subscription))
    return true
  } catch {
    return false
  }
}

function localContent(data) {
  const from = data.from || 'Someone'
  if (data.kind === 'transfer') {
    return { title: `${from} wants to send you files`, body: 'Accept or decline the transfer.' }
  }
  return {
    title: `Incoming ${data.video ? 'video ' : ''}call from ${from}`,
    body: 'Accept or decline the call.',
  }
}

const NOTIFICATION_ACTIONS = [
  { action: 'accept', title: 'Accept' },
  { action: 'reject', title: 'Decline' },
]

async function notificationShown(registration, tag) {
  try {
    if (!registration.getNotifications) return false
    const list = await registration.getNotifications({ tag })
    return Boolean(list && list.length)
  } catch {
    return false
  }
}

export async function notifyLocal(data) {
  if (!data || !pushSupported() || Notification.permission !== 'granted') return
  try {
    const registration = await navigator.serviceWorker.getRegistration(baseUrl())
    if (!registration) return
    const content = localContent(data)
    const tag = data.connection_id ? `cyrus-${data.connection_id}` : 'cyrus-call'
    if (await notificationShown(registration, tag)) return
    await registration.showNotification(content.title, {
      body: content.body,
      tag,
      renotify: true,
      requireInteraction: true,
      actions: NOTIFICATION_ACTIONS,
      icon: iconUrl(),
      badge: iconUrl(),
      data: {
        connection_id: data.connection_id || null,
        from: data.from || '',
        type: data.type || 'invited',
      },
    })
  } catch {
  }
}

export async function closeNotification(tag) {
  if (!pushSupported() || typeof tag !== 'string' || !tag) return
  try {
    const registration = await navigator.serviceWorker.getRegistration(baseUrl())
    if (!registration || !registration.getNotifications) return
    const list = await registration.getNotifications({ tag })
    for (const item of list) item.close()
  } catch {
  }
}

const AUTH_DB = 'cyrus-push'
const AUTH_STORE = 'auth'

function openPushAuthDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(AUTH_DB, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(AUTH_STORE)) request.result.createObjectStore(AUTH_STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function savePushAuth(server, token) {
  if (typeof indexedDB === 'undefined' || !server || !token) return
  try {
    const db = await openPushAuthDb()
    await new Promise((resolve, reject) => {
      const tx = db.transaction(AUTH_STORE, 'readwrite')
      tx.objectStore(AUTH_STORE).put({ server, token }, 'session')
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
    db.close()
  } catch {
  }
}

export async function clearPushAuth() {
  if (typeof indexedDB === 'undefined') return
  try {
    const db = await openPushAuthDb()
    await new Promise((resolve) => {
      const tx = db.transaction(AUTH_STORE, 'readwrite')
      tx.objectStore(AUTH_STORE).delete('session')
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    })
    db.close()
  } catch {
  }
}
