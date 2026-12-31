import { useCallback, useEffect, useState } from 'preact/hooks'
import Avatar from './Avatar.jsx'
import { formatDuration } from '../format.js'
import {
  BellOff,
  ChevronDown,
  MonitorUp,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  ScreenShareOff,
  SwitchCamera,
  Video,
  VideoOff,
} from 'lucide-preact'

export default function CallOverlay({
  call,
  profile,
  onAccept,
  onDecline,
  onIgnore,
  onHangup,
  onToggleMute,
  onToggleCamera,
  onToggleScreen,
  onCycleCamera,
}) {
  const [now, setNow] = useState(Date.now())
  const [dismissed, setDismissed] = useState(false)

  const remoteStream = call?.remoteStream || null
  const localStream = call?.localStream || null
  const remoteHasVideo = Boolean(
    call?.peerVideo !== false &&
      remoteStream?.getVideoTracks?.().some((track) => track.readyState === 'live' && !track.muted),
  )
  const showLocal = Boolean(
    localStream?.getVideoTracks?.().some((track) => track.readyState === 'live' && track.enabled),
  )
  const sharing = Boolean(call?.screenOn)
  const showVideo = remoteHasVideo || showLocal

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

  if (!call || call.ignored) return null

  const name = (profile && profile.display_name) || call.peer
  const incomingRinging = call.direction === 'incoming' && call.state === 'ringing'
  const cameraLabel = call.cameraOn ? 'Camera off' : 'Camera on'
  const canCycle = call.state === 'active' && !sharing && Boolean(onCycleCamera)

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
            <strong>{name}</strong>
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
      class={`call-full ${showVideo ? 'has-video' : ''} call-${call.state} call-${call.direction}`}
      role="dialog"
      aria-live="polite"
    >
      {remoteHasVideo && (
        <video class="call-remote-video" ref={setRemoteVideo} autoplay playsinline muted />
      )}

      <header class="call-full-topbar">
        <div class="call-full-person">
          <Avatar profile={profile} username={call.peer} size="lg" />
          <span class="call-person-text">
            <strong>{name}</strong>
            <span class="muted">@{call.peer}</span>
            <span class="call-status">{status}</span>
          </span>
        </div>
        <div class="call-topbar-btns">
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
            class="call-bar-btn"
            onClick={() => setDismissed(true)}
            title="Minimize call"
            aria-label="Minimize call"
          >
            <ChevronDown size={20} />
          </button>
        </div>
      </header>

      {showLocal && (
        <video class={`call-local-video ${sharing ? 'is-screen' : ''}`} ref={setLocalVideo} autoplay playsinline muted />
      )}

      <footer class="call-full-bottombar">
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
