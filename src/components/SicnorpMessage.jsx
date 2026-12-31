import { useEffect, useRef, useState } from 'preact/hooks'
import { Mic, Square, Trash2 } from 'lucide-preact'
import {
  AUTO_SICNORP_SECONDS,
  SICNORP_MAX_SECONDS,
  clearSicnorp,
  loadSettings,
  loadSicnorp,
  saveSettings,
  saveSicnorp,
} from '../storage.js'

const CLIP_TYPES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm']

function pickClipType() {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return ''
  return CLIP_TYPES.find((type) => MediaRecorder.isTypeSupported(type)) || ''
}

function readClip(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error || new Error('Could not read the recording.'))
    reader.readAsDataURL(blob)
  })
}

export default function SicnorpMessage({ toast }) {
  const [clip, setClip] = useState(() => loadSicnorp())
  const [auto, setAuto] = useState(() => loadSettings().sicnorpAuto)
  const [recording, setRecording] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const recorderRef = useRef(null)
  const streamRef = useRef(null)
  const chunksRef = useRef([])
  const timerRef = useRef(null)

  function stopTimer() {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
  }

  function stopTracks() {
    const stream = streamRef.current
    streamRef.current = null
    if (stream) for (const track of stream.getTracks()) track.stop()
  }

  function stopRecorder() {
    stopTimer()
    const recorder = recorderRef.current
    if (recorder && recorder.state !== 'inactive') recorder.stop()
  }

  useEffect(() => {
    return () => {
      stopTimer()
      const recorder = recorderRef.current
      recorderRef.current = null
      if (recorder) {
        recorder.onstop = null
        if (recorder.state !== 'inactive') recorder.stop()
      }
      stopTracks()
    }
  }, [])

  async function startRecording() {
    if (recording) return
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast('This browser cannot record audio.', 'error')
      return
    }

    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (err) {
      toast(
        err?.name === 'NotAllowedError'
          ? 'Microphone access was denied. Allow it and try again.'
          : 'Could not reach the microphone.',
        'error',
      )
      return
    }

    const mimeType = pickClipType()
    let recorder
    try {
      recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: 32000,
      })
    } catch {
      recorder = new MediaRecorder(stream)
    }

    chunksRef.current = []
    streamRef.current = stream
    recorderRef.current = recorder

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size) chunksRef.current.push(event.data)
    }
    recorder.onstop = async () => {
      stopTracks()
      stopTimer()
      recorderRef.current = null
      setRecording(false)
      setElapsed(0)
      const chunks = chunksRef.current
      chunksRef.current = []
      if (!chunks.length) return
      try {
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' })
        const dataUrl = await readClip(blob)
        if (!saveSicnorp(dataUrl)) {
          toast('Could not save the recording on this device (storage is full).', 'error')
          return
        }
        setClip(dataUrl)
        toast('Sicnorp message saved.', 'good')
      } catch {
        toast('Could not save the recording.', 'error')
      }
    }

    const startedAt = Date.now()
    recorder.start()
    setRecording(true)
    setElapsed(0)
    timerRef.current = setInterval(() => {
      const seconds = (Date.now() - startedAt) / 1000
      setElapsed(Math.min(seconds, SICNORP_MAX_SECONDS))
      if (seconds >= SICNORP_MAX_SECONDS) stopRecorder()
    }, 100)
  }

  function toggleAuto(value) {
    setAuto(saveSettings({ ...loadSettings(), sicnorpAuto: value }).sicnorpAuto)
    toast(
      value
        ? `Auto Sicnorp is on: incoming calls get Sicnorped after ${AUTO_SICNORP_SECONDS} seconds.`
        : 'Auto Sicnorp is off.',
      'info',
    )
  }

  function removeClip() {
    stopTimer()
    clearSicnorp()
    setClip('')
    toast('Sicnorp message removed.', 'info')
  }

  const left = Math.max(0, Math.ceil(SICNORP_MAX_SECONDS - elapsed))

  return (
    <div class="card">
      <h2>Sicnorp message</h2>
      <p class="hint">
        What the caller hears when you press Sicnorp on an incoming call: the call connects just long
        enough to play this clip, then drops. Up to {SICNORP_MAX_SECONDS} seconds, saved on this device.
      </p>
      {clip ? (
        <audio class="sicnorp-clip" controls preload="metadata" src={clip} />
      ) : (
        <p class="hint">Nothing recorded yet, so Sicnorp just hides the call for now.</p>
      )}
      <div class="row-actions">
        {recording ? (
          <button type="button" class="btn danger-on" onClick={stopRecorder}>
            <Square size={16} />
            Stop ({left}s left)
          </button>
        ) : (
          <button type="button" class="btn" onClick={startRecording}>
            <Mic size={16} />
            {clip ? 'Record again' : 'Record'}
          </button>
        )}
        {clip && !recording && (
          <button type="button" class="btn ghost" onClick={removeClip}>
            <Trash2 size={16} />
            Remove
          </button>
        )}
      </div>
      {recording && <p class="sicnorp-recording">Recording… {elapsed.toFixed(1)}s</p>}
      <label class="switch sicnorp-auto">
        <input type="checkbox" checked={auto} onChange={(event) => toggleAuto(event.currentTarget.checked)} />
        <span class="switch-track" aria-hidden="true" />
        <span class="switch-text">
          <strong>Auto Sicnorp</strong>
          <span>
            Play this message on incoming calls automatically after {AUTO_SICNORP_SECONDS} seconds of ringing,
            then hang up. Without a recording it just hides the call. Saved on this device.
          </span>
        </span>
      </label>
    </div>
  )
}
