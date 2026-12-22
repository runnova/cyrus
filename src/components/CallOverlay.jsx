import { useEffect, useState } from 'preact/hooks'
import Avatar from './Avatar.jsx'
import { formatDuration } from '../format.js'
import { Mic, MicOff, Phone, PhoneOff } from 'lucide-preact'

export default function CallOverlay({ call, profile, onAccept, onDecline, onHangup, onToggleMute }) {
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    if (!call || call.state !== 'active') return undefined
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [call?.state, call?.connectedAt])

  if (!call) return null

  const name = (profile && profile.display_name) || call.peer
  const incomingRinging = call.direction === 'incoming' && call.state === 'ringing'

  let status
  if (call.state === 'ringing') {
    status = call.direction === 'incoming' ? 'Incoming call' : 'Calling…'
  } else if (call.state === 'connecting') {
    status = 'Connecting…'
  } else {
    const elapsed = call.connectedAt
      ? Math.max(0, Math.round((now - call.connectedAt) / 1000))
      : 0
    status = `On call · ${formatDuration(elapsed)}`
  }

  return (
    <div class={`call-overlay call-${call.state} call-${call.direction}`} role="dialog" aria-live="polite">
      <div class="call-person">
        <Avatar profile={profile} username={call.peer} size="lg" />
        <div class="call-person-text">
          <strong>{name}</strong>
          <span class="muted">@{call.peer}</span>
          <span class="call-status">{status}</span>
        </div>
      </div>

      <div class="call-controls">
        {incomingRinging ? (
          <>
            <button type="button" class="call-btn accept" onClick={onAccept} title="Accept call" aria-label="Accept call">
              <Phone size={20} />
            </button>
            <button type="button" class="call-btn decline" onClick={onDecline} title="Decline call" aria-label="Decline call">
              <PhoneOff size={20} />
            </button>
          </>
        ) : (
          <>
            {call.state === 'active' && (
              <button
                type="button"
                class={`call-btn ${call.muted ? 'muted-on' : ''}`}
                onClick={onToggleMute}
                title={call.muted ? 'Unmute microphone' : 'Mute microphone'}
                aria-label={call.muted ? 'Unmute microphone' : 'Mute microphone'}
              >
                {call.muted ? <MicOff size={20} /> : <Mic size={20} />}
              </button>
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
