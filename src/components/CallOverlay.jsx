import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import Avatar from './Avatar.jsx'
import { formatDuration } from '../format.js'
import {
  BellOff,
  ChevronDown,
  Crop,
  Expand,
  MonitorUp,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Scan,
  ScreenShareOff,
  SwitchCamera,
  UserPlus,
  Users,
  Video,
  VideoOff,
  X,
  ZoomOut,
} from 'lucide-preact'

const CHROME_HIDE_MS = 4000
const ZOOM_MAX = 4
const DOUBLE_TAP_ZOOM = 2
const DOUBLE_TAP_MS = 320
const DRAG_SLOP = 6

const VIDEO_FITS = [
  { id: 'contain', label: 'Fit', Icon: Scan },
  { id: 'cover', label: 'Fill', Icon: Crop },
  { id: 'fill', label: 'Stretch', Icon: Expand },
]

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function clampView(view, width, height) {
  const scale = clamp(view.scale, 1, ZOOM_MAX)
  if (scale <= 1.01 || !width || !height) return { scale: 1, x: 0, y: 0 }
  const maxX = ((scale - 1) * width) / 2
  const maxY = ((scale - 1) * height) / 2
  return { scale, x: clamp(view.x, -maxX, maxX), y: clamp(view.y, -maxY, maxY) }
}

function pointerMid(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

export default function CallOverlay({
  call,
  profile,
  self,
  profiles,
  contacts,
  onAccept,
  onDecline,
  onIgnore,
  onHangup,
  onToggleMute,
  onToggleCamera,
  onToggleScreen,
  onCycleCamera,
  onInvite,
  onAddContact,
  onLoadCandidates,
}) {
  const [now, setNow] = useState(Date.now())
  const [dismissed, setDismissed] = useState(false)
  const [chrome, setChrome] = useState(true)
  const [activity, setActivity] = useState(0)
  const [fitIndex, setFitIndex] = useState(0)
  const [swapped, setSwapped] = useState(false)
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 })
  const [menuOpen, setMenuOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [candidates, setCandidates] = useState(null)
  const [candidateQuery, setCandidateQuery] = useState('')
  const [inviting, setInviting] = useState('')

  const viewRef = useRef(view)
  const stageRef = useRef(null)
  const pointersRef = useRef(new Map())
  const gestureRef = useRef({
    moved: false,
    pip: false,
    start: { x: 0, y: 0 },
    startView: { scale: 1, x: 0, y: 0 },
    startScale: 1,
    startDist: 0,
    startMid: { x: 0, y: 0 },
  })
  const tapRef = useRef({ at: 0, x: 0, y: 0 })
  const wakeAtRef = useRef(0)

  const remoteStream = call?.remoteStream || null
  const localStream = call?.localStream || null
  const selfName = call?.self || self || ''
  const lower = useCallback((value) => String(value || '').toLowerCase(), [])
  const members = Array.isArray(call?.members) ? call.members : call?.peer ? [call.peer] : []
  const ringingList = Array.isArray(call?.ringing) ? call.ringing : []
  const peers = Array.isArray(call?.peers) ? call.peers : []
  const otherMembers = members.filter((name) => !selfName || lower(name) !== lower(selfName))
  const isConference = otherMembers.length > 1 || peers.filter((peer) => peer.connected || peer.stream).length > 1
  const remoteHasVideo = Boolean(
    !isConference &&
      call?.peerVideo !== false &&
      remoteStream?.getVideoTracks?.().some((track) => track.readyState === 'live' && !track.muted),
  )
  const showLocal = Boolean(
    localStream?.getVideoTracks?.().some((track) => track.readyState === 'live' && track.enabled),
  )
  const sharing = Boolean(call?.screenOn)
  const showVideo = isConference || remoteHasVideo || showLocal
  const canSwap = !isConference && remoteHasVideo && showLocal
  const localMain = swapped && canSwap
  const fit = VIDEO_FITS[fitIndex % VIDEO_FITS.length]
  const canAutoHide = Boolean(call && call.state === 'active' && showVideo)
  const profileFor = (username) => (profiles || {})[String(username || '').toLowerCase()] || null
  const isContact = (username) =>
    (contacts || []).some((name) => String(name || '').toLowerCase() === String(username || '').toLowerCase())

  const setRemoteVideo = useCallback((el) => {
    if (el) el.srcObject = remoteStream
  }, [remoteStream])

  const setLocalVideo = useCallback((el) => {
    if (el) el.srcObject = localStream
  }, [localStream])

  useEffect(() => {
    if (!call || call.state !== 'active') return undefined
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [call?.state, call?.connectedAt])

  useEffect(() => {
    if (call) setDismissed(false)
  }, [call?.id])

  // every new call / state change brings the controls back
  useEffect(() => {
    setChrome(true)
    setActivity((n) => n + 1)
  }, [call?.id, call?.state])

  useEffect(() => {
    setSwapped(false)
    setFitIndex(0)
    viewRef.current = { scale: 1, x: 0, y: 0 }
    setView({ scale: 1, x: 0, y: 0 })
  }, [call?.id])

  useEffect(() => {
    if (!canSwap && swapped) setSwapped(false)
  }, [canSwap, swapped])

  useEffect(() => {
    if (!canAutoHide || !chrome) return undefined
    const id = setTimeout(() => setChrome(false), CHROME_HIDE_MS)
    return () => clearTimeout(id)
  }, [activity, chrome, canAutoHide])

  useEffect(() => {
    setMenuOpen(false)
    setPickerOpen(false)
    setCandidates(null)
    setCandidateQuery('')
    setInviting('')
  }, [call?.id])

  async function openPicker() {
    setPickerOpen(true)
    setCandidateQuery('')
    setCandidates(null)
    try {
      const list = await onLoadCandidates?.()
      setCandidates(Array.isArray(list) ? list : [])
    } catch {
      setCandidates([])
    }
  }

  async function handleInvite(username) {
    if (inviting) return
    setInviting(username)
    try {
      const ok = await onInvite?.(username)
      if (ok) {
        setPickerOpen(false)
        setCandidates(null)
        setCandidateQuery('')
      }
    } finally {
      setInviting('')
    }
  }

  function wake() {
    wakeAtRef.current = Date.now()
    setChrome(true)
    setActivity((n) => n + 1)
  }

  function wakeThrottled() {
    const t = Date.now()
    if (t - wakeAtRef.current < 1200) return
    wake()
  }

  function applyView(next) {
    const stage = stageRef.current
    const clamped = clampView(next, stage ? stage.clientWidth : 0, stage ? stage.clientHeight : 0)
    viewRef.current = clamped
    setView(clamped)
  }

  function resetZoom() {
    applyView({ scale: 1, x: 0, y: 0 })
  }

  function zoomToPoint(clientX, clientY, scale) {
    const stage = stageRef.current
    const rect = stage ? stage.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 }
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    const current = viewRef.current
    const next = clamp(scale, 1, ZOOM_MAX)
    const k = next / current.scale
    applyView({
      scale: next,
      x: current.x * k + (clientX - cx) * (1 - k),
      y: current.y * k + (clientY - cy) * (1 - k),
    })
  }

  function swapVideos() {
    setSwapped((value) => !value)
    resetZoom()
    wake()
  }

  function cycleFit() {
    setFitIndex((index) => (index + 1) % VIDEO_FITS.length)
    wake()
  }

  function handleTap(event, pip) {
    if (pip && canSwap) {
      swapVideos()
      return
    }
    if (!canAutoHide) {
      wake()
      return
    }
    const at = Date.now()
    const prev = tapRef.current
    const doubleTap =
      event.pointerType !== 'mouse' &&
      at - prev.at < DOUBLE_TAP_MS &&
      Math.abs(event.clientX - prev.x) < 40 &&
      Math.abs(event.clientY - prev.y) < 40
    tapRef.current = { at, x: event.clientX, y: event.clientY }
    if (doubleTap) {
      tapRef.current.at = 0
      if (viewRef.current.scale > 1.01) resetZoom()
      else zoomToPoint(event.clientX, event.clientY, DOUBLE_TAP_ZOOM)
      wake()
      return
    }
    if (chrome) setChrome(false)
    else wake()
  }

  function onStagePointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const pointers = pointersRef.current
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
    }
    const gesture = gestureRef.current
    if (pointers.size === 1) {
      gesture.moved = false
      gesture.pip = Boolean(event.target?.closest?.('.call-video.is-pip'))
      gesture.start = { x: event.clientX, y: event.clientY }
      gesture.startView = { ...viewRef.current }
      gesture.startScale = viewRef.current.scale
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      gesture.moved = true
      gesture.pip = false
      gesture.startDist = Math.hypot(a.x - b.x, a.y - b.y) || 1
      gesture.startMid = pointerMid(a, b)
      gesture.startView = { ...viewRef.current }
      gesture.startScale = viewRef.current.scale
    }
  }

  function onStagePointerMove(event) {
    const pointers = pointersRef.current
    if (!pointers.has(event.pointerId)) return
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const gesture = gestureRef.current
    if (pointers.size === 1) {
      const point = pointers.get(event.pointerId)
      const dx = point.x - gesture.start.x
      const dy = point.y - gesture.start.y
      if (Math.abs(dx) + Math.abs(dy) > DRAG_SLOP) gesture.moved = true
      if (viewRef.current.scale > 1 && gesture.moved) {
        applyView({ scale: viewRef.current.scale, x: gesture.startView.x + dx, y: gesture.startView.y + dy })
        wakeThrottled()
      }
    } else if (pointers.size >= 2) {
      const [a, b] = [...pointers.values()]
      const mid = pointerMid(a, b)
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1
      const stage = stageRef.current
      const rect = stage ? stage.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 }
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      const scale = clamp(gesture.startScale * (dist / gesture.startDist), 1, ZOOM_MAX)
      const k = scale / gesture.startScale
      applyView({
        scale,
        x: gesture.startView.x * k + (mid.x - cx) - (gesture.startMid.x - cx) * k,
        y: gesture.startView.y * k + (mid.y - cy) - (gesture.startMid.y - cy) * k,
      })
      wakeThrottled()
    }
  }

  function onStagePointerUp(event) {
    const pointers = pointersRef.current
    if (!pointers.has(event.pointerId)) return
    pointers.delete(event.pointerId)
    const gesture = gestureRef.current
    if (pointers.size === 0) {
      const tap = !gesture.moved
      const pip = gesture.pip
      gesture.pip = false
      if (tap) handleTap(event, pip)
      return
    }
    // a finger lifted mid-pinch: carry on with the remaining one as a drag
    const [rest] = [...pointers.values()]
    gesture.start = { x: rest.x, y: rest.y }
    gesture.startView = { ...viewRef.current }
    gesture.startScale = viewRef.current.scale
    gesture.startDist = 0
    gesture.moved = true
  }

  function onStageWheel(event) {
    if (call?.state !== 'active') return
    event.preventDefault()
    const factor = Math.exp(-event.deltaY * 0.0015)
    zoomToPoint(event.clientX, event.clientY, viewRef.current.scale * factor)
    wakeThrottled()
  }

  function onStageDoubleClick(event) {
    if (call?.state !== 'active') return
    if (viewRef.current.scale > 1.01) resetZoom()
    else zoomToPoint(event.clientX, event.clientY, DOUBLE_TAP_ZOOM)
    wake()
  }

  if (!call || call.ignored) return null

  const name = (profile && profile.display_name) || call.peer
  const extraCount = isConference ? Math.max(0, otherMembers.length - 1) : 0
  const titleName = `${name}${extraCount > 0 ? ` and ${extraCount} other${extraCount === 1 ? '' : 's'}` : ''}`
  const pendingNames = ringingList.filter(
    (username) => !members.some((member) => lower(member) === lower(username)) && !otherMembers.includes(username),
  )
  const takenNames = new Set([...members, ...ringingList, selfName].filter(Boolean).map((entry) => lower(entry)))
  const query = candidateQuery.trim().toLowerCase()
  const availableCandidates = (candidates || []).filter((username) => {
    const key = lower(username)
    if (takenNames.has(key)) return false
    if (!query) return true
    const display = String(profileFor(username)?.display_name || '').toLowerCase()
    return key.includes(query) || display.includes(query)
  })
  const incomingRinging = call.direction === 'incoming' && call.state === 'ringing'
  const cameraLabel = call.cameraOn ? 'Camera off' : 'Camera on'
  const canCycle = call.state === 'active' && !sharing && Boolean(onCycleCamera)
  const FitIcon = fit.Icon
  const mainMirror = localMain && !sharing
  const mainStyle = {
    objectFit: fit.id,
    transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})${mainMirror ? ' scaleX(-1)' : ''}`,
  }

  let status
  if (call.state === 'ringing') {
    status = call.direction === 'incoming' ? 'Incoming call' : 'Calling…'
  } else if (call.state === 'connecting') {
    status = 'Connecting…'
  } else if (call.sicnorp) {
    status = 'Sicnorping…'
  } else {
    const elapsed = call.connectedAt
      ? Math.max(0, Math.round((now - call.connectedAt) / 1000))
      : 0
    status = `On call · ${formatDuration(elapsed)}`
  }

  if (dismissed) {
    return (
      <div class={`call-overlay call-${call.state} call-${call.direction}`} role="dialog" aria-live="polite">
        <button
          type="button"
          class="call-person"
          onClick={() => setDismissed(false)}
          title="Open call"
          aria-label="Open call"
        >
          <Avatar profile={profile} username={call.peer} size="lg" />
          <span class="call-person-text">
            <strong>{titleName}</strong>
            <span class="muted">@{call.peer}</span>
            <span class="call-status">{status}</span>
          </span>
        </button>

        <div class="call-controls">
          {incomingRinging ? (
            <>
              <button type="button" class="call-btn accept" onClick={onAccept} title="Accept call" aria-label="Accept call">
                <Phone size={20} />
              </button>
              <button type="button" class="call-btn decline" onClick={onDecline} title="Decline call" aria-label="Decline call">
                <PhoneOff size={20} />
              </button>
              <button type="button" class="call-btn ignore" onClick={onIgnore} title="Sicnorp" aria-label="Sicnorp">
                <BellOff size={20} />
              </button>
            </>
          ) : (
            <>
              {call.state === 'active' && (
                <>
                  <button
                    type="button"
                    class={`call-btn ${call.muted ? 'muted-on' : ''}`}
                    onClick={onToggleMute}
                    title={call.muted ? 'Unmute microphone' : 'Mute microphone'}
                    aria-label={call.muted ? 'Unmute microphone' : 'Mute microphone'}
                  >
                    {call.muted ? <MicOff size={20} /> : <Mic size={20} />}
                  </button>
                  {sharing ? (
                    <button
                      type="button"
                      class="call-btn muted-on"
                      onClick={onToggleScreen}
                      title="Stop sharing screen"
                      aria-label="Stop sharing screen"
                    >
                      <ScreenShareOff size={20} />
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        class={`call-btn ${showLocal ? '' : 'muted-on'}`}
                        onClick={onToggleCamera}
                        title={call.cameraOn ? 'Turn camera off' : 'Turn camera on'}
                        aria-label={call.cameraOn ? 'Turn camera off' : 'Turn camera on'}
                      >
                        {showLocal ? <Video size={20} /> : <VideoOff size={20} />}
                      </button>
                      <button
                        type="button"
                        class="call-btn muted-on"
                        onClick={onToggleScreen}
                        title="Share screen"
                        aria-label="Share screen"
                      >
                        <MonitorUp size={20} />
                      </button>
                    </>
                  )}
                </>
              )}
              <button type="button" class="call-btn decline" onClick={onHangup} title="Hang up" aria-label="Hang up">
                <PhoneOff size={20} />
              </button>
            </>
          )}
        </div>
      </div>
    )
  }

  return (
    <div
      class={`call-full ${showVideo ? 'has-video' : ''} ${chrome ? '' : 'chrome-hidden'} call-${call.state} call-${call.direction}`}
      role="dialog"
      aria-live="polite"
    >
      {showVideo &&
        (isConference ? (
          <div class="call-stage call-stage-grid" ref={stageRef} onPointerDown={wake}>
            <div class="call-grid">
              {otherMembers.map((username) => {
                const peer = peers.find((entry) => lower(entry.username) === lower(username))
                const memberProfile = profileFor(username)
                const hasVideo = Boolean(peer?.hasVideo && peer.stream)
                return (
                  <div class={`call-tile ${hasVideo ? 'has-video' : ''}`} key={`member-${username}`}>
                    {hasVideo ? (
                      <video
                        class="call-tile-video"
                        ref={(el) => {
                          if (el && el.srcObject !== peer.stream) el.srcObject = peer.stream
                        }}
                        autoplay
                        playsinline
                        muted
                      />
                    ) : (
                      <div class="call-tile-avatar">
                        <Avatar profile={memberProfile} username={username} size="lg" />
                        <strong>{memberProfile?.display_name || username}</strong>
                        <span class="muted">
                          {peer?.connected ? `@${username}` : peer ? 'Connecting…' : 'Joining…'}
                        </span>
                      </div>
                    )}
                    {hasVideo && <span class="call-tile-label">{memberProfile?.display_name || username}</span>}
                  </div>
                )
              })}
              {pendingNames.map((username) => {
                const memberProfile = profileFor(username)
                return (
                  <div class="call-tile call-tile-ringing" key={`ringing-${username}`}>
                    <div class="call-tile-avatar">
                      <Avatar profile={memberProfile} username={username} size="lg" />
                      <strong>{memberProfile?.display_name || username}</strong>
                      <span class="muted">Ringing…</span>
                    </div>
                  </div>
                )
              })}
              <div class="call-tile call-tile-local">
                {showLocal ? (
                  <video
                    class={`call-tile-video call-tile-local-video ${sharing ? 'is-screen' : ''}`}
                    ref={setLocalVideo}
                    autoplay
                    playsinline
                    muted
                  />
                ) : (
                  <div class="call-tile-avatar">
                    <Avatar profile={profileFor(selfName)} username={selfName} size="lg" />
                    <strong>{profileFor(selfName)?.display_name || selfName || 'You'}</strong>
                    <span class="muted">You</span>
                  </div>
                )}
                {showLocal && <span class="call-tile-label">You</span>}
              </div>
            </div>
          </div>
        ) : (
          <div
            class="call-stage"
            ref={stageRef}
            onPointerDown={onStagePointerDown}
            onPointerMove={onStagePointerMove}
            onPointerUp={onStagePointerUp}
            onPointerCancel={onStagePointerUp}
            onWheel={onStageWheel}
            onDblClick={onStageDoubleClick}
          >
            {remoteHasVideo && (
              <video
                class={`call-video call-remote-video ${localMain ? 'is-pip' : 'is-main'}`}
                ref={setRemoteVideo}
                style={localMain ? undefined : mainStyle}
                autoplay
                playsinline
                muted
              />
            )}
            {showLocal && (
              <video
                class={`call-video call-local-video local ${localMain ? 'is-main' : 'is-pip'} ${sharing ? 'is-screen' : ''} ${canSwap ? 'swappable' : ''}`}
                ref={setLocalVideo}
                style={localMain ? mainStyle : undefined}
                title={canSwap ? 'Tap to swap videos' : undefined}
                autoplay
                playsinline
                muted
              />
            )}
          </div>
        ))}

      <header class="call-full-topbar" onPointerDown={wake}>
        <div class="call-full-person">
          <Avatar profile={profile} username={call.peer} size="lg" />
          <span class="call-person-text">
            <strong>{titleName}</strong>
            <span class="muted">@{call.peer}</span>
            <span class="call-status">{status}</span>
          </span>
        </div>
        <div class="call-topbar-btns">
          {showVideo && (
            <button
              type="button"
              class="call-bar-btn"
              onClick={cycleFit}
              title={`Video size: ${fit.label} (tap to change)`}
              aria-label={`Video size: ${fit.label}`}
            >
              <FitIcon size={20} />
            </button>
          )}
          {canCycle && (
            <button
              type="button"
              class="call-bar-btn"
              onClick={onCycleCamera}
              title="Switch camera"
              aria-label="Switch camera"
            >
              <SwitchCamera size={20} />
            </button>
          )}
          <button
            type="button"
            class={`call-bar-btn ${menuOpen ? 'active' : ''}`}
            onClick={() => setMenuOpen((open) => !open)}
            title="Call members"
            aria-label="Call members"
          >
            <Users size={20} />
          </button>
          <button
            type="button"
            class="call-bar-btn"
            onClick={() => setDismissed(true)}
            title="Minimize call"
            aria-label="Minimize call"
          >
            <ChevronDown size={20} />
          </button>
        </div>
      </header>

      {menuOpen && (
        <aside class="call-members" onPointerDown={(event) => event.stopPropagation()}>
          <div class="call-members-head">
            <strong>In this call</strong>
            <button
              type="button"
              class="call-members-close"
              onClick={() => setMenuOpen(false)}
              title="Close members"
              aria-label="Close members"
            >
              <X size={16} />
            </button>
          </div>
          <ul class="call-members-list">
            {members.map((username) => {
              const isSelf = Boolean(selfName) && lower(username) === lower(selfName)
              const memberProfile = profileFor(username)
              return (
                <li class="call-member" key={`menu-${username}`}>
                  <Avatar profile={memberProfile} username={username} size="sm" />
                  <span class="call-member-text">
                    <strong>{memberProfile?.display_name || username}</strong>
                    <span class="muted">{`@${username}${isSelf ? ' · you' : ''}`}</span>
                  </span>
                  {!isSelf && !isContact(username) && (
                    <button type="button" class="btn ghost small" onClick={() => onAddContact?.(username)}>
                      Add to contacts
                    </button>
                  )}
                  {!isSelf && isContact(username) && <span class="call-member-tag">Contact</span>}
                </li>
              )
            })}
            {pendingNames.map((username) => {
              const memberProfile = profileFor(username)
              return (
                <li class="call-member call-member-ringing" key={`menu-ring-${username}`}>
                  <Avatar profile={memberProfile} username={username} size="sm" />
                  <span class="call-member-text">
                    <strong>{memberProfile?.display_name || username}</strong>
                    <span class="muted">@{username} · Ringing…</span>
                  </span>
                  {!isContact(username) && (
                    <button type="button" class="btn ghost small" onClick={() => onAddContact?.(username)}>
                      Add to contacts
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
          <div class="call-members-foot">
            {!pickerOpen ? (
              <button type="button" class="btn" onClick={openPicker}>
                <UserPlus size={16} />
                Add someone
              </button>
            ) : (
              <div class="call-picker">
                <div class="call-picker-head">
                  <input
                    type="text"
                    class="input"
                    placeholder="Search people who authorized you"
                    value={candidateQuery}
                    onInput={(event) => setCandidateQuery(event.currentTarget.value)}
                  />
                  <button
                    type="button"
                    class="btn ghost small"
                    onClick={() => {
                      setPickerOpen(false)
                      setCandidates(null)
                      setCandidateQuery('')
                    }}
                  >
                    Cancel
                  </button>
                </div>
                {candidates === null ? (
                  <p class="muted call-picker-note">Loading…</p>
                ) : availableCandidates.length === 0 ? (
                  <p class="muted call-picker-note">
                    {candidates.length === 0
                      ? 'Nobody has authorized you yet.'
                      : 'Everyone here is already in the call.'}
                  </p>
                ) : (
                  <ul class="call-picker-list">
                    {availableCandidates.map((username) => {
                      const candidateProfile = profileFor(username)
                      return (
                        <li key={`cand-${username}`}>
                          <button
                            type="button"
                            class="call-picker-person"
                            disabled={Boolean(inviting)}
                            onClick={() => handleInvite(username)}
                          >
                            <Avatar profile={candidateProfile} username={username} size="sm" />
                            <span class="call-member-text">
                              <strong>{candidateProfile?.display_name || username}</strong>
                              <span class="muted">@{username}</span>
                            </span>
                            <span class="call-picker-add">{inviting === username ? 'Adding…' : 'Add'}</span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            )}
          </div>
        </aside>
      )}

      {chrome && view.scale > 1.01 && (
        <button
          type="button"
          class="call-zoom-pill"
          onClick={resetZoom}
          title="Reset zoom"
          aria-label="Reset zoom"
        >
          <ZoomOut size={14} />
          {view.scale.toFixed(1)}×
        </button>
      )}

      <footer class="call-full-bottombar" onPointerDown={wake}>
        <div class="call-full-actions">
          {incomingRinging ? (
            <>
              <button type="button" class="call-action decline" onClick={onDecline}>
                <span class="call-action-icon">
                  <PhoneOff size={26} />
                </span>
                <span class="call-action-label">Decline</span>
              </button>
              <button type="button" class="call-action accept" onClick={onAccept}>
                <span class="call-action-icon">
                  <Phone size={26} />
                </span>
                <span class="call-action-label">Accept</span>
              </button>
              <button type="button" class="call-action ignore" onClick={onIgnore}>
                <span class="call-action-icon">
                  <BellOff size={26} />
                </span>
                <span class="call-action-label">Sicnorp</span>
              </button>
            </>
          ) : call.state === 'active' ? (
            <>
              <button
                type="button"
                class={`call-action ${call.muted ? 'muted-on' : ''}`}
                onClick={onToggleMute}
              >
                <span class="call-action-icon">
                  {call.muted ? <MicOff size={26} /> : <Mic size={26} />}
                </span>
                <span class="call-action-label">{call.muted ? 'Unmute' : 'Mute'}</span>
              </button>
              {sharing ? (
                <button type="button" class="call-action" onClick={onToggleScreen}>
                  <span class="call-action-icon">
                    <ScreenShareOff size={26} />
                  </span>
                  <span class="call-action-label">Stop share</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    class={`call-action ${showLocal ? '' : 'muted-on'}`}
                    onClick={onToggleCamera}
                  >
                    <span class="call-action-icon">
                      {showLocal ? <Video size={26} /> : <VideoOff size={26} />}
                    </span>
                    <span class="call-action-label">{cameraLabel}</span>
                  </button>
                  <button type="button" class="call-action muted-on" onClick={onToggleScreen}>
                    <span class="call-action-icon">
                      <MonitorUp size={26} />
                    </span>
                    <span class="call-action-label">Share</span>
                  </button>
                </>
              )}
              <button type="button" class="call-action decline" onClick={onHangup}>
                <span class="call-action-icon">
                  <PhoneOff size={26} />
                </span>
                <span class="call-action-label">End</span>
              </button>
            </>
          ) : (
            <button type="button" class="call-action decline" onClick={onHangup}>
              <span class="call-action-icon">
                <PhoneOff size={26} />
              </span>
              <span class="call-action-label">Cancel</span>
            </button>
          )}
        </div>
      </footer>
    </div>
  )
}
