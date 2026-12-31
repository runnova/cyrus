import { AUTO_SICNORP_SECONDS, loadSettings, loadSicnorp } from './storage.js'

export const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  {
    urls: ['turn:turn.jami.net:3478?transport=udp', 'turn:turn.jami.net:3478?transport=tcp'],
    username: 'ring',
    credential: 'ring',
  },
]

export function rtcConfig() {
  const config = { iceServers: ICE_SERVERS }
  if (loadSettings().forceTurn) config.iceTransportPolicy = 'relay'
  return config
}

function cameraConstraints(deviceId) {
  if (deviceId) {
    return { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
  }
  return { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }
}

function getCameraStream(deviceId) {
  return navigator.mediaDevices.getUserMedia({ video: cameraConstraints(deviceId) })
}

function getDisplayStream() {
  return navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30 } }, audio: false })
}

export function callErrorText(err, peer) {
  const message = (err && err.message) || 'Call failed'
  const name = peer || 'They'

  if (err?.status === 403) return `${name} hasn't authorized you yet.`
  if (err?.status === 404) return `${name} could not be found.`
  if (err?.status === 409) {
    if (/busy/i.test(message)) return `${name} is busy in another call or transfer.`
    if (/blocked/i.test(message)) return `A block is in the way between you and ${name}.`
  }
  if (err?.status === 429) return 'Rate limited. Give it a moment before trying again.'
  if (err?.name === 'NotAllowedError') return 'Microphone or camera access was denied. Allow it and try again.'
  if (err?.name === 'NotFoundError') return 'No microphone or camera was found on this device.'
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
    this.remoteStream = null
    this.screenTrack = null
    this.cameraBeforeScreen = false
    this.videoSenderRef = null
    this.audio = null
    this.connectedAt = null
    this.onPeerConnected = null
    this.sicnorpSource = null
    this.sicnorpContext = null
    this.sicnorpTimer = null
    this.sicnorpPlaying = false
    this.autoSicnorpTimer = null

    this.pendingCandidates = []
    this.remoteReady = false
    this.signalQueue = []
    this.signalsReady = false
    this.draining = false
  }

  get snapshot() {
    if (!this.call) return null
    return {
      ...this.call,
      connectedAt: this.connectedAt,
      localStream: this.localStream,
      remoteStream: this.remoteStream,
    }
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

  async startOutgoing(peer, options = {}) {
    if (this.call) {
      this.onError('You are already in a call.')
      return
    }
    const video = Boolean(options?.video)
    try {
      const res = await this.api.connect(peer, { kind: 'call', video })
      this.signalsReady = false
      this.connectedAt = null
      this.setCall({
        id: res.connection_id,
        peer,
        direction: 'outgoing',
        state: 'ringing',
        muted: false,
        video,
        cameraOn: video,
        screenOn: false,
        peerVideo: true,
      })
    } catch (err) {
      this.onError(callErrorText(err, peer))
    }
  }

  async acceptIncoming() {
    const call = this.call
    if (!call || call.direction !== 'incoming' || call.state !== 'ringing') return
    this.clearAutoSicnorp()

    this.signalsReady = false
    this.update({ state: 'connecting', ignored: false })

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

  clearAutoSicnorp() {
    if (this.autoSicnorpTimer) {
      clearTimeout(this.autoSicnorpTimer)
      this.autoSicnorpTimer = null
    }
  }

  armAutoSicnorp() {
    this.clearAutoSicnorp()
    this.autoSicnorpTimer = setTimeout(() => {
      this.autoSicnorpTimer = null
      const call = this.call
      if (!call || call.direction !== 'incoming' || call.state !== 'ringing' || call.ignored) return
      if (!loadSettings().sicnorpAuto) return
      this.sicnorp()
    }, AUTO_SICNORP_SECONDS * 1000)
  }

  sicnorp() {
    const call = this.call
    if (!call || call.direction !== 'incoming' || call.state !== 'ringing') return
    this.clearAutoSicnorp()
    const clip = loadSicnorp()
    if (!clip) {
      this.update({ ignored: true })
      return
    }

    let context = null
    try {
      context = new (window.AudioContext || window.webkitAudioContext)()
      context.resume?.().catch(() => {})
    } catch {
      context = null
    }
    this.playSicnorp(call, clip, context)
  }

  async playSicnorp(call, clip, context) {
    let ctx = context
    let buffer = null
    try {
      const data = await (await fetch(clip)).arrayBuffer()
      if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)()
      buffer = await ctx.decodeAudioData(data)
    } catch {
      try {
        ctx?.close?.()
      } catch {
      }
      this.onError('Could not play the Sicnorp message.')
      this.update({ ignored: true })
      return
    }
    if (!this.call || this.call.id !== call.id) {
      try {
        ctx.close?.()
      } catch {
      }
      return
    }

    const destination = ctx.createMediaStreamDestination()
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(destination)
    source.onended = () => {
      if (this.call && this.call.id === call.id) this.hangup()
    }

    this.signalsReady = false
    this.sicnorpSource = source
    this.sicnorpContext = ctx
    this.sicnorpPlaying = true
    this.localStream = destination.stream
    this.update({
      state: 'connecting',
      ignored: false,
      sicnorp: true,
      muted: false,
      video: false,
      cameraOn: false,
      screenOn: false,
    })

    this.sicnorpTimer = setTimeout(() => {
      if (this.call && this.call.id === call.id && !this.connectedAt) this.finish('ended')
    }, 15000)

    try {
      this.createPeer()
      this.onPeerConnected = () => {
        if (!this.call || this.call.id !== call.id) return
        ctx.resume?.().catch(() => {})
        try {
          source.start()
        } catch {
        }
      }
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

  async toggleCamera() {
    const call = this.call
    if (!call || !this.pc || !this.localStream) return
    if (call.screenOn) return

    const track = this.localStream.getVideoTracks()[0]
    if (track) {
      const next = !track.enabled
      track.enabled = next
      this.update({ cameraOn: next })
      this.sendVideoState(next)
      return
    }

    try {
      const stream = await getCameraStream()
      if (!this.call || this.call.id !== call.id || !this.pc) {
        for (const t of stream.getTracks()) t.stop()
        return
      }
      const fresh = stream.getVideoTracks()[0]
      this.localStream.addTrack(fresh)
      this.update({ video: true, cameraOn: true })
      this.sendVideoState(true)
      const sender = this.videoSender()
      if (sender) {
        await sender.replaceTrack(fresh)
      } else {
        this.videoSenderRef = this.pc.addTrack(fresh, this.localStream)
        await this.negotiate()
      }
    } catch (err) {
      this.onError(callErrorText(err, call.peer))
    }
  }

  async cycleCamera() {
    const call = this.call
    if (!call || !this.pc || !this.localStream || call.screenOn) return

    const track = this.localStream.getVideoTracks()[0]
    if (!track) {
      await this.toggleCamera()
      return
    }
    if (!track.enabled) {
      track.enabled = true
      this.update({ cameraOn: true })
      this.sendVideoState(true)
      return
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return

    let devices
    try {
      devices = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === 'videoinput')
    } catch (err) {
      this.onError(callErrorText(err, call.peer))
      return
    }
    if (devices.length < 2) {
      this.onError('No other camera found.')
      return
    }

    const current = track.getSettings ? track.getSettings().deviceId : null
    const index = devices.findIndex((device) => device.deviceId === current)
    const next = devices[(index + 1) % devices.length]
    if (!next || next.deviceId === current) return

    let stream
    try {
      stream = await getCameraStream(next.deviceId)
    } catch (err) {
      this.onError(callErrorText(err, call.peer))
      return
    }

    if (
      !this.call ||
      this.call.id !== call.id ||
      !this.pc ||
      !this.localStream ||
      this.localStream.getVideoTracks()[0] !== track
    ) {
      for (const t of stream.getTracks()) t.stop()
      return
    }

    const fresh = stream.getVideoTracks()[0]
    if (!fresh) return
    try {
      const sender = this.videoSender()
      if (sender) {
        await sender.replaceTrack(fresh)
      } else {
        this.videoSenderRef = this.pc.addTrack(fresh, this.localStream)
        await this.negotiate()
      }
    } catch (err) {
      fresh.stop()
      this.onError(callErrorText(err, call.peer))
      return
    }

    this.localStream.removeTrack(track)
    track.stop()
    this.localStream.addTrack(fresh)
    this.update({ cameraOn: true, cameraId: next.deviceId })
    this.sendVideoState(true)
  }

  async toggleScreen() {
    if (this.screenTrack) {
      await this.stopScreen()
      return
    }
    const call = this.call
    if (!call || !this.pc || !this.localStream) return
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      this.onError('Screen sharing is not available in this browser.')
      return
    }

    let stream
    try {
      stream = await getDisplayStream()
    } catch (err) {
      if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') return
      this.onError(callErrorText(err, call.peer))
      return
    }

    if (!this.call || this.call.id !== call.id || !this.pc || !this.localStream) {
      for (const track of stream.getTracks()) track.stop()
      return
    }

    const track = stream.getVideoTracks()[0]
    if (!track) return

    const cameraOn = Boolean(call.cameraOn)
    for (const old of this.localStream.getVideoTracks()) {
      this.localStream.removeTrack(old)
      old.stop()
    }

    this.screenTrack = track
    this.cameraBeforeScreen = cameraOn
    track.onended = () => {
      if (this.screenTrack === track) this.stopScreen()
    }
    this.localStream.addTrack(track)

    const sender = this.videoSender()
    this.update({ video: true, cameraOn: false, screenOn: true })
    this.sendVideoState(true)
    try {
      if (sender) await sender.replaceTrack(track)
      else {
        this.videoSenderRef = this.pc.addTrack(track, this.localStream)
        await this.negotiate()
      }
    } catch (err) {
      this.onError(callErrorText(err, call.peer))
      await this.stopScreen()
    }
  }

  async stopScreen() {
    const track = this.screenTrack
    if (!track) return
    this.screenTrack = null
    track.onended = null

    const call = this.call
    const restore = this.cameraBeforeScreen
    this.cameraBeforeScreen = false

    if (this.localStream) this.localStream.removeTrack(track)
    track.stop()
    if (!call || !this.pc) return

    const sender = this.videoSender()

    let cameraTrack = null
    if (restore) {
      try {
        const stream = await getCameraStream()
        if (!this.call || this.call.id !== call.id || !this.pc || !this.localStream) {
          for (const t of stream.getTracks()) t.stop()
          return
        }
        cameraTrack = stream.getVideoTracks()[0] || null
      } catch {
      }
    }

    if (cameraTrack && this.localStream) this.localStream.addTrack(cameraTrack)
    if (sender) {
      try {
        await sender.replaceTrack(cameraTrack)
      } catch {
      }
    }
    this.update({ screenOn: false, cameraOn: Boolean(cameraTrack) })
    this.sendVideoState(Boolean(cameraTrack))
  }

  sendVideoState(on) {
    if (!this.call) return
    this.api.signal(this.call.id, { type: 'video', on: Boolean(on) }).catch(() => {})
  }

  videoSender() {
    if (!this.pc) return null
    if (this.videoSenderRef && this.pc.getSenders().includes(this.videoSenderRef)) return this.videoSenderRef
    return this.pc.getSenders().find((s) => s.track && s.track.kind === 'video') || null
  }

  async negotiate() {
    const call = this.call
    const pc = this.pc
    if (!call || !pc || pc.signalingState !== 'stable') return
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    await this.api.signal(call.id, {
      type: 'offer',
      sdp: pc.localDescription.sdp,
      video: Boolean(this.call?.video),
    })
  }

  handleEvent(evt) {
    const data = evt.data || {}

    if (evt.type === 'invited') {
      if (this.call) {
        if (this.call.id !== data.connection_id) this.api.reject(data.connection_id).catch(() => {})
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
        video: false,
        cameraOn: false,
        screenOn: false,
        peerVideo: true,
      })
      this.armAutoSicnorp()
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
      await this.startMedia({ video: Boolean(call.video) })
      if (!this.call || this.call.id !== call.id) return
      this.addLocalTracks()
      const offer = await this.pc.createOffer()
      await this.pc.setLocalDescription(offer)
      await this.api.signal(call.id, {
        type: 'offer',
        sdp: this.pc.localDescription.sdp,
        video: Boolean(this.call.video),
      })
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
      const wantsVideo = Boolean(payload.video) || /^m=video/im.test(payload.sdp || '')
      const initialOffer = !this.remoteReady

      if (wantsVideo && this.call && !this.call.video) this.update({ video: true })

      if (wantsVideo && initialOffer && this.localStream && !this.sicnorpPlaying && !this.localStream.getVideoTracks().length) {
        try {
          const stream = await getCameraStream()
          if (!this.pc || this.pc !== pc) {
            for (const t of stream.getTracks()) t.stop()
            return
          }
          const track = stream.getVideoTracks()[0]
          this.localStream.addTrack(track)
          this.videoSenderRef = pc.addTrack(track, this.localStream)
          this.update({ cameraOn: true })
        } catch {
          this.update({ cameraOn: false })
        }
      }

      await pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp })
      this.remoteReady = true
      await this.flushCandidates()
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      await this.api.signal(this.call.id, { type: 'answer', sdp: pc.localDescription.sdp })
    } else if (payload.type === 'video') {
      this.update({ peerVideo: Boolean(payload.on) })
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
      }
    }
  }

  createPeer() {
    this.connectedAt = null
    this.remoteReady = false
    this.pendingCandidates = []
    this.videoSenderRef = null

    const pc = new RTCPeerConnection(rtcConfig())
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
          const ready = this.onPeerConnected
          this.onPeerConnected = null
          if (ready) ready()
        }
      } else if (pc.connectionState === 'failed') {
        this.fail(new Error('Call failed'))
      }
    }
  }

  async startMedia({ video = false } = {}) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('WebRTC needs https or localhost to reach the microphone and camera.')
    }
    const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio,
        video: video ? cameraConstraints() : false,
      })
    } catch (err) {
      if (!video) throw err
      this.localStream = await navigator.mediaDevices.getUserMedia({ audio, video: false })
      this.update({ video: false, cameraOn: false })
      this.onError('No camera available, so this is an audio call.')
    }
    if (video && this.localStream.getVideoTracks().length) this.update({ cameraOn: true })
  }

  addLocalTracks() {
    if (!this.pc || !this.localStream) return
    for (const track of this.localStream.getTracks()) {
      const sender = this.pc.addTrack(track, this.localStream)
      if (track.kind === 'video') this.videoSenderRef = sender
    }
  }

  attachRemote(stream) {
    this.remoteStream = stream
    this.emit()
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

  finish(outcome, { remote = false } = {}) {
    const call = this.call
    if (!call) return

    const wasConnected = Boolean(this.connectedAt)
    const duration = wasConnected ? Math.max(0, Math.round((Date.now() - this.connectedAt) / 1000)) : 0

    if (!remote) {
      if (call.direction === 'incoming' && call.state === 'ringing') {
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

    this.screenTrack = null
    this.cameraBeforeScreen = false
    this.videoSenderRef = null
    this.remoteStream = null

    this.onPeerConnected = null
    this.sicnorpPlaying = false
    this.clearAutoSicnorp()
    if (this.sicnorpTimer) {
      clearTimeout(this.sicnorpTimer)
      this.sicnorpTimer = null
    }
    if (this.sicnorpSource) {
      this.sicnorpSource.onended = null
      try {
        this.sicnorpSource.stop()
      } catch {
      }
      this.sicnorpSource = null
    }
    if (this.sicnorpContext) {
      try {
        this.sicnorpContext.close()
      } catch {
      }
      this.sicnorpContext = null
    }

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
