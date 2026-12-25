import { Fragment } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import {
  Check,
  Download,
  FileText,
  Pause,
  Play,
  Upload,
  X,
} from 'lucide-preact'
import { formatEta, formatRate, formatSize, rollingRate } from '../transfer/format.js'

const STATE_LABEL = {
  waiting: 'Waiting for the other side to accept',
  negotiating: 'Connecting',
  connected: 'Connected',
  reconnecting: 'Reconnecting',
  closed: 'Closed',
  failed: 'Connection failed',
}

function stateTone(state) {
  if (state === 'connected') return 'on'
  if (state === 'waiting' || state === 'negotiating' || state === 'reconnecting') return 'warn'
  return 'off'
}

function SpeedChart({ samples, now }) {
  const graphSamples = samples.filter((sample) => sample.at >= now - 60000)
  const graphRates = graphSamples.slice(1).map((sample, index) => {
    const previous = graphSamples[index]
    const elapsed = sample.at - previous.at
    return elapsed > 0 ? Math.max(0, ((sample.bytes - previous.bytes) * 1000) / elapsed) : 0
  })
  const graphMax = Math.max(0, ...graphRates)
  const graphScale = Math.max(1, graphMax)
  const graphCoords = graphRates.map((rate, index) => {
    const sample = graphSamples[index + 1]
    const x = ((sample.at - (now - 60000)) / 60000) * 300
    const y = 66 - (rate / graphScale) * 58
    return [x, y]
  })
  const graphPoints = graphCoords.map(([x, y]) => `${x},${y}`).join(' ')
  const areaPoints = graphCoords.length
    ? `${graphCoords[0][0]},66 ${graphPoints} ${graphCoords[graphCoords.length - 1][0]},66`
    : ''

  return (
    <div class="xfer-chart">
      <div class="xfer-chart-head">
        <span class="muted">Speed over the last minute</span>
        <span class="muted">Peak {formatRate(graphMax)}</span>
      </div>
      <svg
        viewBox="0 0 300 72"
        preserveAspectRatio="none"
        role="img"
        aria-label="Transfer speed graph"
        class="xfer-graph"
      >
        <path
          class="xfer-graph-grid"
          vector-effect="non-scaling-stroke"
          d="M0 8H300M0 22.5H300M0 37H300M0 51.5H300M0 66H300M50 0V72M100 0V72M150 0V72M200 0V72M250 0V72"
        />
        {areaPoints && <polygon points={areaPoints} class="xfer-graph-area" />}
        {graphPoints && (
          <polyline
            points={graphPoints}
            class="xfer-graph-line"
            vector-effect="non-scaling-stroke"
          />
        )}
      </svg>
    </div>
  )
}

function TransferSection({ t, dir, peer, onSave, onToggle, onCancel, onDownloadPending }) {
  const out = dir === 'out'
  const value = out ? t.acked : t.received
  const [now, setNow] = useState(() => Date.now())
  const valueRef = useRef(value)
  const samplesRef = useRef([{ at: Date.now(), bytes: value }])
  valueRef.current = value

  useEffect(() => {
    if (t.paused || t.peerPaused || t.status === 'done') return undefined
    const timer = setInterval(() => {
      const at = Date.now()
      const samples = samplesRef.current
      samples.push({ at, bytes: valueRef.current })
      while (samples.length > 2 && samples[1].at < at - 300000) samples.shift()
      setNow(at)
    }, 1000)
    return () => clearInterval(timer)
  }, [t.paused, t.peerPaused, t.status])

  const samples = samplesRef.current
  const rates = [
    { label: '5 seconds', value: rollingRate(samples, now, 5000) },
    { label: '20 seconds', value: rollingRate(samples, now, 20000) },
    { label: '1 minute', value: rollingRate(samples, now, 60000) },
    { label: '5 minutes', value: rollingRate(samples, now, 300000) },
  ]
  const remaining = Math.max(0, (t.size || 0) - value)
  const etaRate = rates[1].value || rates[0].value
  const eta =
    t.status === 'done'
      ? 'Complete'
      : t.paused || t.peerPaused
        ? 'Paused'
        : etaRate > 0
          ? formatEta(remaining / etaRate)
          : 'Calculating…'

  const label =
    t.status === 'done'
      ? 'Complete'
      : t.status === 'offered'
        ? 'Choose where to save this file'
        : t.status === 'waiting'
          ? 'Waiting for the receiver to accept'
          : t.paused
            ? 'Paused'
            : t.peerPaused
              ? `Paused by ${out ? 'receiver' : 'sender'}`
              : out
                ? 'Sending'
                : 'Receiving'

  const percent = t.size
    ? Math.min(100, Math.round((value / t.size) * 100))
    : t.status === 'done'
      ? 100
      : 0

  return (
    <section class="xfer-section">
      <h3 class="xfer-subtitle">{out ? `Sending to ${peer}` : `Receiving from ${peer}`}</h3>

      <div class="xfer-file">
        <FileText size={18} />
        <span class="xfer-ellipsis">{t.name}</span>
      </div>

      <div>
        <div
          class="xfer-progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-label={`${t.name} progress`}
        >
          <div class="xfer-progress-fill" style={{ width: `${percent}%` }} />
        </div>
        <div class="xfer-meta">
          <span class="muted">{label}</span>
          <span class="muted">
            {formatSize(value)} of {formatSize(t.size)} ({percent}%)
          </span>
        </div>
      </div>

      <dl class="xfer-details">
        <dt class="muted">Time remaining</dt>
        <dd>{eta}</dd>
        {rates.map((rate) => (
          <Fragment key={rate.label}>
            <dt class="muted">Speed, last {rate.label}</dt>
            <dd>{formatRate(rate.value)}</dd>
          </Fragment>
        ))}
      </dl>

      <SpeedChart samples={samples} now={now} />

      <div class="xfer-actions">
        {t.status === 'offered' && (
          <button type="button" class="btn primary small" onClick={onSave}>
            <Download size={15} />
            Save as…
          </button>
        )}
        {t.status === (out ? 'sending' : 'receiving') && (
          <button type="button" class="btn small" onClick={() => onToggle(dir)}>
            {t.paused ? <Play size={15} /> : <Pause size={15} />}
            {t.paused ? 'Resume' : 'Pause'}
          </button>
        )}
        {t.status !== 'done' && (
          <button type="button" class="btn ghost small" onClick={() => onCancel(dir)}>
            {t.status === 'offered' ? 'Decline' : 'Cancel'}
          </button>
        )}
        {t.status === 'done' && t.url && (
          <a class="btn primary small" href={t.url} download={t.name}>
            <Download size={15} />
            Download file
          </a>
        )}
        {t.status === 'done' && t.pendingPath && (
          <button
            type="button"
            class="btn primary small"
            onClick={() => onDownloadPending({ path: t.pendingPath, name: t.name })}
          >
            <Download size={15} />
            Download file
          </button>
        )}
        {t.status === 'done' && !t.url && !t.pendingPath && (
          <span class="tag tag-good">Saved</span>
        )}
      </div>
    </section>
  )
}

export default function TransferCard({
  snapshot,
  inline = false,
  onSave,
  onToggle,
  onCancel,
  onAcceptIncoming,
  onDeclineIncoming,
  onAddFiles,
  onClose,
  onDownloadPending,
  onResume,
  onDiscardResume,
}) {
  const [dragOver, setDragOver] = useState(false)
  const fileRef = useRef(null)
  const session = snapshot.session
  const incoming = snapshot.incoming
  const connected = session?.state === 'connected'
  const resume = snapshot.resume
  let resumeSummary = ''
  if (resume) {
    const t = resume.out || resume.in
    const value = resume.out ? resume.out.acked : resume.in ? resume.in.received : 0
    const percent = t?.size ? Math.min(100, Math.round((value / t.size) * 100)) : 0
    const state = resume.reconnecting
      ? 'Reconnecting…'
      : resume.out
        ? 'Transfer interrupted'
        : `Waiting for ${resume.peer} to pick the transfer back up`
    resumeSummary = t ? `${state} · ${t.name} · ${percent}%` : state
  }

  function pickFiles(event) {
    // copy before clearing: input.value = '' empties the live FileList in chrome
    const files = Array.from(event.currentTarget.files || [])
    event.currentTarget.value = ''
    if (files.length) onAddFiles?.(files)
  }

  function onDrop(event) {
    if (!session) return
    event.preventDefault()
    setDragOver(false)
    const files = event.dataTransfer?.files
    if (files && files.length) onAddFiles?.(files)
  }

  return (
    <div
      class={`xfer-card ${inline ? 'inline' : ''}`}
      onDragOver={(event) => {
        if (!session) return
        event.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setDragOver(false)
      }}
      onDrop={onDrop}
    >
      {snapshot.error && <div class="banner banner-bad">{snapshot.error}</div>}

      {incoming && !session && (
        <div class="xfer-incoming">
          <div class="xfer-incoming-text">
            <strong>{incoming.peer} wants to send you files</strong>
            <span class="muted">
              {incoming.accepting
                ? 'Accepting…'
                : 'Accept to open a direct connection and receive them.'}
            </span>
          </div>
          <div class="xfer-actions">
            <button
              type="button"
              class="btn primary small"
              disabled={incoming.accepting}
              onClick={onAcceptIncoming}
            >
              <Check size={15} />
              Accept
            </button>
            <button
              type="button"
              class="btn ghost small"
              disabled={incoming.accepting}
              onClick={onDeclineIncoming}
            >
              <X size={15} />
              Decline
            </button>
          </div>
        </div>
      )}

      {!session && resume && (
        <div class="xfer-incoming">
          <div class="xfer-incoming-text">
            <strong>{resume.peer}</strong>
            <span class="muted">{resumeSummary}</span>
          </div>
          <div class="xfer-actions">
            {resume.out && (
              <button
                type="button"
                class="btn primary small"
                disabled={resume.reconnecting}
                onClick={onResume}
              >
                <Play size={15} />
                {resume.reconnecting ? 'Reconnecting…' : 'Resume'}
              </button>
            )}
            <button type="button" class="btn ghost small" onClick={onDiscardResume}>
              <X size={15} />
              Discard
            </button>
          </div>
        </div>
      )}

      {session && (
        <div class="xfer-session">
          <div class="xfer-status">
            <span class={`xfer-dot xfer-dot-${stateTone(session.state)}`} />
            <strong>{session.peer}</strong>
            <span class="muted">{STATE_LABEL[session.state] || session.state}</span>
          </div>

          {!snapshot.out && !snapshot.in && (
            <p class="xfer-note muted">
              {session.role === 'host' && session.state === 'waiting'
                ? `Waiting for ${session.peer} to accept the request.`
                : connected
                  ? 'Connected. Add a file to send.'
                  : 'Setting up the connection…'}
            </p>
          )}

          {snapshot.out && (
            <TransferSection
              key={`out-${snapshot.out.name}-${snapshot.out.size}`}
              t={snapshot.out}
              dir="out"
              peer={session.peer}
              onSave={onSave}
              onToggle={onToggle}
              onCancel={onCancel}
              onDownloadPending={onDownloadPending}
            />
          )}
          {snapshot.in && (
            <TransferSection
              key={`in-${snapshot.in.name}-${snapshot.in.size}`}
              t={snapshot.in}
              dir="in"
              peer={session.peer}
              onSave={onSave}
              onToggle={onToggle}
              onCancel={onCancel}
              onDownloadPending={onDownloadPending}
            />
          )}

          {snapshot.queued > 0 && (
            <p class="xfer-note muted">
              {snapshot.queued} more file{snapshot.queued === 1 ? '' : 's'} queued
            </p>
          )}

          <div class={`xfer-drop ${dragOver ? 'is-over' : ''}`}>
            <input ref={fileRef} hidden type="file" multiple onChange={pickFiles} />
            <button
              type="button"
              class="btn ghost small"
              onClick={() => fileRef.current?.click()}
            >
              <Upload size={15} />
              Add files
            </button>
            <span class="muted">or drop them here to queue them</span>
          </div>

          {inline && (
            <div class="xfer-footer">
              <button type="button" class="btn ghost small" onClick={onClose}>
                <X size={15} />
                End session
              </button>
            </div>
          )}
        </div>
      )}

      {snapshot.pending.length > 0 && (
        <div class="xfer-pending">
          <h3 class="xfer-subtitle">Received files</h3>
          <ul class="xfer-pending-list">
            {snapshot.pending.map((file) => (
              <li key={file.path} class="xfer-pending-row">
                <FileText size={16} />
                <span class="xfer-pending-name">{file.name}</span>
                {file.size != null && <span class="muted">{formatSize(file.size)}</span>}
                <button
                  type="button"
                  class="btn small"
                  onClick={() => onDownloadPending?.(file)}
                >
                  <Download size={15} />
                  Download
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
