import { PeerLink } from './peerlink.js'
import { rtcConfig } from '../call.js'

export const CHANNELS = { chat: 1, file: 2, sys: 3 }
export const TRANSFER_SIGNAL = 'cyrus-transfer'

// One peer transfer session: a PeerLink whose offer/answer codes travel over
// the Cyrus server connection signals instead of a manual rendezvous.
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

  createLink() {
    const old = this.link
    this.link = null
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
    this.link = link

    link.on('state', (state) => {
      if (this.link !== link || this.closed) return
      if (state === 'pairing') this.setState('negotiating')
      else if (state === 'connected') this.setState('connected')
      else if (state === 'reconnecting') this.setState('reconnecting')
      else if (state === 'failed') this.onState?.('failed')
      else if (state === 'closed') this.onState?.('closed')
    })

    link.on('message', (message) => {
      if (this.link === link && !this.closed) this.onMessage?.(message)
    })

    link.on('error', (error) => {
      if (this.link === link && !this.closed) this.onError?.(error)
    })

    link.on('resignal', ({ code, type }) => {
      if (this.link === link && !this.closed) this.send({ role: type, code })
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
      const link = this.createLink()
      const code = await link.createInvite()
      if (this.closed || this.link !== link) return
      await this.send({ role: 'offer', code })
    } catch (err) {
      if (this.closed) return
      this.onError?.(err)
      this.onState?.('failed')
    }
  }

  handleSignal(payload) {
    if (!payload || payload.type !== TRANSFER_SIGNAL || typeof payload.code !== 'string') return
    if (payload.role === 'offer') this.acceptOffer(payload.code)
    else if (payload.role === 'answer') this.acceptAnswer(payload.code)
  }

  acceptOffer(code) {
    this.chain = this.chain.then(async () => {
      if (this.closed) return
      try {
        let link = this.link
        if (!link) {
          link = this.createLink()
          this.setState('negotiating')
        }
        const reply = await link.accept(code)
        if (this.closed || this.link !== link) return
        if (reply) await this.send({ role: 'answer', code: reply })
      } catch (err) {
        if (this.closed) return
        const message = err?.message || ''
        if (/already pairing|already paired|could not accept invite/i.test(message)) return
        this.onError?.(err)
      }
    })
    return this.chain
  }

  acceptAnswer(code) {
    this.chain = this.chain.then(async () => {
      if (this.closed) return
      const link = this.link
      if (!link) return
      try {
        await link.accept(code)
      } catch (err) {
        if (this.closed) return
        const message = err?.message || ''
        if (/does not match|no pending invite/i.test(message)) return
        this.onError?.(err)
      }
    })
    return this.chain
  }

  close({ disconnect = true } = {}) {
    if (this.ended) return
    this.ended = true
    this.closed = true
    const link = this.link
    this.link = null
    this.onState = null
    this.onMessage = null
    this.onError = null
    try {
      link?.close('closed locally')
    } catch {
    }
    if (disconnect) this.api.disconnect(this.id).catch(() => {})
    this.state = 'closed'
  }
}
