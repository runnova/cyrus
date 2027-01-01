import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import { createApi } from '../api.js'
import { connectEvents } from '../sse.js'
import { CallManager } from '../call.js'
import { TransferManager, readTransferIntent } from '../transfer/manager.js'
import { decodeContacts, writeContacts, chunkContacts } from '../contacts.js'
import {
  loadCallLog,
  saveCallLog,
  loadProfileCache,
  saveProfileCache,
  loadWorkspaceCache,
  saveWorkspaceCache,
  clearWorkspaceCache,
  loadEventId,
  saveEventId,
  loadConnection,
  saveConnection,
  loadSettings,
} from '../storage.js'
import { syncPush, disablePush, notifyLocal, closeNotification, savePushAuth } from '../push.js'
import { play } from '../sounds.js'
import { sameName, validAccent, validUsername } from '../format.js'

import Sidebar from './Sidebar.jsx'
import CallOverlay from './CallOverlay.jsx'
import TransferDialog from './TransferDialog.jsx'
import Toasts from './Toasts.jsx'
import ContactsPage from '../pages/ContactsPage.jsx'
import CallsPage from '../pages/CallsPage.jsx'
import TransfersPage from '../pages/TransfersPage.jsx'
import BlockedPage from '../pages/BlockedPage.jsx'
import ProfilePage from '../pages/ProfilePage.jsx'
import SettingsPage from '../pages/SettingsPage.jsx'
import AppsPage from '../pages/AppsPage.jsx'
import DeveloperPage from '../pages/DeveloperPage.jsx'

const EMPTY_TRANSFER = {
  session: null,
  out: null,
  in: null,
  incoming: null,
  pending: [],
  queued: 0,
  error: null,
}

export default function Workspace({ session, onLogout, onExpire }) {
  const apiRef = useRef(null)
  if (!apiRef.current) apiRef.current = createApi(session.server, session.token)

  const cacheRef = useRef(null)
  if (cacheRef.current === null) cacheRef.current = { data: loadWorkspaceCache(session.server, session.token) }
  const cached = cacheRef.current.data

  const onExpireRef = useRef(onExpire)
  onExpireRef.current = onExpire
  const onLogoutRef = useRef(onLogout)
  onLogoutRef.current = onLogout

  const failSession = useCallback((message) => onExpireRef.current(message), [])

  const toastSeq = useRef(0)
  const toast = useCallback((text, kind = 'info') => {
    const id = ++toastSeq.current
    setToasts((list) => [...list, { id, text, kind }])
    setTimeout(() => {
      setToasts((list) => list.filter((entry) => entry.id !== id))
    }, 5000)
  }, [])

  const report = useCallback(
    (err, fallback) => {
      if (err?.status === 401) {
        failSession('Your session expired. Log in again.')
        return
      }
      if (err?.status === 403 && /banned/i.test(err.message || '')) {
        failSession('This account is banned.')
        return
      }
      const messages = {
        0: 'Could not reach the Cyrus server.',
        403: 'Not allowed.',
        404: 'No such user.',
        409: err?.message || 'That has already been done.',
        413: 'That is too much data for the account key space.',
        429: 'Rate limited. Try again a little later.',
      }
      toast(messages[err?.status] || err?.message || fallback || 'Something went wrong.', 'error')
    },
    [failSession, toast],
  )

  const [me, setMe] = useState(() => cached?.me || null)
  const meRef = useRef(me)
  meRef.current = me
  const [loading, setLoading] = useState(() => !cached?.me)
  const [loadError, setLoadError] = useState(null)
  const [reloadKey, setReloadKey] = useState(0)

  const [page, setPage] = useState('contacts')
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [contacts, setContacts] = useState(() => cached?.contacts || [])
  const contactsRef = useRef(contacts)
  const contactChunksRef = useRef(null)
  if (contactChunksRef.current === null) contactChunksRef.current = chunkContacts(contacts)

  const [profiles, setProfiles] = useState(() => loadProfileCache(session.server))
  const profilesRef = useRef(profiles)

  const [authorized, setAuthorized] = useState(() => cached?.authorized || [])
  const [blocked, setBlocked] = useState(() => cached?.blocked || [])
  const [sseStatus, setSseStatus] = useState('connecting')
  const [refreshing, setRefreshing] = useState(false)
  const [call, setCall] = useState(null)
  const [callLog, setCallLog] = useState(loadCallLog)
  const [toasts, setToasts] = useState([])
  const [transfer, setTransfer] = useState(EMPTY_TRANSFER)

  const PAGE_ORDER = ['contacts', 'calls', 'transfers', 'blocked', 'apps', 'developer', 'profile']

  const activeConnection = call?.id
    ? { id: call.id, peer: call.peer, kind: 'call', direction: call.direction }
    : transfer.session
      ? { id: transfer.session.id, peer: transfer.session.peer, kind: 'transfer', direction: transfer.session.role }
      : transfer.incoming
        ? { id: transfer.incoming.id, peer: transfer.incoming.peer, kind: 'transfer', direction: 'incoming' }
        : null

  const touchStartRef = useRef(null)

  function handleTouchStart(event) {
    const touch = event.touches[0]
    if (!touch) return
    if (event.target.closest('input, textarea, select')) return
    touchStartRef.current = { x: touch.clientX, y: touch.clientY }
  }

  function handleTouchEnd(event) {
    const start = touchStartRef.current
    touchStartRef.current = null
    if (!start) return
    const touch = event.changedTouches[0]
    if (!touch) return
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return
    const index = PAGE_ORDER.indexOf(page)
    if (index < 0) return
    const next = PAGE_ORDER[dx < 0 ? index + 1 : index - 1]
    if (next) setPage(next)
  }

  function handleTouchCancel() {
    touchStartRef.current = null
  }

  const updateProfile = useCallback(
    (profile) => {
      if (!profile || !profile.username) return
      const key = profile.username.toLowerCase()
      const next = { ...profilesRef.current, [key]: profile }
      profilesRef.current = next
      saveProfileCache(session.server, next)
      setProfiles(next)
    },
    [session.server],
  )

  const refreshPeer = useCallback(
    async (username) => {
      if (!username) return null
      try {
        const profile = await apiRef.current.getUser(username)
        updateProfile(profile)
        return profile
      } catch (err) {
        if (err?.status === 401) failSession('Your session expired. Log in again.')
        return null
      }
    },
    [failSession, updateProfile],
  )

  const refreshAllContacts = useCallback(
    async (names) => {
      const list = names || contactsRef.current
      if (!list.length) return
      setRefreshing(true)
      let limited = false
      for (const name of list) {
        try {
          const profile = await apiRef.current.getUser(name)
          updateProfile(profile)
        } catch (err) {
          if (err?.status === 429) {
            limited = true
            break
          }
          if (err?.status === 401) {
            failSession('Your session expired. Log in again.')
            break
          }
        }
      }
      setRefreshing(false)
      if (limited) toast('Presence refresh was rate limited. Try again in a minute.', 'error')
    },
    [failSession, toast, updateProfile],
  )

  const refreshMe = useCallback(async () => {
    try {
      const fresh = await apiRef.current.me()
      setMe(fresh)
      if (Array.isArray(fresh?.user_lists?.authorized)) setAuthorized(fresh.user_lists.authorized)
      if (Array.isArray(fresh?.user_lists?.blocked)) setBlocked(fresh.user_lists.blocked)
    } catch (err) {
      if (err?.status === 401) failSession('Your session expired. Log in again.')
    }
  }, [failSession])

  useEffect(() => {
    if (!me) return
    saveWorkspaceCache(session.server, session.token, { me, contacts, authorized, blocked })
  }, [session.server, session.token, me, contacts, authorized, blocked])

  const callRef = useRef(null)
  if (!callRef.current) {
    callRef.current = new CallManager({
      api: apiRef.current,
      getSelf: () => meRef.current?.username || '',
      onChange: (snapshot) => setCall(snapshot),
      onEnd: (record) => {
        closeNotification(`cyrus-${record.id}`)
        setCallLog((list) => {
          const next = [record, ...list].slice(0, 50)
          saveCallLog(next)
          return next
        })
        refreshPeer(record.peer)
      },
      onError: (text) => toast(text, 'error'),
    })
  }

  useEffect(() => {
    return () => {
      callRef.current?.dispose()
    }
  }, [])

  const transferRef = useRef(null)
  if (!transferRef.current) {
    transferRef.current = new TransferManager({
      api: apiRef.current,
      onChange: (snapshot) => setTransfer(snapshot),
      onError: (text) => toast(text, 'error'),
    })
  }

  useEffect(() => {
    return () => {
      transferRef.current?.dispose()
    }
  }, [])

  const transferFileRef = useRef(null)
  const transferTargetRef = useRef(null)

  const sendFileTo = useCallback((username) => {
    transferTargetRef.current = username
    const input = transferFileRef.current
    if (!input) return
    input.value = ''
    input.click()
  }, [])

  const transferFilePicked = useCallback((event) => {
    // clear the value first so picking the same file again fires change,
    // but copy the FileList before that: clearing the input empties it
    const files = Array.from(event.currentTarget.files || [])
    const peer = transferTargetRef.current
    event.currentTarget.value = ''
    if (!files.length || !peer) return
    transferRef.current?.sendFiles(peer, files)
  }, [])

  useEffect(() => {
    let alive = true
    if (!cached) setLoading(true)
    setLoadError(null)

    async function load() {
      try {
        const [meRes, authorizedRes, blockedRes, keysRes] = await Promise.all([
          apiRef.current.me(),
          apiRef.current.authorized(),
          apiRef.current.blocked(),
          apiRef.current.listKeys(),
        ])
        if (!alive) return

        setMe(meRes)
        setAuthorized(authorizedRes.users || [])
        setBlocked(blockedRes.users || [])

        const parsed = decodeContacts(keysRes.keys)
        contactsRef.current = parsed.names
        contactChunksRef.current = parsed.chunks
        setContacts(parsed.names)

        setLoading(false)
        setRefreshing(false)
        refreshAllContacts(parsed.names)
      } catch (err) {
        if (!alive) return
        if (err?.status === 401) {
          failSession('Your session expired. Log in again.')
          return
        }
        if (err?.status === 403) {
          failSession('This account is banned.')
          return
        }
        setLoading(false)
        if (cached) {
          report(err, 'Showing saved data until the server answers.')
          return
        }
        setLoadError(
          err?.status === 0
            ? `Could not reach ${session.server}. Is the Cyrus server running?`
            : err?.message || 'Could not load your account.',
        )
        setLoading(false)
      }
    }

    load()
    return () => {
      alive = false
    }
  }, [reloadKey, refreshAllContacts, failSession, session.server, cached, report])

  const handleEvent = useCallback(
    (evt) => {
      if (!evt || typeof evt.type !== 'string') return
      if (evt.id) saveEventId(session.server, evt.id)

      const manager = callRef.current
      const transfers = transferRef.current
      const activePeer = manager?.call?.peer
      const id = evt.data?.connection_id

      if (id && transfers?.ownsConnection(id)) {
        const peer = transfers.snapshot.session?.peer || transfers.snapshot.incoming?.peer
        if (peer && (evt.type === 'accepted' || evt.type === 'disconnected')) refreshPeer(peer)
        transfers.handleEvent(evt)
        return
      }

      if (evt.type === 'invited' && evt.data?.from) {
        const from = evt.data.from
        const inviteId = evt.data.connection_id
        const away = document.hidden || !document.hasFocus()
        readTransferIntent(apiRef.current, from).then((intent) => {
          if (intent && inviteId) {
            if (transfers?.receiveInvite({ id: inviteId, peer: from })) {
              play('incoming-transfer')
              toast(`${from} wants to send you files`, 'info')
              if (away && loadSettings().notifications && inviteId) {
                notifyLocal({ type: 'invited', kind: 'transfer', from, connection_id: inviteId })
              }
            }
            return
          }
          const joiners = Array.isArray(evt.data?.members) ? evt.data.members.filter(Boolean) : []
          const otherCount = joiners.filter((name) => String(name).toLowerCase() !== String(from).toLowerCase()).length
          toast(
            otherCount > 0
              ? `${from} and ${otherCount} other${otherCount === 1 ? '' : 's'} are calling you`
              : `${from} is calling you`,
            'call',
          )
          if (away && loadSettings().notifications && inviteId) {
            notifyLocal({
              type: 'invited',
              kind: 'call',
              from,
              connection_id: inviteId,
              video: Boolean(evt.data?.video),
            })
          }
          refreshPeer(from)
          callRef.current?.handleEvent(evt)
        })
        return
      }

      if (evt.type === 'accepted' || evt.type === 'disconnected') {
        if (activePeer) refreshPeer(activePeer)
        if (evt.type === 'accepted' && evt.data?.username) refreshPeer(evt.data.username)
      }
      if (evt.type === 'member_invited' && evt.data?.username) refreshPeer(evt.data.username)

      manager?.handleEvent(evt)
    },
    [refreshPeer, toast, session.server],
  )

  const replayPending = useCallback(async () => {
    try {
      const res = await apiRef.current.connections()
      const list = Array.isArray(res?.connections) ? res.connections : []
      const now = Date.now()
      for (const row of list) {
        if (!row || row.status !== 'pending' || row.direction !== 'incoming') continue
        const age = now - new Date(row.created_at).getTime()
        if (!Number.isFinite(age) || age < 0 || age > 120000) continue
        if (callRef.current?.call?.id === row.id) continue
        if (transferRef.current?.ownsConnection(row.id)) continue
        handleEvent({
          type: 'invited',
          data: {
            connection_id: row.id,
            from: row.peer,
            kind: row.kind,
            video: Boolean(row.video),
          },
        })
      }
    } catch (err) {
      if (err?.status === 401) failSession('Your session is no longer valid. Log in again.')
    }
    try {
      const res = await apiRef.current.listConferences()
      const invites = Array.isArray(res?.invites) ? res.invites : []
      for (const row of invites) {
        if (!row || !row.id) continue
        if (callRef.current?.call?.id === row.id) continue
        if (transferRef.current?.ownsConnection(row.id)) continue
        handleEvent({
          type: 'invited',
          data: {
            connection_id: row.id,
            from: row.from,
            kind: 'call',
            video: Boolean(row.video),
            members: Array.isArray(row.members) ? row.members : [],
          },
        })
      }
    } catch (err) {
      if (err?.status === 401) failSession('Your session is no longer valid. Log in again.')
    }
  }, [handleEvent, failSession])

  const replayPendingRef = useRef(null)
  replayPendingRef.current = replayPending

  const pendingPushActionRef = useRef(undefined)
  if (pendingPushActionRef.current === undefined) {
    pendingPushActionRef.current = null
    try {
      const params = new URLSearchParams(window.location.search)
      const accept = params.get('accept')
      const reject = params.get('reject')
      if (accept || reject) {
        pendingPushActionRef.current = { action: accept ? 'accept' : 'reject', id: accept || reject }
        params.delete('accept')
        params.delete('reject')
        const rest = params.toString()
        window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`)
      }
    } catch {
    }
  }

  const runPushAction = useCallback(
    async (action, connectionId) => {
      if (!action || !connectionId) return
      if (action === 'reject') {
        apiRef.current.disconnect(connectionId).catch(() => {})
        apiRef.current.leaveConference(connectionId).catch(() => {})
        handleEvent({ type: 'disconnected', data: { connection_id: connectionId } })
        for (let attempt = 0; attempt < 15; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 100))
          const call = callRef.current?.call
          if (call && call.id === connectionId) {
            handleEvent({ type: 'disconnected', data: { connection_id: connectionId } })
            return
          }
        }
        return
      }
      if (action !== 'accept') return
      if (callRef.current?.call?.id !== connectionId) await replayPendingRef.current?.()
      for (let attempt = 0; attempt < 30; attempt++) {
        const call = callRef.current?.call
        if (call && call.id === connectionId) {
          if (call.direction === 'incoming' && call.state === 'ringing') callRef.current.acceptIncoming()
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    },
    [handleEvent],
  )

  const runPushActionRef = useRef(null)
  runPushActionRef.current = runPushAction

  useEffect(() => {
    savePushAuth(session.server, session.token)
  }, [session.server, session.token])

  useEffect(() => {
    if (!loadSettings().notifications) return
    syncPush(apiRef.current).catch(() => {})
  }, [session.server, session.token])

  useEffect(() => {
    if (sseStatus !== 'open') return
    const pending = pendingPushActionRef.current
    pendingPushActionRef.current = null
    replayPending().then(() => {
      if (pending) runPushActionRef.current?.(pending.action, pending.id)
    })
  }, [sseStatus, replayPending])

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return undefined
    const onMessage = (event) => {
      const data = event.data || {}
      if (data.type === 'cyrus-push-click') replayPendingRef.current?.()
      if (data.type === 'cyrus-push-accept') runPushActionRef.current?.('accept', data.connection_id)
      if (data.type === 'cyrus-push-reject') runPushActionRef.current?.('reject', data.connection_id)
      if (data.type === 'cyrus-push-resubscribe' && loadSettings().notifications) {
        syncPush(apiRef.current).catch(() => {})
      }
    }
    navigator.serviceWorker.addEventListener('message', onMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onMessage)
  }, [])

  useEffect(() => {
    const stale = loadConnection()
    if (!stale) return
    saveConnection(null)
    const pending = pendingPushActionRef.current
    if (pending && pending.action === 'accept' && pending.id === stale.id) return
    apiRef.current.disconnect(stale.id).catch(() => {})
  }, [])

  useEffect(() => {
    saveConnection(activeConnection)
  }, [activeConnection?.id])

  useEffect(() => {
    const connection = connectEvents({
      server: session.server,
      token: session.token,
      lastEventId: loadEventId(session.server),
      onEvent: handleEvent,
      onStatus: (status) => {
        setSseStatus(status)
        if (status === 'unauthorized') {
          failSession('Your session is no longer valid. Log in again.')
        } else if (status === 'open') {
          refreshMe()
        }
      },
    })
    return () => connection.stop()
  }, [session.server, session.token, handleEvent, refreshMe, failSession])

  useEffect(() => {
    if (loading || loadError) return undefined
    const id = setInterval(() => {
      if (document.hidden) return
      if (callRef.current?.call) return
      refreshAllContacts()
    }, 120000)
    return () => clearInterval(id)
  }, [loading, loadError, refreshAllContacts])

  const addContact = useCallback(
    async (input) => {
      const username = String(input || '').trim()
      if (!validUsername(username)) {
        toast('Usernames are 2-30 characters: letters, numbers, and _ . -', 'error')
        return false
      }
      if (contactsRef.current.some((name) => sameName(name, username))) {
        toast(`${username} is already a contact.`, 'info')
        return false
      }
      try {
        const profile = await apiRef.current.getUser(username)
        const canonical = profile?.username || username
        if (contactsRef.current.some((name) => sameName(name, canonical))) {
          toast(`${canonical} is already a contact.`, 'info')
          updateProfile(profile)
          return false
        }
        const nextNames = [...contactsRef.current, canonical]
        const nextChunks = await writeContacts(apiRef.current, contactChunksRef.current, nextNames)
        contactChunksRef.current = nextChunks
        contactsRef.current = nextNames
        setContacts(nextNames)
        updateProfile(profile)
        toast(`Added ${canonical}.`, 'good')
        return true
      } catch (err) {
        if (err?.status === 404) toast(`No user called ${username}.`, 'error')
        else if (err?.status === 409) toast(err.message || 'Already saved.', 'info')
        else report(err, 'Could not add that contact.')
        return false
      }
    },
    [report, toast, updateProfile],
  )

  const removeContact = useCallback(
    async (username) => {
      const nextNames = contactsRef.current.filter((name) => !sameName(name, username))
      try {
        const nextChunks = await writeContacts(apiRef.current, contactChunksRef.current, nextNames)
        contactChunksRef.current = nextChunks
        contactsRef.current = nextNames
        setContacts(nextNames)
        toast(`Removed ${username} from contacts.`, 'info')
      } catch (err) {
        report(err, 'Could not remove that contact.')
      }
    },
    [report, toast],
  )

  const addAuthorized = useCallback(
    async (input) => {
      const username = String(input || '').trim()
      if (!validUsername(username)) {
        toast('Usernames are 2-30 characters: letters, numbers, and _ . -', 'error')
        return false
      }
      try {
        await apiRef.current.authorize(username)
        const canonical = profilesRef.current[username.toLowerCase()]?.username || username
        setAuthorized((prev) =>
          prev.some((name) => sameName(name, canonical)) ? prev : [...prev, canonical],
        )
        toast(`Authorized ${canonical}. They can connect to you now.`, 'good')
        refreshPeer(canonical)
        return true
      } catch (err) {
        if (err?.status === 404) toast(`No user called ${username}.`, 'error')
        else if (err?.status === 409) toast(err.message || 'Could not authorize that user.', 'info')
        else report(err, 'Could not authorize that user.')
        return false
      }
    },
    [refreshPeer, report, toast],
  )

  const removeAuthorized = useCallback(
    async (username) => {
      try {
        await apiRef.current.unauthorize(username)
        setAuthorized((prev) => prev.filter((name) => !sameName(name, username)))
        toast(`Removed ${username} from authorized.`, 'info')
      } catch (err) {
        if (err?.status === 404) {
          setAuthorized((prev) => prev.filter((name) => !sameName(name, username)))
        }
        report(err, 'Could not remove that user from authorized.')
      }
    },
    [report, toast],
  )

  const blockUser = useCallback(
    async (input) => {
      const username = String(input || '').trim()
      if (!validUsername(username)) {
        toast('Usernames are 2-30 characters: letters, numbers, and _ . -', 'error')
        return false
      }
      try {
        await apiRef.current.block(username)
        const canonical = profilesRef.current[username.toLowerCase()]?.username || username
        setBlocked((prev) =>
          prev.some((name) => sameName(name, canonical)) ? prev : [...prev, canonical],
        )
        setAuthorized((prev) => prev.filter((name) => !sameName(name, canonical)))
        toast(`Blocked ${canonical}. Calls and invites are cut off.`, 'good')
        refreshPeer(canonical)
        return true
      } catch (err) {
        if (err?.status === 404) toast(`No user called ${username}.`, 'error')
        else if (err?.status === 409) toast(err.message || 'Could not block that user.', 'info')
        else report(err, 'Could not block that user.')
        return false
      }
    },
    [refreshPeer, report, toast],
  )

  const unblockUser = useCallback(
    async (username) => {
      try {
        await apiRef.current.unblock(username)
        setBlocked((prev) => prev.filter((name) => !sameName(name, username)))
        toast(`Unblocked ${username}.`, 'good')
      } catch (err) {
        if (err?.status === 404) {
          setBlocked((prev) => prev.filter((name) => !sameName(name, username)))
        }
        report(err, 'Could not unblock that user.')
      }
    },
    [report, toast],
  )

  const callPeer = useCallback((username) => {
    callRef.current?.startOutgoing(username)
  }, [])

  const videoCallPeer = useCallback((username) => {
    callRef.current?.startOutgoing(username, { video: true })
  }, [])

  const inviteToCall = useCallback(async (username) => {
    const manager = callRef.current
    if (!manager) return false
    return manager.invite(username)
  }, [])

  const loadCallCandidates = useCallback(async () => {
    try {
      const res = await apiRef.current.conferenceCandidates()
      return Array.isArray(res?.users) ? res.users : []
    } catch (err) {
      if (err?.status === 401) failSession('Your session expired. Log in again.')
      return []
    }
  }, [failSession])

  const handleProfileSaved = useCallback((fresh) => {
    setMe(fresh)
  }, [])

  const clearCallLog = useCallback(() => {
    setCallLog([])
    saveCallLog([])
  }, [])

  const handleLogout = useCallback(async () => {
    try {
      callRef.current?.dispose()
    } catch {
    }
    try {
      transferRef.current?.dispose()
    } catch {
    }
    try {
      if (loadSettings().notifications) await disablePush(apiRef.current)
    } catch {
    }
    saveConnection(null)
    clearWorkspaceCache(session.server)
    try {
      await apiRef.current.logout()
    } catch {
    }
    onLogoutRef.current()
  }, [session.server])

  const dismissToast = useCallback((id) => {
    setToasts((list) => list.filter((entry) => entry.id !== id))
  }, [])

  const accentRaw = me?.profile?.accent
  const accent = typeof accentRaw === 'string' && validAccent(accentRaw) ? accentRaw.trim() : null

  const callProfile = call ? profiles[String(call.peer).toLowerCase()] : null

  const transferHandlers = {
    onSave: () => transferRef.current?.acceptSave(),
    onToggle: (dir) => transferRef.current?.toggle(dir),
    onCancel: (dir) => transferRef.current?.cancel(dir),
    onAcceptIncoming: () => transferRef.current?.acceptIncoming(),
    onDeclineIncoming: () => transferRef.current?.declineIncoming(),
    onAddFiles: (files) => {
      if (transfer.session) transferRef.current?.sendFiles(transfer.session.peer, files)
    },
    onClose: () => transferRef.current?.close(),
    onDownloadPending: (file) => transferRef.current?.downloadPending(file),
    onResume: () => transferRef.current?.resume(),
    onDiscardResume: () => transferRef.current?.discardResume(),
  }

  let content
  if (loading) {
    content = (
      <div class="page page-message">
        <svg class="spinner" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="10" fill="none" stroke="var(--line-strong)" stroke-width="3" />
          <path d="M22 12a10 10 0 0 0-10-10" fill="none" stroke="var(--accent)" stroke-width="3" stroke-linecap="round" />
        </svg>
        <p class="muted">Loading your workspace…</p>
      </div>
    )
  } else if (!me && loadError) {
    content = (
      <div class="page page-message">
        <h1>Can’t load your account</h1>
        <p class="muted">{loadError}</p>
        <div class="row-actions">
          <button
            type="button"
            class="btn primary"
            onClick={() => {
              setLoadError(null)
              setLoading(true)
              setReloadKey((key) => key + 1)
            }}
          >
            Try again
          </button>
          <button type="button" class="btn ghost" onClick={handleLogout}>
            Log out
          </button>
        </div>
      </div>
    )
  } else if (page === 'contacts') {
    content = (
      <ContactsPage
        contacts={contacts}
        profiles={profiles}
        authorized={authorized}
        blocked={blocked}
        callActive={Boolean(call)}
        onAdd={addContact}
        onRemove={removeContact}
        onCall={callPeer}
        onVideoCall={videoCallPeer}
        onSendFile={sendFileTo}
        onAuthorize={addAuthorized}
        onUnauthorize={removeAuthorized}
        onBlock={blockUser}
        onUnblock={unblockUser}
      />
    )
  } else if (page === 'calls') {
    content = <CallsPage call={call} callLog={callLog} profiles={profiles} onClear={clearCallLog} />
  } else if (page === 'transfers') {
    content = <TransfersPage snapshot={transfer} {...transferHandlers} />
  } else if (page === 'blocked') {
    content = (
      <BlockedPage
        users={blocked}
        profiles={profiles}
        onAdd={blockUser}
        onRemove={unblockUser}
      />
    )
  } else if (page === 'apps') {
    content = <AppsPage api={apiRef.current} toast={toast} report={report} />
  } else if (page === 'developer') {
    content = <DeveloperPage api={apiRef.current} toast={toast} report={report} />
  } else if (page === 'settings') {
    content = <SettingsPage api={apiRef.current} toast={toast} />
  } else {
    content = (
      <ProfilePage
        api={apiRef.current}
        me={me}
        toast={toast}
        report={report}
        onSaved={handleProfileSaved}
        onLogout={handleLogout}
        onOpenSettings={() => setPage('settings')}
      />
    )
  }

  return (
    <div class="shell" style={accent ? { '--accent': accent } : undefined}>
      <Sidebar
        me={me}
        page={page}
        onNavigate={setPage}
        counts={{
          contacts: contacts.length,
          calls: callLog.length,
          transfers:
            (transfer.session ? 1 : 0) +
            transfer.pending.length +
            (transfer.incoming ? 1 : 0) +
            (transfer.resume ? 1 : 0),
          blocked: blocked.length,
        }}
        sseStatus={sseStatus}
        onLogout={handleLogout}
        refreshing={refreshing}
        onRefresh={() => refreshAllContacts()}
        collapsed={!sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((open) => !open)}
      />

      <main
        class="main"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
      >
        {content}
      </main>

      <CallOverlay
        call={call}
        profile={callProfile}
        self={me?.username}
        profiles={profiles}
        contacts={contacts}
        onAccept={() => callRef.current?.acceptIncoming()}
        onDecline={() => callRef.current?.hangup()}
        onIgnore={() => callRef.current?.sicnorp()}
        onHangup={() => callRef.current?.hangup()}
        onToggleMute={() => callRef.current?.toggleMute()}
        onToggleCamera={() => callRef.current?.toggleCamera()}
        onToggleScreen={() => callRef.current?.toggleScreen()}
        onCycleCamera={() => callRef.current?.cycleCamera()}
        onInvite={inviteToCall}
        onAddContact={addContact}
        onLoadCandidates={loadCallCandidates}
      />

      <TransferDialog snapshot={transfer} {...transferHandlers} />

      <input ref={transferFileRef} type="file" multiple hidden onChange={transferFilePicked} />

      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  )
}
