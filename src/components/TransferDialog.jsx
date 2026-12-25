import { useEffect, useState } from 'preact/hooks'
import { ChevronDown, ChevronUp, X } from 'lucide-preact'
import TransferCard from './TransferCard.jsx'
import { formatSize } from '../transfer/format.js'

function pillSummary(snapshot) {
  if (!snapshot.session && snapshot.incoming) {
    return snapshot.incoming.accepting ? 'Connecting…' : 'Wants to send files'
  }
  if (!snapshot.session && snapshot.resume) {
    return snapshot.resume.reconnecting ? 'Reconnecting…' : 'Transfer interrupted'
  }
  const session = snapshot.session
  const t = snapshot.out?.status === 'sending' ? snapshot.out : snapshot.in?.status !== 'done' ? snapshot.in : snapshot.out
  if (!session) return ''
  if (!t) {
    if (session.state === 'connected') return 'Connected'
    if (session.state === 'waiting') return 'Waiting for them to accept'
    return session.state === 'reconnecting' ? 'Reconnecting…' : 'Connecting…'
  }
  const value = t === snapshot.out ? t.acked : t.received
  const percent = t.size ? Math.min(100, Math.round((value / t.size) * 100)) : 0
  if (t.status === 'done') return `${t.name} · done`
  if (t.status === 'offered') return `${t.name} · waiting for you`
  if (t.status === 'waiting') return `${t.name} · waiting for them`
  if (t.paused) return `${t.name} · paused ${percent}%`
  return `${t.name} · ${percent}% of ${formatSize(t.size)}`
}

export default function TransferDialog(props) {
  const { snapshot, onClose } = props
  const [minimized, setMinimized] = useState(false)
  const active = Boolean(snapshot.session || snapshot.incoming || snapshot.resume)
  const sessionId = snapshot.session?.id || snapshot.incoming?.id || snapshot.resume?.peer || null

  useEffect(() => {
    setMinimized(false)
  }, [sessionId])

  if (!active) return null

  if (minimized) {
    return (
      <div class="transfer-dialog transfer-pill" role="dialog" aria-label="File transfer">
        <button
          type="button"
          class="transfer-pill-main"
          onClick={() => setMinimized(false)}
          title="Open transfer dialog"
          aria-label="Open transfer dialog"
        >
          <span class="xfer-ellipsis">
            <strong>{snapshot.session?.peer || snapshot.incoming?.peer || snapshot.resume?.peer}</strong>
          </span>
          <span class="muted xfer-ellipsis">{pillSummary(snapshot)}</span>
        </button>
        <button
          type="button"
          class="btn ghost small icon-only"
          onClick={() => setMinimized(false)}
          title="Open transfer dialog"
          aria-label="Open transfer dialog"
        >
          <ChevronUp size={16} />
        </button>
      </div>
    )
  }

  return (
    <div class="transfer-dialog" role="dialog" aria-label="File transfer">
      <div class="transfer-dialog-head">
        <strong>File transfer</strong>
        <div class="transfer-dialog-btns">
          <button
            type="button"
            class="btn ghost small icon-only"
            onClick={() => setMinimized(true)}
            title="Minimize"
            aria-label="Minimize transfer dialog"
          >
            <ChevronDown size={16} />
          </button>
          <button
            type="button"
            class="btn ghost small icon-only"
            onClick={onClose}
            title={snapshot.session ? 'End transfer session' : 'Dismiss'}
            aria-label="Close transfer dialog"
          >
            <X size={16} />
          </button>
        </div>
      </div>
      <div class="transfer-dialog-body">
        <TransferCard {...props} />
      </div>
    </div>
  )
}
