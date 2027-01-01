import { Packet, Kind, Flag, toBytes } from './packet.js'
import { SendQueue, Priority, dataChannelSink, resolvePriority } from './sendqueue.js'

export { Kind, Flag, Packet }
export { Priority }

const CODE_VERSION = 1
const FALLBACK_MAX_MESSAGE = 65536

const CODE_TYPE = Object.freeze({ OFFER: 1, ANSWER: 2 })

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function toBase64Url(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(text) {
  const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

async function pipeBytes(bytes, transform) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function encodeCode(type, sid, sdp) {
  const body = await pipeBytes(
    encoder.encode(JSON.stringify({ s: sid, d: sdp })),
    new CompressionStream('deflate-raw')
  )
  const out = new Uint8Array(1 + body.length + 4)
  out[0] = (CODE_VERSION << 4) | type
  out.set(body, 1)
  const split = 1 + body.length
  new DataView(out.buffer).setUint32(split, crc32(out.subarray(0, split)))
  return toBase64Url(out)
}

async function decodeCode(code) {
  let bytes
  try {
    bytes = fromBase64Url(String(code).replace(/\s+/g, ''))
  } catch {
    throw new Error('invalid pairing code')
  }
  if (bytes.length < 6) throw new Error('invalid pairing code')
  const split = bytes.length - 4
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(split) !== crc32(bytes.subarray(0, split))) {
    throw new Error('pairing code is corrupted or incomplete')
  }
  const version = bytes[0] >> 4
  const type = bytes[0] & 15
  if (version !== CODE_VERSION || (type !== CODE_TYPE.OFFER && type !== CODE_TYPE.ANSWER)) {
    throw new Error('unsupported pairing code')
  }
  let parsed
  try {
    const inflated = await pipeBytes(bytes.subarray(1, split), new DecompressionStream('deflate-raw'))
    parsed = JSON.parse(decoder.decode(inflated))
  } catch {
    throw new Error('pairing code could not be decoded')
  }
  if (typeof parsed.s !== 'string' || typeof parsed.d !== 'string') {
    throw new Error('pairing code could not be decoded')
  }
  return { type, sid: parsed.s, sdp: parsed.d }
}

function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export class PeerLink {
  constructor(options = {}) {
    const {
      channels = {},
      priorities = {},
      queue = {},
      separateBulk = true,
      iceServers = [{ urls: 'stun:stun.l.google.com:19302' }],
      iceTransportPolicy = 'all',
      gatherTimeoutMs = 4000,
      ackTimeoutMs = 5000,
      heartbeatMs = 4000,
      maxMissedBeats = 3,
      reconnect = {}
    } = options

    this.options = { iceServers, iceTransportPolicy, gatherTimeoutMs, ackTimeoutMs, heartbeatMs, maxMissedBeats }
    this.queueOptions = queue
    this.separateBulk = separateBulk
    this.reconnectOptions = {
      enabled: true,
      graceMs: 3000,
      maxRetries: 6,
      baseDelayMs: 1000,
      maxDelayMs: 15000,
      attemptTimeoutMs: 15000,
      giveUpMs: 90000,
      ...reconnect
    }

    this.channelIds = new Map()
    this.channelNames = new Map()
    this.channelPriorities = new Map()
    for (const [name, id] of Object.entries(channels)) {
      if (!Number.isInteger(id) || id < 1 || id > 0xffff) {
        throw new Error(`channel "${name}" needs an integer id between 1 and 65535`)
      }
      if (this.channelNames.has(id)) throw new Error(`duplicate channel id ${id}`)
      this.channelIds.set(name, id)
      this.channelNames.set(id, name)
      this.channelPriorities.set(id, resolvePriority(priorities[name] ?? Priority.NORMAL))
    }

    this.handlers = new Map()
    this.pending = new Map()
    this.timers = {}
    this.state = 'idle'
    this.pc = null
    this.dc = null
    this.bulk = null
    this.ctlQueue = null
    this.bulkQueue = null
    this.role = null
    this.sid = null
    this.rtt = null
    this.closing = false
    this.counter = 0
    this.missed = 0
    this._everOpen = false
    this._restarting = false
    this._pingId = 0
    this._pingAt = 0
  }

  get connected() {
    return this.state === 'connected'
  }

  get bufferStats() {
    return {
      control: this.ctlQueue?.stats() ?? null,
      bulk: this.bulkQueue?.stats() ?? null
    }
  }

  on(event, handler) {
    let set = this.handlers.get(event)
    if (!set) {
      set = new Set()
      this.handlers.set(event, set)
    }
    set.add(handler)
    return () => set.delete(handler)
  }

  emit(event, payload) {
    for (const handler of [...(this.handlers.get(event) || [])]) {
      try {
        handler(payload)
      } catch (error) {
        console.error(error)
      }
    }
  }

  async createInvite() {
    if (this.pc) throw new Error('already pairing or paired; call close() first')
    this.sid = randomId()
    this._createPeer('host')
    try {
      return await this._createOfferCode(false)
    } catch (error) {
      this._teardown('failed', 'could not create invite')
      throw error
    }
  }

  async accept(code) {
    const { type, sid, sdp } = await decodeCode(code)
    if (type === CODE_TYPE.OFFER) return this._acceptOffer(sid, sdp)
    await this._acceptAnswer(sid, sdp)
    return null
  }

  async send(channel, data, options) {
    if (typeof data === 'string') return this.sendText(channel, data, options)
    if (data instanceof Blob || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      return this.sendBinary(channel, data, options)
    }
    return this.sendJSON(channel, data, options)
  }

  sendJSON(channel, value, options) {
    return this._dispatch(channel, Kind.JSON, value, options)
  }

  sendText(channel, text, options) {
    return this._dispatch(channel, Kind.TEXT, text, options)
  }

  async sendBinary(channel, data, options) {
    return this._dispatch(channel, Kind.BINARY, await toBytes(data), options)
  }

  // Unqueued binary send for bulk file chunks. Writes straight to the bulk
  // channel when it is open (so control traffic never waits behind it) and
  // returns false when the channel already has `limit` bytes buffered, letting
  // the caller pick another link or wait.
  fastBinary(channel, data, limit = 2 * 1024 * 1024) {
    if (this.state !== 'connected') return false
    const dc = this.bulk?.readyState === 'open' ? this.bulk : this.dc?.readyState === 'open' ? this.dc : null
    if (!dc) return false
    if (dc.bufferedAmount > limit) return false
    const bytes =
      data instanceof Uint8Array
        ? data
        : ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : null
    if (!bytes) throw new TypeError('fastBinary needs binary data')
    const packet = Packet.encode(Kind.BINARY, this._resolveChannel(channel), this._nextId(), 0, bytes)
    if (packet.byteLength > this.maxMessage()) {
      throw new RangeError(`packet of ${packet.byteLength} bytes exceeds the ${this.maxMessage()} byte limit`)
    }
    dc.send(packet)
    return true
  }

  laneBuffered() {
    if (this.state !== 'connected') return null
    const dc = this.bulk?.readyState === 'open' ? this.bulk : this.dc?.readyState === 'open' ? this.dc : null
    return dc ? dc.bufferedAmount : null
  }

  maxMessage() {
    return this.pc?.sctp?.maxMessageSize || FALLBACK_MAX_MESSAGE
  }

  close(reason = 'closed locally') {
    if (!this.pc && !this.dc) return
    this._teardown('closed', reason)
  }

  async _dispatch(channel, kind, value, { ack = false, timeoutMs = this.options.ackTimeoutMs, priority } = {}) {
    const channelId = this._resolveChannel(channel)
    const lane = priority === undefined
      ? (this.channelPriorities.get(channelId) ?? Priority.NORMAL)
      : resolvePriority(priority)
    const queue = lane === Priority.BULK && this.bulkQueue ? this.bulkQueue : this.ctlQueue

    if (!queue) throw new Error('link is not open')

    const id = this._nextId()
    const packet = Packet.encodeValue(kind, channelId, id, ack ? Flag.ACK_REQUEST : 0, value)
    const limit = this.pc?.sctp?.maxMessageSize || FALLBACK_MAX_MESSAGE

    if (packet.byteLength > limit) {
      throw new RangeError(`packet of ${packet.byteLength} bytes exceeds the ${limit} byte limit`)
    }

    await queue.enqueue(lane, packet)
    return ack ? this._awaitAck(id, timeoutMs) : id
  }

  _resolveChannel(channel) {
    const id = typeof channel === 'string' ? this.channelIds.get(channel) : channel
    if (!Number.isInteger(id) || id < 1 || id > 0xffff) {
      throw new Error(`unknown channel: ${channel}`)
    }
    return id
  }

  _nextId() {
    this.counter = (this.counter % 0xffffffff) + 1
    return this.counter
  }

  _rawSend(kind, { channel = 0, id = 0, flags = 0, payload } = {}) {
    if (!this.dc || this.dc.readyState !== 'open') throw new Error('link is not open')
    this.dc.send(Packet.encode(kind, channel, id, flags, payload))
  }

  _awaitAck(id, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('ack timeout'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
    })
  }

  _owns(channel) {
    return channel === this.dc || channel === this.bulk
  }

  _channelsOpen() {
    return this.dc?.readyState === 'open' && (!this.bulk || this.bulk.readyState === 'open')
  }

  _wire(channel) {
    channel.binaryType = 'arraybuffer'

    channel.addEventListener('open', () => {
      if (this._owns(channel) && this._channelsOpen()) this._connected()
    })

    channel.addEventListener('message', (event) => {
      if (this._owns(channel)) this._receive(event.data)
    })

    channel.addEventListener('error', (event) => {
      if (this._owns(channel)) this.emit('error', event.error || new Error('data channel error'))
    })

    channel.addEventListener('close', () => {
      if (!this._owns(channel) || this.closing) return
      if (this.pc && this.pc.connectionState === 'connected') {
        this._teardown('failed', 'data channel closed')
      }
    })
  }

  _createPeer(role) {
    this.role = role
    this.closing = false
    const pc = new RTCPeerConnection({
      iceServers: this.options.iceServers,
      iceTransportPolicy: this.options.iceTransportPolicy,
    })
    this.pc = pc

    const dc = pc.createDataChannel('link', { negotiated: true, id: 0, ordered: true })
    const bulk = this.separateBulk
      ? pc.createDataChannel('bulk', { negotiated: true, id: 1, ordered: true })
      : null

    this.dc = dc
    this.bulk = bulk
    this._wire(dc)
    if (bulk) this._wire(bulk)

    this.ctlQueue = new SendQueue(dataChannelSink(dc), this.queueOptions)
    this.bulkQueue = bulk ? new SendQueue(dataChannelSink(bulk), this.queueOptions) : null

    pc.addEventListener('connectionstatechange', () => {
      if (pc === this.pc) this._onPeerState()
    })

    this._setState('pairing')
  }

  _onPeerState() {
    const state = this.pc.connectionState
    if (state === 'connected') {
      this._clearTimer('grace')
      if (this._channelsOpen()) this._connected()
    } else if (state === 'disconnected') {
      if (this._everOpen && this.state === 'connected') {
        this._setTimer('grace', () => this._lost(), this.reconnectOptions.graceMs)
      }
    } else if (state === 'failed') {
      if (this._everOpen) this._lost()
      else this._teardown('failed', 'connection could not be established')
    }
  }

  _connected() {
    if (this.state === 'connected' || this.closing) return
    this._clearTimer('grace')
    this._clearTimer('giveUp')
    this.missed = 0
    const again = this._everOpen
    this._everOpen = true
    this._setState('connected')
    this._beat()
    this.emit(again ? 'reconnected' : 'open')
  }

  _lost() {
    if (this.closing || this.state !== 'connected') return
    const options = this.reconnectOptions
    if (!options.enabled) {
      this._teardown('failed', 'connection lost')
      return
    }
    this._setState('reconnecting')
    this.emit('reconnecting')
    this._setTimer('giveUp', () => this._teardown('failed', 'reconnect timed out'), options.giveUpMs)
    if (this.role === 'host') this._restartLoop()
  }

  async _restartLoop() {
    if (this._restarting) return
    this._restarting = true
    const options = this.reconnectOptions
    try {
      for (let attempt = 0; attempt < options.maxRetries; attempt++) {
        if (this.state !== 'reconnecting') return
        await new Promise((resolve) => setTimeout(resolve, Math.min(options.baseDelayMs * 2 ** attempt, options.maxDelayMs)))
        if (this.state !== 'reconnecting') return
        try {
          const code = await this._createOfferCode(true)
          this._signalOut(code, CODE_TYPE.OFFER)
        } catch (error) {
          this.emit('error', error)
          continue
        }
        if (await this._waitConnected(options.attemptTimeoutMs)) return
      }
      if (this.state === 'reconnecting') this._teardown('failed', 'reconnect attempts exhausted')
    } finally {
      this._restarting = false
    }
  }

  _waitConnected(ms) {
    if (this.state === 'connected') return Promise.resolve(true)
    return new Promise((resolve) => {
      let off = () => {}
      const timer = setTimeout(() => finish(false), ms)
      const finish = (value) => {
        clearTimeout(timer)
        off()
        resolve(value)
      }
      off = this.on('state', (state) => {
        if (state === 'connected') finish(true)
        else if (state === 'closed' || state === 'failed') finish(false)
      })
    })
  }

  _signalOut(code, type) {
    if (this.dc && this.dc.readyState === 'open') {
      try {
        this._rawSend(Kind.SIGNAL, { payload: encoder.encode(code) })
      } catch {}
    }
    this.emit('resignal', { code, type: type === CODE_TYPE.OFFER ? 'offer' : 'answer' })
  }

  _onSignal(payload) {
    const code = decoder.decode(payload)
    this.accept(code)
      .then((reply) => {
        if (reply) this._signalOut(reply, CODE_TYPE.ANSWER)
      })
      .catch((error) => this.emit('error', error))
  }

  _beat() {
    const ms = this.options.heartbeatMs
    if (!ms) return
    this._setTimer('heartbeat', () => {
      if (this.missed >= this.options.maxMissedBeats) this._lost()
      if (this.closing) return
      this.missed++
      this._pingId = this._nextId()
      this._pingAt = performance.now()
      try {
        this._rawSend(Kind.PING, { id: this._pingId })
      } catch {}
      this._beat()
    }, ms)
  }

  _receive(data) {
    let packet
    try {
      packet = Packet.decode(data)
    } catch (error) {
      this.emit('error', error)
      return
    }
    this.missed = 0
    if (this.state === 'reconnecting' && this.pc && this.pc.connectionState === 'connected') {
      this._connected()
    }
    switch (packet.kind) {
      case Kind.PING:
        try {
          this._rawSend(Kind.PONG, { id: packet.id })
        } catch {}
        return
      case Kind.PONG:
        if (packet.id === this._pingId) this.rtt = performance.now() - this._pingAt
        return
      case Kind.ACK: {
        const entry = this.pending.get(packet.id)
        if (entry) {
          clearTimeout(entry.timer)
          this.pending.delete(packet.id)
          entry.resolve(packet.id)
        }
        return
      }
      case Kind.SIGNAL:
        this._onSignal(packet.payload)
        return
      case Kind.BINARY:
      case Kind.JSON:
      case Kind.TEXT:
        this._deliver(packet)
        return
      default:
        this.emit('error', new Error(`unknown packet kind ${packet.kind}`))
    }
  }

  _deliver({ kind, flags, channel, id, payload }) {
    let data
    try {
      if (kind === Kind.BINARY) {
        data = payload
      } else {
        const text = decoder.decode(payload)
        data = kind === Kind.JSON ? JSON.parse(text) : text
      }
    } catch (error) {
      this.emit('error', error)
      return
    }
    if (flags & Flag.ACK_REQUEST) {
      try {
        this._rawSend(Kind.ACK, { channel, id })
      } catch {}
    }
    const name = this.channelNames.get(channel) ?? channel
    const message = { channel: name, kind, id, data }
    this.emit('message', message)
    this.emit(`message:${name}`, message)
  }

  async _createOfferCode(iceRestart) {
    const pc = this.pc
    const sdp = await this._gather(async () => {
      await pc.setLocalDescription(await pc.createOffer({ iceRestart }))
    })
    return encodeCode(CODE_TYPE.OFFER, this.sid, sdp)
  }

  async _acceptOffer(sid, sdp) {
    const renegotiating = this.pc && this.role === 'guest' && this.sid === sid
    if (!renegotiating) {
      if (this.pc) throw new Error('already pairing or paired; call close() first')
      this.sid = sid
      this._createPeer('guest')
    }
    const pc = this.pc
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp })
      const answerSdp = await this._gather(async () => {
        await pc.setLocalDescription(await pc.createAnswer())
      })
      return await encodeCode(CODE_TYPE.ANSWER, this.sid, answerSdp)
    } catch (error) {
      if (!renegotiating) this._teardown('failed', 'could not accept invite')
      throw error
    }
  }

  async _acceptAnswer(sid, sdp) {
    if (!this.pc || this.role !== 'host' || sid !== this.sid) {
      throw new Error('this answer does not match the current invite')
    }
    if (this.pc.signalingState !== 'have-local-offer') {
      throw new Error('no pending invite is waiting for an answer')
    }
    await this.pc.setRemoteDescription({ type: 'answer', sdp })
  }

  async _gather(apply) {
    const pc = this.pc
    let finish
    const done = new Promise((resolve) => {
      finish = resolve
    })
    const onCandidate = (event) => {
      if (!event.candidate) finish()
    }
    pc.addEventListener('icecandidate', onCandidate)
    const timer = setTimeout(finish, this.options.gatherTimeoutMs)
    try {
      await apply()
      await done
    } finally {
      clearTimeout(timer)
      pc.removeEventListener('icecandidate', onCandidate)
    }
    return pc.localDescription.sdp
  }

  _setState(state) {
    if (this.state === state) return
    this.state = state
    this.emit('state', state)
  }

  _setTimer(name, fn, ms) {
    this._clearTimer(name)
    this.timers[name] = setTimeout(fn, ms)
  }

  _clearTimer(name) {
    clearTimeout(this.timers[name])
    delete this.timers[name]
  }

  _teardown(finalState, reason) {
    if (this.closing) return
    this.closing = true
    for (const name of Object.keys(this.timers)) this._clearTimer(name)
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new Error('link closed'))
    }
    this.pending.clear()
    const { dc, bulk, pc, ctlQueue, bulkQueue } = this
    this.dc = null
    this.bulk = null
    this.pc = null
    this.ctlQueue = null
    this.bulkQueue = null
    this.role = null
    this.sid = null
    this.rtt = null
    this._everOpen = false
    ctlQueue?.close('link closed')
    bulkQueue?.close('link closed')
    try {
      dc?.close()
    } catch {}
    try {
      bulk?.close()
    } catch {}
    try {
      pc?.close()
    } catch {}
    this._setState(finalState)
    this.emit('close', { reason, state: finalState })
  }
}
