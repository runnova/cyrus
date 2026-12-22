const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }]

export function callErrorText(err, peer) {
  const message = (err && err.message) || 'Call failed'
  const name = peer || 'They'

  if (err?.status === 403) return `${name} hasn't authorized you yet.`
  if (err?.status === 404) return `${name} could not be found.`
  if (err?.status === 409) {
    if (/busy/i.test(message)) return `${name} is already in a call.`
    if (/blocked/i.test(message)) return `A block is in the way between you and ${name}.`
  }
  if (err?.status === 429) return 'Rate limited. Give it a moment before trying again.'
  if (err?.name === 'NotAllowedError') return 'Microphone access was denied. Allow the mic and try again.'
  if (err?.name === 'NotFoundError') return 'No microphone was found on this device.'
  if (/WebRTC needs/i.test(message)) return message
  return message
}

export class CallManager {
  constructor({ api, onChange, onEnd, onError }) {
    this.api = api
    this.onChange = onChange
    this.onEnd = onEnd
    this.onError = onError

    this.call = null
    this.pc = null
    this.localStream = null
    this.audio = null
    this.connectedAt = null

    this.pendingCandidates = []
    this.remoteReady = false
    this.signalQueue = []
    this.signalsReady = false
    this.draining = false
  }

  get snapshot() {
    if (!this.call) return null
    return { ...this.call, connectedAt: this.connectedAt }
  }

  emit() {
    this.onChange(this.snapshot)
  }

  update(patch) {
    if (!this.call) return
    this.call = { ...this.call, ...patch }
    this.emit()
  }

  setCall(call) {
    this.call = call
    this.emit()
  }

  fail(err) {
    const peer = this.call?.peer
    if (this.call) this.onError(callErrorText(err, peer))
    this.finish('failed')
  }

  // ---- user actions -------------------------------------------------------

  async startOutgoing(peer) {
    if (this.call) {
      this.onError('You are already in a call.')
      return
    }
    try {
      const res = await this.api.connect(peer)
      this.signalsReady = false
      this.connectedAt = null
      this.setCall({
        id: res.connection_id,
        peer,
        direction: 'outgoing',
        state: 'ringing',
        muted: false,
      })
    } catch (err) {
      this.onError(callErrorText(err, peer))
    }
  }

  async acceptIncoming() {
    const call = this.call
    if (!call || call.direction !== 'incoming' || call.state !== 'ringing') return

    this.signalsReady = false
    this.update({ state: 'connecting' })

    try {
      this.createPeer()
      await this.startMedia()
      if (!this.call || this.call.id !== call.id) return
      this.addLocalTracks()
      await this.api.accept(call.id)
      if (!this.call || this.call.id !== call.id) return
      this.signalsReady = true
      this.drainSignals()
    } catch (err) {
      this.fail(err)
    }
  }

  hangup() {
    const call = this.call
    if (!call) return
    if (call.direction === 'incoming' && call.state === 'ringing') this.finish('rejected')
    else if (this.connectedAt) this.finish('ended')
    else if (call.direction === 'outgoing') this.finish('cancelled')
    else this.finish('ended')
  }

  toggleMute() {
    if (!this.call || !this.localStream) return
    const muted = !this.call.muted
    for (const track of this.localStream.getAudioTracks()) track.enabled = !muted
    this.update({ muted })
  }

  // ---- event handling -----------------------------------------------------

  handleEvent(evt) {
    const data = evt.data || {}

    if (evt.type === 'invited') {
      if (this.call) {
        // cannot take two calls; tell the would-be caller the invite is gone
        this.api.reject(data.connection_id).catch(() => {})
        return
      }
      this.signalsReady = false
      this.connectedAt = null
      this.setCall({
        id: data.connection_id,
        peer: data.from,
        direction: 'incoming',
        state: 'ringing',
        muted: false,
      })
      return
    }

    if (!this.call || data.connection_id !== this.call.id) return

    if (evt.type === 'accepted') {
      if (this.call.direction === 'outgoing' && this.call.state === 'ringing') this.startAsCaller()
      return
    }

    if (evt.type === 'signal') {
      this.signalQueue.push(data.payload)
      this.drainSignals()
      return
    }

    if (evt.type === 'disconnected') {
      const { direction, state } = this.call
      let outcome = 'ended'
      if (!this.connectedAt) {
        if (state === 'ringing') outcome = 'missed'
        else outcome = 'ended'
      }
      this.finish(outcome, { remote: true })
    }
  }

  async startAsCaller() {
    const call = this.call
    if (!call) return

    this.signalsReady = false
    this.update({ state: 'connecting' })

    try {
      this.createPeer()
      await this.startMedia()
      if (!this.call || this.call.id !== call.id) return
      this.addLocalTracks()
      const offer = await this.pc.createOffer()
      await this.pc.setLocalDescription(offer)
      await this.api.signal(call.id, { type: 'offer', sdp: this.pc.localDescription.sdp })
      if (!this.call || this.call.id !== call.id) return
      this.signalsReady = true
      this.drainSignals()
    } catch (err) {
      this.fail(err)
    }
  }

  async drainSignals() {
    if (!this.signalsReady || this.draining) return
    this.draining = true
    try {
      while (this.call && this.signalQueue.length) {
        const payload = this.signalQueue.shift()
        await this.handleSignal(payload)
      }
    } catch (err) {
      this.fail(err)
    } finally {
      this.draining = false
    }
    if (this.call && this.signalsReady && this.signalQueue.length) this.drainSignals()
  }

  async handleSignal(payload) {
    const pc = this.pc
    if (!pc || !payload || typeof payload !== 'object') return

    if (payload.type === 'offer') {
      if (pc.signalingState !== 'stable') return
      await pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp })
      this.remoteReady = true
      await this.flushCandidates()
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      await this.api.signal(this.call.id, { type: 'answer', sdp: pc.localDescription.sdp })
    } else if (payload.type === 'answer') {
      if (pc.signalingState !== 'have-local-offer') return
      await pc.setRemoteDescription({ type: 'answer', sdp: payload.sdp })
      this.remoteReady = true
      await this.flushCandidates()
    } else if (payload.type === 'candidate') {
      if (!this.remoteReady) {
        this.pendingCandidates.push(payload.candidate)
        return
      }
      try {
        await pc.addIceCandidate(payload.candidate)
      } catch {
        // stale candidate, ignore
      }
    }
  }

  async flushCandidates() {
    if (!this.pc || !this.remoteReady) return
    const queued = this.pendingCandidates
    this.pendingCandidates = []
    for (const candidate of queued) {
      try {
        await this.pc.addIceCandidate(candidate)
      } catch {
        // stale candidate, ignore
      }
    }
  }

  // ---- peer connection & media -------------------------------------------

  createPeer() {
    this.connectedAt = null
    this.remoteReady = false
    this.pendingCandidates = []

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    this.pc = pc

    pc.onicecandidate = (event) => {
      if (event.candidate && this.call && this.pc === pc) {
        this.api
          .signal(this.call.id, { type: 'candidate', candidate: event.candidate.toJSON() })
          .catch(() => {})
      }
    }

    pc.ontrack = (event) => {
      const stream = event.streams && event.streams[0]
      if (stream) this.attachRemote(stream)
    }

    pc.onconnectionstatechange = () => {
      if (this.pc !== pc || !this.call) return
      if (pc.connectionState === 'connected') {
        if (!this.connectedAt) {
          this.connectedAt = Date.now()
          this.update({ state: 'active' })
        }
      } else if (pc.connectionState === 'failed') {
        this.fail(new Error('Call failed'))
      }
    }
  }

  async startMedia() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('WebRTC needs https or localhost to reach the microphone.')
    }
    this.localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    })
  }

  addLocalTracks() {
    if (!this.pc || !this.localStream) return
    for (const track of this.localStream.getAudioTracks()) {
      this.pc.addTrack(track, this.localStream)
    }
  }

  attachRemote(stream) {
    if (!this.audio) {
      const audio = document.createElement('audio')
      audio.autoplay = true
      audio.style.display = 'none'
      document.body.appendChild(audio)
      this.audio = audio
    }
    this.audio.srcObject = stream
    const playing = this.audio.play()
    if (playing && typeof playing.catch === 'function') playing.catch(() => {})
  }

  // ---- teardown -----------------------------------------------------------

  finish(outcome, { remote = false } = {}) {
    const call = this.call
    if (!call) return

    const wasConnected = Boolean(this.connectedAt)
    const duration = wasConnected ? Math.max(0, Math.round((Date.now() - this.connectedAt) / 1000)) : 0

    if (!remote) {
      if (call.direction === 'incoming' && call.state === 'ringing') {
        // POST /reject sends no event to the caller, but DELETE does, so a
        // declined invite is removed this way and the caller stops ringing.
        this.api.disconnect(call.id).catch(() => {})
      } else {
        this.api.disconnect(call.id).catch(() => {})
      }
    }

    const record = {
      id: call.id,
      peer: call.peer,
      direction: call.direction,
      outcome: wasConnected ? 'ended' : outcome,
      duration,
      at: Date.now(),
    }

    this.cleanup()
    this.call = null
    this.emit()
    this.onEnd(record)
  }

  cleanup() {
    this.signalsReady = false
    this.signalQueue = []
    this.draining = false
    this.remoteReady = false
    this.pendingCandidates = []

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) track.stop()
      this.localStream = null
    }

    if (this.pc) {
      this.pc.onicecandidate = null
      this.pc.ontrack = null
      this.pc.onconnectionstatechange = null
      try {
        this.pc.close()
      } catch {
        // ignore
      }
      this.pc = null
    }

    if (this.audio) {
      this.audio.srcObject = null
      this.audio.remove()
      this.audio = null
    }

    this.connectedAt = null
  }

  dispose() {
    const call = this.call
    if (call) this.api.disconnect(call.id).catch(() => {})
    this.cleanup()
    this.call = null
  }
}
