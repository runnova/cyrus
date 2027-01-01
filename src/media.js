import { loadSettings } from './storage.js'

// getUserMedia audio constraints for the chosen microphone, with noise
// cancellation handed to the browser and the level handled in noisegate.js.
export function audioConstraints(settings = loadSettings()) {
  const audio = {
    echoCancellation: true,
    noiseSuppression: settings.noiseCancel !== false,
    autoGainControl: true,
  }
  if (settings.micId) audio.deviceId = { ideal: settings.micId }
  return audio
}

// getUserMedia video constraints for the chosen camera and quality.
export function videoConstraints(settings = loadSettings()) {
  const height = Number(settings.videoQuality) || 720
  const constraints = {
    width: { ideal: Math.round((height * 16) / 9) },
    height: { ideal: height },
  }
  if (settings.cameraId) constraints.deviceId = { ideal: settings.cameraId }
  else constraints.facingMode = 'user'
  return constraints
}

export function canPickSpeaker() {
  return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype
}

// Route an <audio>/<video> element to the chosen output device when the
// browser supports setSinkId. Silently stays on the default otherwise.
export function applySpeaker(element, settings = loadSettings()) {
  if (!element || typeof element.setSinkId !== 'function') return
  const id = settings.speakerId || ''
  if ((element.sinkId || '') === id) return
  try {
    const result = element.setSinkId(id)
    if (result && typeof result.catch === 'function') result.catch(() => {})
  } catch {
  }
}

export async function listDevices() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
    return { mics: [], speakers: [], cameras: [] }
  }
  let devices = []
  try {
    devices = await navigator.mediaDevices.enumerateDevices()
  } catch {
    devices = []
  }
  const kind = (name) => devices.filter((device) => device.kind === name)
  const label = (device, kindName, index) =>
    device.label || `${kindName} ${index + 1}${device.deviceId === 'default' ? ' (default)' : ''}`
  const mics = kind('audioinput').map((device, index) => ({
    id: device.deviceId,
    label: label(device, 'Microphone', index),
  }))
  const speakers = kind('audiooutput').map((device, index) => ({
    id: device.deviceId,
    label: label(device, 'Speaker', index),
  }))
  const cameras = kind('videoinput').map((device, index) => ({
    id: device.deviceId,
    label: label(device, 'Camera', index),
  }))
  return { mics, speakers, cameras }
}

// Short RMS meter for an arbitrary MediaStream (used by the settings test
// meter). Returns { level(), stop() } where level is 0..1.
export async function createMeter(stream) {
  const tracks = stream ? stream.getAudioTracks() : []
  if (!tracks.length || typeof AudioContext === 'undefined') {
    return { level: () => 0, stop: () => {} }
  }
  const context = new AudioContext()
  try {
    await context.resume()
  } catch {
  }
  const source = context.createMediaStreamSource(stream)
  const analyser = context.createAnalyser()
  analyser.fftSize = 1024
  analyser.smoothingTimeConstant = 0.4
  source.connect(analyser)
  const buffer = new Float32Array(analyser.fftSize)
  return {
    level() {
      analyser.getFloatTimeDomainData(buffer)
      let sum = 0
      for (let index = 0; index < buffer.length; index++) sum += buffer[index] * buffer[index]
      const rms = Math.sqrt(sum / buffer.length)
      // map -60 dB..0 dB to 0..1
      const db = 20 * Math.log10(rms || 1e-8)
      return Math.min(1, Math.max(0, (db + 60) / 60))
    },
    stop() {
      try {
        source.disconnect()
        analyser.disconnect()
      } catch {
      }
      try {
        context.close()
      } catch {
      }
    },
  }
}
