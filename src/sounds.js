import { loadSettings } from './storage.js'
import { applySpeaker } from './media.js'

export const SOUND_NAMES = [
  'incoming-call',
  'outgoing-ringback',
  'call-connect',
  'call-end',
  'call-declined',
  'call-failed',
  'incoming-transfer',
  'mic-on',
  'mic-off',
  'camera-on',
  'camera-off',
  'screen-share-on',
  'screen-share-off',
  'sicnorp',
  'notify',
]

function enabled() {
  return loadSettings().sounds !== false
}

function soundUrl(name) {
  const base = import.meta.env.BASE_URL || '/'
  return `${base}sounds/${name}.mp3`
}

const elements = new Map()
let loopName = null
let unlocked = false

function element(name) {
  if (typeof Audio === 'undefined') return null
  let el = elements.get(name)
  if (!el) {
    el = new Audio(soundUrl(name))
    el.preload = 'auto'
    applySpeaker(el)
    elements.set(name, el)
  }
  return el
}

export function soundEnabled() {
  return enabled()
}

// Called when the output device changes in settings.
export function refreshSpeaker() {
  for (const el of elements.values()) applySpeaker(el)
}

function oneShot(el) {
  try {
    el.loop = false
    el.currentTime = 0
    const started = el.play()
    if (started && started.catch) started.catch(() => {})
  } catch {
  }
}

// One-shot sound. Restarts the file if it is already playing.
export function play(name) {
  if (!enabled()) return
  const el = element(name)
  if (!el) return
  oneShot(el)
}

// One-shot sound even when call sounds are switched off (settings test buttons).
export function playPreview(name) {
  const el = element(name)
  if (!el) return
  oneShot(el)
}

// Looping sound (ringtone / ringback). Only one loop runs at a time.
export function startLoop(name) {
  if (!enabled()) {
    stopLoop()
    return
  }
  if (loopName === name) return
  stopLoop()
  const el = element(name)
  if (!el) return
  loopName = name
  try {
    el.loop = true
    el.currentTime = 0
    const started = el.play()
    if (started && started.catch) started.catch(() => {})
  } catch {
  }
}

export function stopLoop(name) {
  if (!loopName) return
  if (name && name !== loopName) return
  const el = elements.get(loopName)
  loopName = null
  if (!el) return
  try {
    el.loop = false
    el.pause()
    el.currentTime = 0
  } catch {
  }
}

export function stopAll() {
  stopLoop()
  for (const el of elements.values()) {
    try {
      if (!el.paused) {
        el.pause()
        el.currentTime = 0
      }
    } catch {
    }
  }
}

// Browsers only let audio play after the page has been interacted with (and iOS
// wants each element played once inside a gesture), so prime every sound on the
// first tap or key press.
export function unlockSounds() {
  if (unlocked) return
  unlocked = true
  for (const name of SOUND_NAMES) {
    const el = element(name)
    if (!el) continue
    const release = () => {
      try {
        el.pause()
        el.currentTime = 0
        el.muted = false
      } catch {
      }
    }
    try {
      el.muted = true
      const started = el.play()
      if (started && started.then) started.then(release, () => { el.muted = false })
      else release()
    } catch {
    }
  }
}
