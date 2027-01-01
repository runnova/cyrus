import { Transfer } from './transfer.js'
import { TransferSession, TRANSFER_SIGNAL } from './session.js'
import { list, readFile, remove } from './vfs.js'

// Public key used as a hint so the receiver can tell a transfer invite apart
// from a call invite (the server's `invited` event only carries the caller).
export const INTENT_KEY = 'public/transfer'
const INTENT_FRESH_MS = 90_000
const INVITE_TIMEOUT_MS = 45_000
const RESUME_ATTEMPTS = 3
const RESUME_DELAYS = [1500, 4000, 10000]

function parseIntent(value) {
  let data = value
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data)
    } catch {
      return null
    }
  }
  if (!data || typeof data !== 'object' || data.v !== 1) return null
  if (!Number.isFinite(data.at) || data.at <= 0) return null
  if (Date.now() - data.at > INTENT_FRESH_MS) return null
  if (data.at - Date.now() > 60_000) return null
  return data
}

export async function readTransferIntent(api, username) {
  try {
    const res = await api.getUserKey(username, INTENT_KEY)
    return parseIntent(res?.value)
  } catch {
    return null
  }
}

export function transferErrorText(err, peer) {
  const message = (err && err.message) || 'Transfer failed'
  const name = peer || 'They'

  if (err?.status === 400) return message || `You can't send files to ${name}.`
  if (err?.status === 403) return `${name} hasn't authorized you yet.`
  if (err?.status === 404) return `${name} could not be found.`
  if (err?.status === 409) {
    if (/busy/i.test(message)) return `${name} is busy in another call or transfer.`
    if (/blocked/i.test(message)) return `A block is in the way between you and ${name}.`
  }
  if (err?.status === 429) return 'Rate limited. Give it a moment before trying again.'
  return message
}

export class TransferManager {
  constructor({ api, onChange, onError }) {
    this.api = api
    this.onChange = onChange
    this.onError = onError

    this.session = null
    this.transfer = null
    this.incoming = null
    this.queue = []
    this.xfer = { out: null, in: null }
    this.pending = []
    this.error = null
    this.timer = null
    this.resumeState = null
    this.resumeTimer = null
    this.disposed = false

    this.refreshPending()
  }

  get snapshot() {
    return {
      session: this.session
        ? {
            id: this.session.id,
            peer: this.session.peer,
            role: this.session.role,
            state: this.session.state,
          }
        : null,
      out: this.xfer.out || null,
      in: this.xfer.in || null,
      incoming: this.incoming
        ? {
            id: this.incoming.id,
            peer: this.incoming.peer,
            accepting: Boolean(this.incoming.accepting),
          }
        : null,
      pending: this.pending,
      queued: this.queue.length,
      resume: this.resumeState
        ? {
            peer: this.resumeState.peer,
            out: this.resumeState.out
              ? { name: this.resumeState.out.name, size: this.resumeState.out.size, acked: this.resumeState.out.acked }
              : null,
            in: this.resumeState.in
              ? { name: this.resumeState.in.name, size: this.resumeState.in.size, received: this.resumeState.in.received }
              : null,
            reconnecting: Boolean(this.resumeTimer),
          }
        : null,
      error: this.error,
    }
  }

  emit() {
    if (this.disposed) return
    this.onChange(this.snapshot)
  }

  setError(message) {
    this.error = message || null
    this.emit()
    if (message) this.onError?.(message)
  }

  ownsConnection(id) {
    return Boolean(id) && (this.session?.id === id || this.incoming?.id === id)
  }

  attachSession({ id, peer, role }) {
    const session = new TransferSession({
      api: this.api,
      id,
      peer,
      role,
      onState: (state) => this.onSessionState(session, state),
      onMessage: (message) => {
        if (this.session === session) this.transfer?.handle(message)
      },
      onError: (err) => this.setError(err?.message || 'Transfer error'),
    })

    this.session = session
    this.xfer = { out: null, in: null }
    this.transfer = new Transfer(
      session,
      (xfer) => this.onTransferChange(session, xfer),
      (err) => this.setError(err?.message || 'Transfer failed'),
    )

    if (this.resumeState && this.resumeState.peer.toLowerCase() === String(peer).toLowerCase()) {
      const resumed = this.resumeState
      this.resumeState = null
      clearTimeout(this.resumeTimer)
      this.resumeTimer = null
      this.transfer.restore(resumed)
      if (resumed.queue?.length) this.queue = [...resumed.queue, ...this.queue]
    }

    this.emit()
    return session
  }

  async sendFiles(peer, files) {
    const picked = Array.from(files || []).filter(Boolean)
    if (!picked.length) return
    const target = String(peer || '').trim()
    if (!target) return

    if (this.session) {
      if (this.session.peer.toLowerCase() === target.toLowerCase()) {
        this.error = null
        this.queue.push(...picked)
        this.emit()
        this.maybeOfferNext()
      } else {
        this.setError(`You're already transferring with ${this.session.peer}.`)
      }
      return
    }

    if (this.incoming) {
      this.setError(`Answer the file request from ${this.incoming.peer} first.`)
      return
    }

    this.error = null

    try {
      await this.api.putKey(INTENT_KEY, { v: 1, at: Date.now() })
    } catch {
      // the intent key is only a hint, carry on without it
    }

    let res
    try {
      res = await this.api.connect(target, { kind: 'transfer' })
    } catch (err) {
      this.clearIntent()
      this.setError(transferErrorText(err, target))
      return
    }

    const session = this.attachSession({ id: res.connection_id, peer: target, role: 'host' })
    this.queue.push(...picked)
    this.emit()
    this.armInviteTimeout(session)
  }

  armInviteTimeout(session) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.session !== session || session.state !== 'waiting') return
      this.endSession(`${session.peer} didn't answer the transfer request.`, { keep: true, auto: false })
    }, INVITE_TIMEOUT_MS)
  }

  receiveInvite({ id, peer }) {
    if (this.session || this.incoming) {
      this.api.reject(id).catch(() => {})
      return false
    }
    const resuming = Boolean(
      this.resumeState && this.resumeState.in && this.resumeState.peer.toLowerCase() === String(peer).toLowerCase(),
    )
    this.incoming = { id, peer, code: null, accepting: false }
    this.error = null
    this.emit()
    if (resuming) {
      this.acceptIncoming()
      return false
    }
    return true
  }

  async acceptIncoming() {
    const inc = this.incoming
    if (!inc || inc.accepting) return
    inc.accepting = true
    this.emit()

    try {
      const res = await this.api.accept(inc.id)
      if (this.incoming !== inc) return
      this.incoming = null
      const peer = res?.peer?.username || inc.peer
      const session = this.attachSession({ id: inc.id, peer, role: 'guest' })
      if (inc.code) session.acceptOffer(inc.code)
    } catch (err) {
      if (this.incoming === inc) this.incoming = null
      this.setError(transferErrorText(err, inc.peer))
    }
  }

  declineIncoming() {
    const inc = this.incoming
    if (!inc) return
    this.incoming = null
    this.api.reject(inc.id).catch(() => {})
    this.error = null
    this.emit()
  }

  handleEvent(evt) {
    if (!evt || !evt.data) return
    const data = evt.data
    const id = data.connection_id

    if (evt.type === 'signal') {
      if (this.incoming && id === this.incoming.id) {
        const payload = data.payload
        if (payload && payload.type === TRANSFER_SIGNAL && typeof payload.code === 'string' && !payload.link) {
          this.incoming.code = payload.code
        }
        return
      }
      if (this.session && id === this.session.id) this.session.handleSignal(data.payload)
      return
    }

    if (evt.type === 'accepted') {
      const session = this.session
      if (!session || id !== session.id || session.role !== 'host') return
      clearTimeout(this.timer)
      this.timer = null
      session.startHost()
      return
    }

    if (evt.type === 'disconnected') {
      if (this.incoming && id === this.incoming.id) {
        this.incoming = null
        this.emit()
        return
      }
      if (this.session && id === this.session.id) {
        const busy = this.session.state === 'connected' || Boolean(this.xfer.out || this.xfer.in)
        this.endSession(busy ? 'The other side disconnected.' : null, { disconnect: false, keep: busy })
      }
    }
  }

  onSessionState(session, state) {
    if (this.session !== session) return
    if (state === 'failed' || state === 'closed') {
      this.endSession('The connection failed.', { disconnect: state === 'failed', keep: true })
      return
    }
    this.emit()
    if (state === 'connected') {
      this.transfer?.onConnected()
      this.maybeOfferNext()
    } else {
      this.transfer?.wakeSend()
    }
  }

  onTransferChange(session, xfer) {
    if (this.session !== session) return
    this.xfer = xfer
    this.emit()
    if (xfer.in?.status === 'done') this.refreshPending()
    this.maybeOfferNext()
  }

  maybeOfferNext() {
    const session = this.session
    const transfer = this.transfer
    if (!session || !transfer || session.state !== 'connected') return
    if (!this.queue.length) return
    if (transfer.out && transfer.out.status !== 'done') return
    transfer.offer(this.queue.shift())
    this.emit()
  }

  acceptSave() {
    this.transfer?.accept()
  }

  toggle(dir) {
    this.transfer?.toggle(dir)
  }

  cancel(dir) {
    this.transfer?.cancel(dir)
  }

  close() {
    if (this.incoming) this.declineIncoming()
    if (this.session) this.endSession(null)
    this.discardResume()
    if (this.error) {
      this.error = null
      this.emit()
    }
  }

  endSession(message, { disconnect = true, keep = false, auto = true } = {}) {
    const session = this.session
    if (!session) return
    const host = session.role === 'host'
    const transfer = this.transfer

    this.session = null
    this.transfer = null
    clearTimeout(this.timer)
    this.timer = null

    let stashed = false
    if (keep && transfer?.hasProgress()) {
      const { out, in: inc } = transfer.suspend()
      if (out || inc) {
        const same = this.resumeState && this.resumeState.peer.toLowerCase() === session.peer.toLowerCase() ? this.resumeState : null
        this.resumeState = {
          peer: session.peer,
          attempts: 0,
          out: out || same?.out || null,
          in: inc || same?.in || null,
          queue: [...(same?.queue || []), ...this.queue],
        }
        stashed = true
      }
    }

    session.close({ disconnect })
    try {
      transfer?.dispose()
    } catch {
    }

    this.xfer = { out: null, in: null }
    this.queue = []
    if (host) this.clearIntent()
    this.refreshPending()

    if (stashed) {
      this.error = null
      this.emit()
      if (auto) this.scheduleResume()
      else if (message) this.setError(message)
      return
    }

    if (message) {
      this.setError(message)
    } else {
      this.error = null
      this.emit()
    }
  }

  scheduleResume() {
    const r = this.resumeState
    if (!r || !r.out || this.session || this.resumeTimer || this.disposed) return
    const attempts = r.attempts || 0
    if (attempts >= RESUME_ATTEMPTS) {
      this.setError(`${r.peer} disconnected. Resume the transfer when they're back.`)
      return
    }
    r.attempts = attempts + 1
    const delay = RESUME_DELAYS[Math.min(attempts, RESUME_DELAYS.length - 1)]
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null
      this.resumeNow()
    }, delay)
    this.emit()
  }

  async resume() {
    const r = this.resumeState
    if (!r || !r.out || this.session || this.incoming || this.disposed) return
    clearTimeout(this.resumeTimer)
    this.resumeTimer = null
    await this.resumeNow()
  }

  async resumeNow() {
    const r = this.resumeState
    if (!r || !r.out || this.session || this.incoming || this.disposed) return
    const peer = r.peer
    this.error = null
    try {
      await this.api.putKey(INTENT_KEY, { v: 1, at: Date.now() })
    } catch {
    }
    let res
    try {
      res = await this.api.connect(peer, { kind: 'transfer' })
    } catch (err) {
      if (this.disposed) return
      if (err?.status === 409 || err?.status === 429 || !err?.status || err?.status >= 500) {
        this.scheduleResume()
        return
      }
      this.clearIntent()
      this.setError(transferErrorText(err, peer))
      return
    }
    if (this.disposed || !this.resumeState || this.session) {
      this.api.disconnect(res.connection_id).catch(() => {})
      return
    }
    const session = this.attachSession({ id: res.connection_id, peer, role: 'host' })
    this.armInviteTimeout(session)
  }

  discardResume() {
    clearTimeout(this.resumeTimer)
    this.resumeTimer = null
    const r = this.resumeState
    if (!r) return
    this.resumeState = null
    try {
      r.in?.writer?.abort?.().catch(() => {})
    } catch {
    }
    this.emit()
  }

  clearIntent() {
    this.api.putKey(INTENT_KEY, { v: 1, at: 0 }).catch(() => {})
  }

  async refreshPending() {
    try {
      const items = await list('/pending')
      if (this.disposed) return
      this.pending = items
        .filter((item) => item.type === 'file')
        .map((item) => ({ name: item.name, path: item.path, size: item.size ?? null }))
      this.emit()
    } catch {
      // OPFS unavailable in this browser: nothing to list
    }
  }

  async downloadPending(file) {
    try {
      const res = await readFile(file.path)
      if (!res) {
        await this.refreshPending()
        return
      }
      const url = URL.createObjectURL(new Blob([res.data]))
      const a = document.createElement('a')
      a.href = url
      a.download = file.name
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      await remove(file.path)
      if (this.transfer?.in?.pendingPath === file.path) {
        this.transfer.in.pendingPath = null
        this.transfer.push()
      }
      await this.refreshPending()
    } catch (err) {
      this.setError(err?.message || 'Could not download that file.')
    }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    clearTimeout(this.resumeTimer)
    this.resumeTimer = null
    if (this.resumeState) {
      const r = this.resumeState
      this.resumeState = null
      try {
        r.in?.writer?.abort?.().catch(() => {})
      } catch {
      }
    }
    if (this.incoming) {
      const inc = this.incoming
      this.incoming = null
      this.api.reject(inc.id).catch(() => {})
    }
    if (this.session) {
      const session = this.session
      const host = session.role === 'host'
      this.session = null
      clearTimeout(this.timer)
      this.timer = null
      session.close({ disconnect: true })
      try {
        this.transfer?.dispose()
      } catch {
      }
      this.transfer = null
      if (host) this.clearIntent()
    }
  }
}
