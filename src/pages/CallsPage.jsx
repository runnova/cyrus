import Avatar from '../components/Avatar.jsx'
import { formatDuration, formatWhen } from '../format.js'
import { PhoneIncoming, PhoneOutgoing, Trash2 } from 'lucide-preact'

function outcomeText(entry) {
  if (entry.outcome === 'ended') {
    return entry.duration > 0 ? `Call ended · ${formatDuration(entry.duration)}` : 'Call ended'
  }
  if (entry.outcome === 'cancelled') return 'Cancelled'
  if (entry.outcome === 'rejected') return 'Declined'
  if (entry.outcome === 'missed') return 'Missed'
  if (entry.outcome === 'failed') return 'Failed'
  return 'Call'
}

export default function CallsPage({ call, callLog, profiles, onClear }) {
  return (
    <section class="page">
      <header class="page-head">
        <div>
          <h1>Calls</h1>
          <p class="muted">
            Voice calls run peer to peer over WebRTC; the Cyrus server only passes the signaling.
          </p>
        </div>
        <div class="head-actions">
          <button class="btn ghost" type="button" onClick={onClear} disabled={!callLog.length}>
            <Trash2 size={16} />
            Clear history
          </button>
        </div>
      </header>

      {call && (
        <div class="live-note">
          <span class="live-dot" />
          A call with <strong>@{call.peer}</strong> is happening right now. Use the call card in the corner.
        </div>
      )}

      {callLog.length === 0 ? (
        <div class="empty">
          <h2>No calls yet</h2>
          <p class="muted">
            Start a call from a contact card. Both sides need a microphone and the other person needs you
            on their authorized list.
          </p>
        </div>
      ) : (
        <ul class="call-list">
          {callLog.map((entry, index) => {
            const profile = profiles[String(entry.peer).toLowerCase()]
            const Icon = entry.direction === 'incoming' ? PhoneIncoming : PhoneOutgoing
            return (
              <li class="call-row" key={`${entry.id}-${entry.at}-${index}`}>
                <span class={`call-dir call-dir-${entry.direction}`}>
                  <Icon size={16} />
                </span>
                <Avatar profile={profile} username={entry.peer} size="sm" />
                <div class="call-row-main">
                  <strong>{profile?.display_name || entry.peer}</strong>
                  <span class="handle">@{entry.peer}</span>
                </div>
                <span class="call-outcome">{outcomeText(entry)}</span>
                <span class="call-time muted">{formatWhen(entry.at)}</span>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
