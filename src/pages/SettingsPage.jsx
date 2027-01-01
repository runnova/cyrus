import { useEffect, useRef, useState } from 'preact/hooks'
import { loadSettings, saveSettings, VIDEO_QUALITIES } from '../storage.js'
import { audioConstraints, canPickSpeaker, createMeter, listDevices, videoConstraints } from '../media.js'
import { attachNoiseGate } from '../noisegate.js'
import { playPreview, refreshSpeaker, stopAll, unlockSounds } from '../sounds.js'
import { enablePush, disablePush, pushPermission, pushSupported } from '../push.js'
import SicnorpMessage from '../components/SicnorpMessage.jsx'
import { Camera, Mic, Square, Volume2 } from 'lucide-preact'

const EMPTY_DEVICES = { mics: [], speakers: [], cameras: [] }

function deviceOptions(list) {
  return list.length ? list : []
}

export default function SettingsPage({ api, toast }) {
  const [settings, setSettings] = useState(() => loadSettings())
  const [devices, setDevices] = useState(EMPTY_DEVICES)
  const [micTesting, setMicTesting] = useState(false)
  const [camTesting, setCamTesting] = useState(false)
  const [notifications, setNotifications] = useState(() => loadSettings().notifications)
  const [permission, setPermission] = useState(() => pushPermission())

  const meterFillRef = useRef(null)
  const meterStateRef = useRef({ meter: null, gate: null, stream: null, raf: 0, peak: 0 })
  const camVideoRef = useRef(null)
  const camStreamRef = useRef(null)
  const settingsRef = useRef(settings)
  settingsRef.current = settings

  async function refreshDevices() {
    const found = await listDevices()
    setDevices(found)
  }

  useEffect(() => {
    refreshDevices()
    const supported = navigator.mediaDevices && navigator.mediaDevices.addEventListener
    if (supported) navigator.mediaDevices.addEventListener('devicechange', refreshDevices)
    return () => {
      if (supported) navigator.mediaDevices.removeEventListener('devicechange', refreshDevices)
      stopMicTest()
      stopCamTest()
    }
  }, [])

  useEffect(() => {
    const video = camVideoRef.current
    if (camTesting && video && camStreamRef.current) {
      video.srcObject = camStreamRef.current
      const started = video.play && video.play()
      if (started && started.catch) started.catch(() => {})
    }
  }, [camTesting])

  function update(patch) {
    const next = saveSettings({ ...loadSettings(), ...patch })
    setSettings(next)
    return next
  }

  function setDevice(field, value, after) {
    update({ [field]: value })
    if (after) after()
  }

  // ---------- audio test meter ----------
  function stopMeterNodes() {
    const state = meterStateRef.current
    if (state.raf) cancelAnimationFrame(state.raf)
    if (state.meter) {
      try {
        state.meter.stop()
      } catch {
      }
    }
    if (state.gate) {
      try {
        state.gate.dispose()
      } catch {
      }
    }
    if (state.stream) {
      for (const track of state.stream.getTracks()) track.stop()
    }
    meterStateRef.current = { meter: null, gate: null, stream: null, raf: 0, peak: 0 }
    if (meterFillRef.current) meterFillRef.current.style.width = '0%'
  }

  function stopMicTest() {
    stopMeterNodes()
    setMicTesting(false)
  }

  async function startMicTest() {
    stopMeterNodes()
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('This browser has no microphone access.', 'error')
      return
    }
    const prefs = loadSettings()
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(prefs) })
    } catch (err) {
      toast(
        err?.name === 'NotAllowedError'
          ? 'Microphone access was denied. Allow it and try again.'
          : err?.name === 'NotFoundError'
            ? 'No microphone was found on this device.'
            : err?.message || 'Could not open the microphone.',
        'error',
      )
      return
    }
    const state = meterStateRef.current
    state.stream = stream
    let metered = stream
    if (prefs.noiseCancel !== false) {
      try {
        const gate = attachNoiseGate(stream, prefs.noiseAmount)
        if (gate) {
          state.gate = gate
          metered = new MediaStream([gate.track])
        }
      } catch {
      }
    }
    const meter = await createMeter(metered)
    state.meter = meter
    setMicTesting(true)
    refreshDevices()
    const tick = () => {
      const value = meter.level()
      state.peak = Math.max(value, state.peak * 0.9)
      if (meterFillRef.current) {
        const percent = Math.round(state.peak * 100)
        meterFillRef.current.style.width = `${percent}%`
        meterFillRef.current.setAttribute('aria-valuenow', String(percent))
      }
      state.raf = requestAnimationFrame(tick)
    }
    state.raf = requestAnimationFrame(tick)
  }

  // ---------- camera preview ----------
  function stopCamTest() {
    const stream = camStreamRef.current
    camStreamRef.current = null
    if (stream) {
      for (const track of stream.getTracks()) track.stop()
    }
    if (camVideoRef.current) camVideoRef.current.srcObject = null
    setCamTesting(false)
  }

  async function startCamTest() {
    stopCamTest()
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('This browser has no camera access.', 'error')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(loadSettings()) })
      camStreamRef.current = stream
      setCamTesting(true)
      refreshDevices()
    } catch (err) {
      toast(
        err?.name === 'NotAllowedError'
          ? 'Camera access was denied. Allow it and try again.'
          : err?.name === 'NotFoundError'
            ? 'No camera was found on this device.'
            : err?.message || 'Could not open the camera.',
        'error',
      )
    }
  }

  // ---------- the older call switches ----------
  function toggleSounds(value) {
    if (value) {
      unlockSounds()
      update({ sounds: true })
      playPreview('notify')
      return
    }
    stopAll()
    update({ sounds: false })
  }

  function toggleForceTurn(value) {
    update({ forceTurn: value })
    toast(
      value
        ? 'Calls and transfers will always go through TURN.'
        : 'Calls and transfers can connect directly again.',
      'info',
    )
  }

  async function toggleNotifications(value) {
    if (value) {
      if (!pushSupported()) {
        toast('This browser cannot show notifications.', 'error')
        return
      }
      if (pushPermission() === 'denied') {
        setPermission('denied')
        toast('Notifications are blocked for this site. Allow them in your browser settings first.', 'error')
        return
      }
      try {
        await enablePush(api)
      } catch (err) {
        setPermission(pushPermission())
        toast(err?.message || 'Could not turn on call notifications.', 'error')
        return
      }
      update({ notifications: true })
      setNotifications(true)
      setPermission(pushPermission())
      toast('Call notifications are on for this device.', 'info')
      return
    }
    try {
      await disablePush(api)
    } catch {
    }
    update({ notifications: false })
    setNotifications(false)
    toast('Call notifications are off.', 'info')
  }

  function pickSpeaker(value) {
    update({ speakerId: value })
    refreshSpeaker()
    playPreview('notify')
  }

  function withDevice(list, current) {
    const options = deviceOptions(list)
    if (current && !options.some((device) => device.id === current)) {
      return [{ id: current, label: 'Unavailable device' }, ...options]
    }
    return options
  }

  const noiseOn = settings.noiseCancel !== false
  const speakerSupported = canPickSpeaker()

  return (
    <section class="page settings-page">
      <div class="card">
        <h2>Audio</h2>
        <div class="settings-grid">
          <label class="field">
            <span>Microphone</span>
            <select
              value={settings.micId}
              onChange={(event) => setDevice('micId', event.currentTarget.value, micTesting ? startMicTest : null)}
            >
              <option value="">Default</option>
              {withDevice(devices.mics, settings.micId).map((device) => (
                <option key={device.id} value={device.id}>
                  {device.label}
                </option>
              ))}
            </select>
          </label>
          <label class="field">
            <span>Speaker</span>
            <select
              value={settings.speakerId}
              disabled={!speakerSupported}
              onChange={(event) => pickSpeaker(event.currentTarget.value)}
            >
              <option value="">Default</option>
              {withDevice(devices.speakers, settings.speakerId).map((device) => (
                <option key={device.id} value={device.id}>
                  {device.label}
                </option>
              ))}
            </select>
            {!speakerSupported && <em class="settings-note">This browser cannot pick an output device.</em>}
          </label>
        </div>

        <label class="switch settings-switch">
          <input
            type="checkbox"
            checked={noiseOn}
            onChange={(event) => update({ noiseCancel: event.currentTarget.checked })}
          />
          <span class="switch-track" aria-hidden="true" />
          <span class="switch-text">
            <strong>Noise cancellation</strong>
            <span>
              Runs your microphone through the browser's suppression plus a gate that pulls
              down background noise. Applies to your next call.
            </span>
          </span>
        </label>

        <div class="field settings-range">
          <span>Noise cancellation amount</span>
          <div class="range-row">
            <input
              type="range"
              min="0"
              max="100"
              step="5"
              value={settings.noiseAmount}
              disabled={!noiseOn}
              onInput={(event) => {
                const amount = Number(event.currentTarget.value)
                update({ noiseAmount: amount })
                const gate = meterStateRef.current.gate
                if (gate && gate.setAmount) gate.setAmount(amount)
              }}
              aria-label="Noise cancellation amount"
            />
            <span class="range-value">{settings.noiseAmount}%</span>
          </div>
        </div>

        <div class="settings-test">
          <button
            type="button"
            class={`btn small ${micTesting ? 'danger-on' : 'ghost'}`}
            onClick={() => (micTesting ? stopMicTest() : startMicTest())}
          >
            {micTesting ? <Square size={15} /> : <Mic size={15} />}
            {micTesting ? 'Stop microphone test' : 'Test microphone'}
          </button>
          <button type="button" class="btn ghost small" onClick={() => playPreview('notify')}>
            <Volume2 size={15} />
            Test speaker
          </button>
        </div>

        <div class="meter" aria-hidden="true">
          <div class="meter-fill" ref={meterFillRef} role="meter" aria-label="Microphone level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" />
        </div>
        <p class="hint">
          {micTesting
            ? 'Speak or make some noise. The meter shows what your call sends after cancellation.'
            : 'Start the microphone test to check your input levels.'}{' '}
          Device names appear once you allow microphone or camera access.
        </p>
      </div>

      <div class="card">
        <h2>Video</h2>
        <div class="settings-grid">
          <label class="field">
            <span>Camera</span>
            <select
              value={settings.cameraId}
              onChange={(event) => setDevice('cameraId', event.currentTarget.value, camTesting ? startCamTest : null)}
            >
              <option value="">Default</option>
              {withDevice(devices.cameras, settings.cameraId).map((device) => (
                <option key={device.id} value={device.id}>
                  {device.label}
                </option>
              ))}
            </select>
          </label>
          <label class="field">
            <span>Video quality</span>
            <select
              value={settings.videoQuality}
              onChange={(event) => setDevice('videoQuality', event.currentTarget.value, camTesting ? startCamTest : null)}
            >
              {VIDEO_QUALITIES.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div class="settings-test">
          <button
            type="button"
            class={`btn small ${camTesting ? 'danger-on' : 'ghost'}`}
            onClick={() => (camTesting ? stopCamTest() : startCamTest())}
          >
            {camTesting ? <Square size={15} /> : <Camera size={15} />}
            {camTesting ? 'Stop camera preview' : 'Test camera'}
          </button>
        </div>

        {camTesting && <video class="settings-preview" ref={camVideoRef} autoplay playsinline muted />}
        <p class="hint">Camera and quality are picked fresh for every call. Preview is mirrored.</p>
      </div>

      <div class="card">
        <h2>Connection</h2>
        <label class="switch">
          <input
            type="checkbox"
            checked={settings.forceTurn}
            onChange={(event) => toggleForceTurn(event.currentTarget.checked)}
          />
          <span class="switch-track" aria-hidden="true" />
          <span class="switch-text">
            <strong>Always use TURN</strong>
            <span>
              Send calls and file transfers through the TURN relay only, never a direct connection.
              Applies to the next call or transfer. Saved on this device.
            </span>
          </span>
        </label>
      </div>

      <div class="card">
        <h2>Sounds</h2>
        <label class="switch">
          <input
            type="checkbox"
            checked={settings.sounds !== false}
            onChange={(event) => toggleSounds(event.currentTarget.checked)}
          />
          <span class="switch-track" aria-hidden="true" />
          <span class="switch-text">
            <strong>Call sounds</strong>
            <span>
              Ringtone, ringback and soft clicks for the mic, camera and screen share buttons.
              Saved on this device.
            </span>
          </span>
        </label>
      </div>

      <div class="card">
        <h2>Notifications</h2>
        <label class="switch">
          <input
            type="checkbox"
            checked={notifications}
            disabled={permission === 'unsupported'}
            onChange={(event) => toggleNotifications(event.currentTarget.checked)}
          />
          <span class="switch-track" aria-hidden="true" />
          <span class="switch-text">
            <strong>Call notifications</strong>
            <span>
              {permission === 'unsupported'
                ? 'This browser cannot show notifications.'
                : permission === 'denied'
                  ? 'Notifications are blocked for this site. Allow them in your browser settings, then turn this on again.'
                  : 'Get a system notification when someone calls or sends files, even when Cyrus is closed. Works per device.'}
            </span>
          </span>
        </label>
      </div>

      <SicnorpMessage toast={toast} />
    </section>
  )
}
