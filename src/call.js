import { AUTO_SICNORP_SECONDS, loadSettings, loadSicnorp } from './storage.js'
import { play, startLoop, stopLoop } from './sounds.js'
import { applySpeaker, audioConstraints, videoConstraints } from './media.js'
import { attachNoiseGate } from './noisegate.js'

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

function sameName(a, b) {
  return String(a || '').toLowerCase() === String(b || '').toLowerCase()
}

function peerKey(username) {
  return String(username || '').toLowerCase()
}

function getCameraStream(deviceId) {
  const constraints = videoConstraints(loadSettings())
  if (deviceId) constraints.deviceId = { exact: deviceId }
  return navigator.mediaDevices.getUserMedia({ video: constraints })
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
    if (/you are already in a call/i.test(message)) return 'You are already in a call.'
    if (/already in the call/i.test(message)) return `${name} is already in this call.`
    if (/not ringing/i.test(message)) return 'That call is no longer ringing.'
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
  constructor({ api, onChange, onEnd, onError, getSelf }) {
    this.api = api
    this.onChange = onChange
    this.onEnd = onEnd
    this.onError = onError
    this.getSelf = getSelf || (() => '')

    this.call = null
    this.peers = new Map()
    this.pendingSignals = new Map()
    // conference ids that already ended before their invite reached us (the
    // workspace waits on a transfer check before passing invites on, so a
    // cancel can overtake the invite)
    this.endedCalls = new Map()
    this.localStream = null
    this.mediaPromise = null
    this.screenTrack = null
    this.cameraBeforeScreen = false
    this.connectedAt = null
    this.onFirstPeerConnected = null
    this.sicnorpSource = null
    this.sicnorpContext = null
    this.sicnorpTimer = null
    this.sicnorpPlaying = false
    this.autoSicnorpTimer = null
  }

  get self() {
    try {
      return String(this.getSelf() || '').trim()
    } catch {
      return ''
    }
  }

  get snapshot() {
    if (!this.call) return null
    const peers = [...this.peers.values()].map((peer) => ({
      username: peer.username,
      stream: peer.remoteStream,
      connected: peer.connected,
      videoOn: peer.videoOn !== false,
      hasVideo: Boolean(
        peer.remoteStream?.getVideoTracks?.().some((track) => track.readyState === 'live' && !track.muted),
      ),
    }))
    const primary = peers.find((peer) => peer.stream) || peers[0] || null
    return {
      ...this.call,
      self: this.self,
      connectedAt: this.connectedAt,
      localStream: this.localStream,
      remoteStream: primary ? primary.stream : null,
      peers,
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

  // ---------- roster helpers ----------

  addMember(name) {
    if (!this.call || !name) return
    const members = this.call.members || []
    const ringing = this.call.ringing || []
    const nextRinging = ringing.filter((n) => !sameName(n, name))
    if (members.some((n) => sameName(n, name))) {
      if (nextRinging.length !== ringing.length) this.update({ ringing: nextRinging })
      return
    }
    this.update({ members: [...members, name], ringing: nextRinging })
  }

  removeMember(name) {
    if (!this.call || !name) return
    const members = (this.call.members || []).filter((n) => !sameName(n, name))
    const ringing = (this.call.ringing || []).filter((n) => !sameName(n, name))
    this.update({ members, ringing })
  }

  addRinging(name) {
    if (!this.call || !name) return
    const self = this.self
    if (self && sameName(name, self)) return
    if ((this.call.members || []).some((n) => sameName(n, name))) return
    const ringing = this.call.ringing || []
    if (ringing.some((n) => sameName(n, name))) return
    this.update({ ringing: [...ringing, name] })
  }

  removeRinging(name) {
    if (!this.call || !name) return
    const ringing = this.call.ringing || []
    if (!ringing.some((n) => sameName(n, name))) return
    this.update({ ringing: ringing.filter((n) => !sameName(n, name)) })
  }

  syncMembers(joined) {
    if (!this.call || !Array.isArray(joined) || !joined.length) return
    const members = []
    const push = (name) => {
      if (!name || members.some((n) => sameName(n, name))) return
      members.push(name)
    }
    for (const name of joined) push(name)
    push(this.self)
    const ringing = (this.call.ringing || []).filter((n) => !members.some((m) => sameName(m, n)))
    this.update({ members, ringing })
  }

  // ---------- starting / accepting ----------

  async startOutgoing(peer, options = {}) {
    if (this.call) {
      this.onError('You are already in a call.')
      return
    }
    const video = Boolean(options?.video)
    try {
      const res = await this.api.createConference(peer, { video })
      const self = this.self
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
        members: self ? [self] : [],
        ringing: [peer],
      })
      startLoop('outgoing-ringback')
    } catch (err) {
      this.onError(callErrorText(err, peer))
    }
  }

  async acceptIncoming() {
    const call = this.call
    if (!call || call.direction !== 'incoming' || call.state !== 'ringing') return
    this.clearAutoSicnorp()
    stopLoop()

    const callId = call.id
    this.update({ state: 'connecting', ignored: false })

    try {
      await this.ensureLocalMedia({ video: Boolean(call.video) })
      if (!this.call || this.call.id !== callId) return
      const res = await this.api.acceptConference(callId)
      if (!this.call || this.call.id !== callId) return
      const others = Array.isArray(res?.members) ? res.members : []
      const self = this.self
      const members = []
      const push = (name) => {
        if (name && !members.some((n) => sameName(n, name))) members.push(name)
      }
      push(self)
      for (const name of others) push(name)
      const ringing = (this.call.ringing || []).filter((n) => !members.some((m) => sameName(m, n)))
      this.update({ members, ringing })
      for (const name of others) {
        if (sameName(name, self)) continue
        this.openPeer(name, { offer: true })
      }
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

    this.sicnorpSource = source
    this.sicnorpContext = ctx
    this.sicnorpPlaying = true
    this.localStream = destination.stream
    this.mediaPromise = null
    this.update({
      state: 'connecting',
      ignored: false,
      sicnorp: true,
      muted: false,
      video: false,
      cameraOn: false,
      screenOn: false,
    })
    stopLoop()
    play('sicnorp')

    this.sicnorpTimer = setTimeout(() => {
      if (this.call && this.call.id === call.id && !this.connectedAt) this.finish('ended')
    }, 15000)

    try {
      this.onFirstPeerConnected = () => {
        if (!this.call || this.call.id !== call.id) return
        ctx.resume?.().catch(() => {})
        try {
          source.start()
        } catch {
        }
      }
      const res = await this.api.acceptConference(call.id)
      if (!this.call || this.call.id !== call.id) return
      const others = Array.isArray(res?.members) ? res.members : []
      const self = this.self
      const members = []
      const push = (name) => {
        if (name && !members.some((n) => sameName(n, name))) members.push(name)
      }
      push(self)
      for (const name of others) push(name)
      const ringing = (this.call.ringing || []).filter((n) => !members.some((m) => sameName(m, n)))
      this.update({ members, ringing })
      for (const name of others) {
        if (sameName(name, self)) continue
        this.openPeer(name, { offer: true })
      }
    } catch (err) {
      this.fail(err)
    }
  }

  async invite(username) {
    const call = this.call
    const name = String(username || '').trim()
    if (!call || !name) return false
    try {
      const res = await this.api.inviteToConference(call.id, name)
      if (!this.call || this.call.id !== call.id) return false
      this.addRinging(res?.username || name)
      return true
    } catch (err) {
      this.onError(callErrorText(err, name))
      return false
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

  // ---------- local controls ----------

  toggleMute() {
    if (!this.call || !this.localStream) return
    const muted = !this.call.muted
    for (const track of this.localStream.getAudioTracks()) track.enabled = !muted
    this.update({ muted })
    play(muted ? 'mic-off' : 'mic-on')
  }

  async toggleCamera() {
    const call = this.call
    if (!call || !this.localStream || !this.peers.size) return
    if (call.screenOn) return

    const track = this.localStream.getVideoTracks()[0]
    if (track) {
      const next = !track.enabled
      track.enabled = next
      this.update({ cameraOn: next })
      play(next ? 'camera-on' : 'camera-off')
      this.sendVideoState(next)
      return
    }

    try {
      const stream = await getCameraStream()
      if (!this.call || this.call.id !== call.id || !this.localStream || !this.peers.size) {
        for (const t of stream.getTracks()) t.stop()
        return
      }
      const fresh = stream.getVideoTracks()[0]
      this.localStream.addTrack(fresh)
      this.update({ video: true, cameraOn: true })
      play('camera-on')
      this.sendVideoState(true)
      for (const peer of [...this.peers.values()]) {
        if (!this.call || this.call.id !== call.id || !peer.pc) continue
        try {
          const sender = this.peerVideoSender(peer)
          if (sender) {
            await sender.replaceTrack(fresh)
          } else {
            peer.videoSender = peer.pc.addTrack(fresh, this.localStream)
            await this.makeOffer(peer)
          }
        } catch (err) {
          this.onError(callErrorText(err, peer.username))
        }
      }
    } catch (err) {
      this.onError(callErrorText(err, call.peer))
    }
  }

  async cycleCamera() {
    const call = this.call
    if (!call || !this.localStream || !this.peers.size || call.screenOn) return

    const track = this.localStream.getVideoTracks()[0]
    if (!track) {
      await this.toggleCamera()
      return
    }
    if (!track.enabled) {
      track.enabled = true
      this.update({ cameraOn: true })
      play('camera-on')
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
      !this.localStream ||
      this.localStream.getVideoTracks()[0] !== track
    ) {
      for (const t of stream.getTracks()) t.stop()
      return
    }

    const fresh = stream.getVideoTracks()[0]
    if (!fresh) return
    for (const peer of [...this.peers.values()]) {
      if (!peer.pc) continue
      try {
        const sender = this.peerVideoSender(peer)
        if (sender) {
          await sender.replaceTrack(fresh)
        } else {
          peer.videoSender = peer.pc.addTrack(fresh, this.localStream)
          await this.makeOffer(peer)
        }
      } catch (err) {
        fresh.stop()
        this.onError(callErrorText(err, call.peer))
        return
      }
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
    if (!call || !this.localStream || !this.peers.size) return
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

    if (!this.call || this.call.id !== call.id || !this.localStream || !this.peers.size) {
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

    this.update({ video: true, cameraOn: false, screenOn: true })
    play('screen-share-on')
    this.sendVideoState(true)
    try {
      for (const peer of [...this.peers.values()]) {
        if (!peer.pc) continue
        const sender = this.peerVideoSender(peer)
        if (sender) await sender.replaceTrack(track)
        else {
          peer.videoSender = peer.pc.addTrack(track, this.localStream)
          await this.makeOffer(peer)
        }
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
    play('screen-share-off')

    const call = this.call
    const restore = this.cameraBeforeScreen
    this.cameraBeforeScreen = false

    if (this.localStream) this.localStream.removeTrack(track)
    track.stop()
    if (!call || !this.localStream) return

    let cameraTrack = null
    if (restore) {
      try {
        const stream = await getCameraStream()
        if (!this.call || this.call.id !== call.id || !this.localStream) {
          for (const t of stream.getTracks()) t.stop()
          return
        }
        cameraTrack = stream.getVideoTracks()[0] || null
      } catch {
      }
    }

    if (cameraTrack && this.localStream) this.localStream.addTrack(cameraTrack)
    for (const peer of [...this.peers.values()]) {
      if (!peer.pc) continue
      const sender = this.peerVideoSender(peer)
      if (sender) {
        try {
          await sender.replaceTrack(cameraTrack)
        } catch {
        }
      }
    }
    this.update({ screenOn: false, cameraOn: Boolean(cameraTrack) })
    this.sendVideoState(Boolean(cameraTrack))
  }

  sendVideoState(on) {
    if (!this.call) return
    for (const peer of this.peers.values()) {
      this.api.conferenceSignal(this.call.id, peer.username, { type: 'video', on: Boolean(on) }).catch(() => {})
    }
  }

  peerVideoSender(peer) {
    const pc = peer?.pc
    if (!pc) return null
    if (peer.videoSender && pc.getSenders().includes(peer.videoSender)) return peer.videoSender
    return pc.getSenders().find((s) => s.track && s.track.kind === 'video') || null
  }

  // ---------- peer mesh ----------

  openPeer(username, { offer = false } = {}) {
    if (!this.call || !username) return null
    const self = this.self
    if (self && sameName(username, self)) return null
    const key = peerKey(username)
    let peer = this.peers.get(key)
    if (peer) {
      if (offer) this.makeOffer(peer).catch((err) => this.fail(err))
      return peer
    }

    peer = {
      username,
      pc: null,
      remoteStream: null,
      remoteReady: false,
      pendingCandidates: [],
      videoSender: null,
      tracksAdded: false,
      connected: false,
      videoOn: true,
      audio: null,
      makingOffer: false,
    }
    const pc = new RTCPeerConnection(rtcConfig())
    peer.pc = pc
    this.peers.set(key, peer)

    pc.onicecandidate = (event) => {
      if (!event.candidate || !this.call || this.peers.get(key) !== peer) return
      this.api
        .conferenceSignal(this.call.id, peer.username, {
          type: 'candidate',
          candidate: event.candidate.toJSON(),
        })
        .catch(() => {})
    }

    pc.ontrack = (event) => {
      const stream = event.streams && event.streams[0]
      if (stream) this.attachPeerStream(peer, stream)
    }

    pc.onconnectionstatechange = () => {
      if (!this.call || this.peers.get(key) !== peer) return
      if (pc.connectionState === 'connected') this.peerConnected(peer)
      else if (pc.connectionState === 'failed') this.peerFailed(peer)
    }

    this.addPeerLocalTracks(peer)

    const buffered = this.pendingSignals.get(key)
    if (buffered) {
      this.pendingSignals.delete(key)
      const run = async () => {
        for (const payload of buffered.queue) await this.handlePeerSignal(peer, payload)
      }
      run().catch((err) => this.fail(err))
    }
    if (offer) this.makeOffer(peer).catch((err) => this.fail(err))
    return peer
  }

  addPeerLocalTracks(peer) {
    if (!peer || !peer.pc || !this.localStream || peer.tracksAdded) return
    for (const track of this.localStream.getTracks()) {
      const sender = peer.pc.addTrack(track, this.localStream)
      if (track.kind === 'video') peer.videoSender = sender
    }
    peer.tracksAdded = true
  }

  async makeOffer(peer) {
    const call = this.call
    const pc = peer?.pc
    if (!call || !pc) return
    if (peer.makingOffer) return
    peer.makingOffer = true
    try {
      if (pc.signalingState !== 'stable') return
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      if (!this.call || this.call.id !== call.id || this.peers.get(peerKey(peer.username)) !== peer) return
      await this.api.conferenceSignal(call.id, peer.username, {
        type: 'offer',
        sdp: pc.localDescription.sdp,
        video: Boolean(this.call.video),
      })
    } finally {
      peer.makingOffer = false
    }
  }

  async handleIncomingSignal(from, payload) {
    const key = peerKey(from)
    let peer = this.peers.get(key)
    if (!peer) {
      if (!payload || payload.type !== 'offer') {
        let buf = this.pendingSignals.get(key)
        if (!buf) {
          buf = { username: from, queue: [] }
          this.pendingSignals.set(key, buf)
        }
        buf.queue.push(payload)
        return
      }
      if (!this.localStream) {
        await this.ensureLocalMedia({ video: Boolean(payload.video) || Boolean(this.call?.video) })
      }
      if (!this.call) return
      this.removeRinging(from)
      this.addMember(from)
      if (this.call.state === 'ringing') {
        stopLoop()
        this.update({ state: 'connecting' })
      }
      peer = this.openPeer(from, { offer: false })
      if (!peer) return
    }
    await this.handlePeerSignal(peer, payload)
  }

  async handlePeerSignal(peer, payload) {
    const pc = peer?.pc
    if (!pc || !payload || typeof payload !== 'object') return

    if (payload.type === 'offer') {
      if (pc.signalingState === 'have-local-offer') {
        try {
          await pc.setLocalDescription({ type: 'rollback' })
        } catch {
          return
        }
      }
      if (pc.signalingState !== 'stable') return
      const wantsVideo = Boolean(payload.video) || /^m=video/im.test(payload.sdp || '')
      const initialOffer = !peer.remoteReady

      if (wantsVideo && this.call && !this.call.video) this.update({ video: true })

      if (
        wantsVideo &&
        initialOffer &&
        this.localStream &&
        !this.sicnorpPlaying &&
        !this.localStream.getVideoTracks().length
      ) {
        try {
          const stream = await getCameraStream()
          if (!this.call || this.peers.get(peerKey(peer.username)) !== peer || !peer.pc) {
            for (const t of stream.getTracks()) t.stop()
            return
          }
          const track = stream.getVideoTracks()[0]
          this.localStream.addTrack(track)
          peer.videoSender = pc.addTrack(track, this.localStream)
          this.update({ cameraOn: true })
        } catch {
          this.update({ cameraOn: false })
        }
      }

      await pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp })
      peer.remoteReady = true
      await this.flushPeerCandidates(peer)
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      await this.api.conferenceSignal(this.call.id, peer.username, {
        type: 'answer',
        sdp: pc.localDescription.sdp,
      })
    } else if (payload.type === 'video') {
      peer.videoOn = Boolean(payload.on)
      if (this.peers.size <= 1) this.update({ peerVideo: Boolean(payload.on) })
      else this.emit()
    } else if (payload.type === 'answer') {
      if (pc.signalingState !== 'have-local-offer') return
      await pc.setRemoteDescription({ type: 'answer', sdp: payload.sdp })
      peer.remoteReady = true
      await this.flushPeerCandidates(peer)
    } else if (payload.type === 'candidate') {
      if (!peer.remoteReady) {
        peer.pendingCandidates.push(payload.candidate)
        return
      }
      try {
        await pc.addIceCandidate(payload.candidate)
      } catch {
      }
    }
  }

  async flushPeerCandidates(peer) {
    const pc = peer?.pc
    if (!pc || !peer.remoteReady) return
    const queued = peer.pendingCandidates
    peer.pendingCandidates = []
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(candidate)
      } catch {
      }
    }
  }

  attachPeerStream(peer, stream) {
    peer.remoteStream = stream
    if (!peer.audio) {
      const audio = document.createElement('audio')
      audio.autoplay = true
      audio.style.display = 'none'
      document.body.appendChild(audio)
      peer.audio = audio
    }
    peer.audio.srcObject = stream
    applySpeaker(peer.audio)
    const playing = peer.audio.play()
    if (playing && typeof playing.catch === 'function') playing.catch(() => {})
    this.emit()
  }

  peerConnected(peer) {
    if (peer.connected) return
    peer.connected = true
    if (!this.connectedAt) {
      this.connectedAt = Date.now()
      this.update({ state: 'active' })
      stopLoop()
      play('call-connect')
      const ready = this.onFirstPeerConnected
      this.onFirstPeerConnected = null
      if (ready) ready()
    } else {
      this.emit()
    }
  }

  peerFailed(peer) {
    const username = peer?.username
    this.closePeer(peer)
    if (!this.call) return
    const self = this.self
    const othersLeft = (this.call.members || []).filter(
      (name) => !sameName(name, self) && !sameName(name, username),
    )
    if (!othersLeft.length && this.peers.size === 0) {
      this.fail(new Error('Call failed'))
      return
    }
    this.removeMember(username)
  }

  closePeer(peer) {
    if (!peer) return
    const key = peerKey(peer.username)
    if (this.peers.get(key) === peer) this.peers.delete(key)
    if (peer.pc) {
      peer.pc.onicecandidate = null
      peer.pc.ontrack = null
      peer.pc.onconnectionstatechange = null
      try {
        peer.pc.close()
      } catch {
      }
      peer.pc = null
    }
    if (peer.audio) {
      peer.audio.srcObject = null
      peer.audio.remove()
      peer.audio = null
    }
    peer.remoteStream = null
  }

  closeAllPeers() {
    for (const peer of [...this.peers.values()]) this.closePeer(peer)
    this.peers.clear()
  }

  // ---------- events from the server ----------

  handleEvent(evt) {
    const data = evt.data || {}

    if (evt.type === 'disconnected' && data.ended && data.connection_id && this.call?.id !== data.connection_id) {
      const now = Date.now()
      for (const [id, at] of this.endedCalls) {
        if (now - at > 120000) this.endedCalls.delete(id)
      }
      this.endedCalls.set(data.connection_id, now)
    }

    if (evt.type === 'invited') {
      if (this.endedCalls.has(data.connection_id)) {
        this.endedCalls.delete(data.connection_id)
        this.api.leaveConference(data.connection_id).catch(() => {})
        return
      }
      if (this.call) {
        if (this.call.id !== data.connection_id) this.api.leaveConference(data.connection_id).catch(() => {})
        return
      }
      const self = this.self
      const members = []
      const push = (name) => {
        if (name && !members.some((n) => sameName(n, name))) members.push(name)
      }
      if (Array.isArray(data.members)) for (const name of data.members) push(name)
      if (data.from) push(data.from)
      push(self)
      this.connectedAt = null
      this.setCall({
        id: data.connection_id,
        peer: data.from,
        direction: 'incoming',
        state: 'ringing',
        muted: false,
        video: Boolean(data.video),
        cameraOn: false,
        screenOn: false,
        peerVideo: true,
        members,
        ringing: [],
      })
      this.armAutoSicnorp()
      startLoop('incoming-call')
      return
    }

    if (!this.call || data.connection_id !== this.call.id) return

    if (evt.type === 'accepted') {
      if (Array.isArray(data.members) && data.members.length) this.syncMembers(data.members)
      else if (data.username) this.addMember(data.username)
      if (!this.call) return
      if (this.call.state === 'ringing' && this.call.direction === 'outgoing') {
        stopLoop()
        this.update({ state: 'connecting' })
        if (!this.localStream && !this.sicnorpPlaying) {
          this.ensureLocalMedia({ video: Boolean(this.call.video) }).catch((err) => this.fail(err))
        }
      }
      return
    }

    if (evt.type === 'member_invited') {
      if (data.username) this.addRinging(data.username)
      return
    }

    if (evt.type === 'signal') {
      if (data.from && data.payload) {
        this.handleIncomingSignal(data.from, data.payload).catch((err) => this.fail(err))
      }
      return
    }

    if (evt.type === 'disconnected') {
      const username = data.username
      if (username) {
        const peer = this.peers.get(peerKey(username))
        if (peer) this.closePeer(peer)
        this.removeMember(username)
      }
      if (!this.call) return
      const self = this.self
      const joinedOthers = (this.call.members || []).filter(
        (name) => !(self && sameName(name, self)) && !(username && sameName(name, username)),
      )
      if (data.ended || joinedOthers.length === 0) {
        let outcome = 'ended'
        if (!this.connectedAt) {
          if (this.call.state === 'ringing') outcome = 'missed'
          else outcome = 'ended'
        }
        this.finish(outcome, { remote: true })
      }
    }
  }

  // ---------- media ----------

  async ensureLocalMedia({ video = false } = {}) {
    if (this.localStream) return this.localStream
    if (!this.mediaPromise) {
      this.mediaPromise = this.startMedia({ video }).finally(() => {
        this.mediaPromise = null
      })
    }
    try {
      await this.mediaPromise
    } catch (err) {
      if (!this.call) return null
      throw err
    }
    if (!this.call) {
      if (this.localStream) {
        for (const track of this.localStream.getTracks()) track.stop()
        this.localStream = null
      }
      return null
    }
    return this.localStream
  }

  async startMedia({ video = false } = {}) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('WebRTC needs https or localhost to reach the microphone and camera.')
    }
    const settings = loadSettings()
    const audio = audioConstraints(settings)
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio,
        video: video ? videoConstraints(settings) : false,
      })
    } catch (err) {
      if (!video) throw err
      this.localStream = await navigator.mediaDevices.getUserMedia({ audio, video: false })
      this.update({ video: false, cameraOn: false })
      this.onError('No camera available, so this is an audio call.')
    }
    if (settings.noiseCancel !== false) this.applyNoiseGate(settings.noiseAmount)
    if (video && this.localStream.getVideoTracks().length) this.update({ cameraOn: true })
  }

  // Swap the outgoing mic track for the noise gate output. The raw mic track
  // stays alive as the gate's input until releaseNoiseGate().
  applyNoiseGate(amount) {
    if (!this.localStream || !this.localStream.getAudioTracks().length) return
    let gate = null
    try {
      gate = attachNoiseGate(this.localStream, amount)
    } catch {
      gate = null
    }
    if (!gate) return
    const raw = this.localStream.getAudioTracks()[0]
    this.noiseGate = gate
    this.localStream.removeTrack(raw)
    this.localStream.addTrack(gate.track)
  }

  releaseNoiseGate() {
    const gate = this.noiseGate
    this.noiseGate = null
    if (!gate) return
    try {
      gate.dispose()
    } catch {
    }
  }

  // ---------- ending ----------

  finish(outcome, { remote = false } = {}) {
    const call = this.call
    if (!call) return
    stopLoop()

    const wasConnected = Boolean(this.connectedAt)
    const duration = wasConnected ? Math.max(0, Math.round((Date.now() - this.connectedAt) / 1000)) : 0

    if (!remote) this.api.leaveConference(call.id).catch(() => {})

    const members = []
    const push = (name) => {
      if (name && !members.some((n) => sameName(n, name))) members.push(name)
    }
    if (Array.isArray(call.members)) for (const name of call.members) push(name)
    push(this.self)

    const record = {
      id: call.id,
      peer: call.peer,
      direction: call.direction,
      outcome: wasConnected ? 'ended' : outcome,
      duration,
      at: Date.now(),
      members,
    }

    this.cleanup()
    this.call = null
    this.emit()
    this.onEnd(record)
    play(record.outcome === 'failed' ? 'call-failed' : record.outcome === 'ended' ? 'call-end' : 'call-declined')
  }

  cleanup() {
    stopLoop()
    this.pendingSignals = new Map()
    this.mediaPromise = null

    this.screenTrack = null
    this.cameraBeforeScreen = false

    this.releaseNoiseGate()
    this.onFirstPeerConnected = null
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

    this.closeAllPeers()
    this.connectedAt = null
  }

  dispose() {
    const call = this.call
    if (call) this.api.leaveConference(call.id).catch(() => {})
    this.cleanup()
    this.call = null
  }
}
