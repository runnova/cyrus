import { PeerLink } from './peerlink.js'
import { rtcConfig } from '../call.js'

export const CHANNELS = { chat: 1, file: 2, sys: 3 }
export const TRANSFER_SIGNAL = 'cyrus-transfer'

const PEER_CAPS = ['links']
const MAX_LINKS = 6

// One peer transfer session: a PeerLink whose offer/answer codes travel over
// the Cyrus server connection signals instead of a manual rendezvous.
// Large transfers open extra PeerLinks (link 1, 2, ...) so file chunks can
// flow over several connections at once. Link 0 is the main one: it carries
// the session state and the sys channel, and is the only one an older client
// knows about.
export class TransferSession {
  constructor({ api, id, peer, role, onState, onMessage, onError }) {
    this.api = api
    this.id = id
    this.peer = peer
    this.role = role
    this.onState = onState
    this.onMessage = onMessage
    this.onError = onError

    this.link = null
    this.extra = new Map()
    this.chains = new Map()
    this.pendingOffers = new Set()
    this.peerCaps = []
    this.linkTarget = 1
    this.state = role === 'host' ? 'waiting' : 'negotiating'
    this.chain = Promise.resolve()
    this.closed = false
    this.ended = false
  }

  setState(state) {
    if (this.state === state || this.closed) return
    this.state = state
    this.onState?.(state)
  }

  hasCap(name) {
    return this.peerCaps.includes(name)
  }

  linkAt(index) {
    return index === 0 ? this.link : this.extra.get(index)
  }

  fileLinks() {
    const out = []
    if (this.link?.connected) out.push(this.link)
    for (const link of this.extra.values()) if (link.connected) out.push(link)
    return out
  }

  createLink(index = 0) {
    const old = this.linkAt(index)
    if (index === 0) this.link = null
    else this.extra.delete(index)
    if (old) {
      try {
        old.close('replaced')
      } catch {
      }
    }

    const config = rtcConfig()
    const link = new PeerLink({
      channels: CHANNELS,
      iceServers: config.iceServers,
      iceTransportPolicy: config.iceTransportPolicy || 'all',
    })
    if (index === 0) this.link = link
    else this.extra.set(index, link)

    const current = () => (index === 0 ? this.link === link : this.extra.get(index) === link)

    if (index === 0) {
      link.on('state', (state) => {
        if (!current() || this.closed) return
        if (state === 'pairing') this.setState('negotiating')
        else if (state === 'connected') this.setState('connected')
        else if (state === 'reconnecting') this.setState('reconnecting')
        else if (state === 'failed') this.onState?.('failed')
        else if (state === 'closed') this.onState?.('closed')
      })
    } else {
      link.on('state', (state) => {
        if (!current() || this.closed) return
        if (state === 'failed' || state === 'closed') this.extra.delete(index)
      })
    }

    link.on('message', (message) => {
      if (current() && !this.closed) this.onMessage?.(message)
    })

    link.on('error', (error) => {
      if (index !== 0 || this.closed) return
      if (this.link === link) this.onError?.(error)
    })

    link.on('resignal', ({ code, type }) => {
      if (!current() || this.closed) return
      this.send(index === 0 ? { role: type, code } : { role: type, code, link: index })
    })

    return link
  }

  async send(body) {
    if (this.ended) return
    try {
      await this.api.signal(this.id, { type: TRANSFER_SIGNAL, ...body })
    } catch (err) {
      if (err?.status === 429) {
        this.onError?.(new Error('Signaling was rate limited. Give it a minute and try again.'))
      } else if (err?.status !== 404 && err?.status !== 409) {
        this.onError?.(err)
      }
    }
  }

  async startHost() {
    if (this.closed || this.link) return
    try {
      this.setState('negotiating')
      const link = this.createLink(0)
      const code = await link.createInvite()
      if (this.closed || this.link !== link) return
      await this.send({ role: 'offer', code, caps: PEER_CAPS })
    } catch (err) {
      if (this.closed) return
      this.onError?.(err)
      this.onState?.('failed')
    }
  }

  handleSignal(payload) {
    if (!payload || payload.type !== TRANSFER_SIGNAL || typeof payload.code !== 'string') return
    const index = Number.isInteger(payload.link) && payload.link > 0 && payload.link < MAX_LINKS ? payload.link : 0
    const caps = Array.isArray(payload.caps) ? payload.caps.filter((cap) => typeof cap === 'string') : []
    if (payload.role === 'offer') this.acceptOffer(payload.code, index, caps)
    else if (payload.role === 'answer') this.acceptAnswer(payload.code, index, caps)
  }

  enqueue(index, fn) {
    if (index === 0) {
      this.chain = this.chain.then(fn)
      return this.chain
    }
    const next = (this.chains.get(index) ?? Promise.resolve()).then(fn)
    this.chains.set(index, next)
    const clear = () => {
      if (this.chains.get(index) === next) this.chains.delete(index)
    }
    next.then(clear, clear)
    return next
  }

  // Host side: grow the pool of file links up to `count` (total, link 0 included).
  ensureLinks(count) {
    if (this.role !== 'host' || this.closed || !this.hasCap('links')) return
    const target = Math.max(1, Math.min(MAX_LINKS, Math.floor(count) || 1))
    if (target <= this.linkTarget) return
    this.linkTarget = target
    for (let index = 1; index < target; index++) {
      if (this.extra.has(index) || this.pendingOffers.has(index)) continue
      this.pendingOffers.add(index)
      this.openExtra(index)
    }
  }

  async openExtra(index) {
    try {
      const link = this.createLink(index)
      const code = await link.createInvite()
      if (this.closed || this.extra.get(index) !== link) return
      await this.send({ role: 'offer', code, link: index, caps: PEER_CAPS })
    } catch (err) {
      if (this.closed) return
    } finally {
      this.pendingOffers.delete(index)
    }
  }

  acceptOffer(code, index = 0, caps = []) {
    if (index === 0 && caps.length) this.peerCaps = caps
    return this.enqueue(index, async () => {
      if (this.closed) return
      try {
        let link = this.linkAt(index)
        if (!link) {
          link = this.createLink(index)
          if (index === 0) this.setState('negotiating')
        }
        const reply = await link.accept(code)
        if (this.closed || this.linkAt(index) !== link) return
        if (reply) {
          await this.send(
            index === 0
              ? { role: 'answer', code: reply, caps: PEER_CAPS }
              : { role: 'answer', code: reply, link: index, caps: PEER_CAPS }
          )
        }
      } catch (err) {
        if (this.closed) return
        const message = err?.message || ''
        if (/already pairing|already paired|could not accept invite/i.test(message)) return
        if (index !== 0) {
          const link = this.extra.get(index)
          this.extra.delete(index)
          try {
            link?.close('accept failed')
          } catch {
          }
          return
        }
        this.onError?.(err)
      }
    })
  }

  acceptAnswer(code, index = 0, caps = []) {
    if (index === 0 && caps.length) this.peerCaps = caps
    return this.enqueue(index, async () => {
      if (this.closed) return
      const link = this.linkAt(index)
      if (!link) return
      try {
        await link.accept(code)
      } catch (err) {
        if (this.closed) return
        const message = err?.message || ''
        if (/does not match|no pending invite/i.test(message)) return
        if (index !== 0) return
        this.onError?.(err)
      }
    })
  }

  close({ disconnect = true } = {}) {
    if (this.ended) return
    this.ended = true
    this.closed = true
    const link = this.link
    const extra = [...this.extra.values()]
    this.link = null
    this.extra.clear()
    this.chains.clear()
    this.pendingOffers.clear()
    this.onState = null
    this.onMessage = null
    this.onError = null
    try {
      link?.close('closed locally')
    } catch {
    }
    for (const other of extra) {
      try {
        other.close('closed locally')
      } catch {
      }
    }
    if (disconnect) this.api.disconnect(this.id).catch(() => {})
    this.state = 'closed'
  }
}
