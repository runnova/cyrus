import { loadSettings } from './storage.js'

// amount 0..100 -> how hard quiet parts of the mic get pulled down.
function gateShape(amount) {
  const value = Math.min(100, Math.max(0, Number(amount) || 0)) / 100
  return {
    threshold: -70 + value * 45, // dBFS: -70 (barely anything) .. -25 (aggressive)
    floor: 1 - value * 0.94, // gain kept while the gate is shut
  }
}

// Runs the microphone through a Web Audio expander: a high pass to drop
// rumble, then a gain gate that closes under the threshold. Returns
// { track, dispose } with a processed audio track, or null when Web Audio or
// the audio track is unavailable.
export function attachNoiseGate(stream, amount = loadSettings().noiseAmount) {
  const raw = stream?.getAudioTracks?.()[0]
  if (!raw || typeof AudioContext === 'undefined' || typeof MediaStream === 'undefined') return null

  let shape = gateShape(amount)
  let threshold = Math.pow(10, shape.threshold / 20)
  const context = new AudioContext()
  try {
    const resumed = context.resume()
    if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {})
  } catch {
  }

  const source = context.createMediaStreamSource(new MediaStream([raw]))
  const highpass = context.createBiquadFilter()
  highpass.type = 'highpass'
  highpass.frequency.value = 85
  const processor = context.createScriptProcessor(1024, 1, 1)
  const destination = context.createMediaStreamDestination()
  const sink = context.createGain()
  sink.gain.value = 0

  let gain = 1
  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0)
    const output = event.outputBuffer.getChannelData(0)
    let sum = 0
    for (let index = 0; index < input.length; index++) sum += input[index] * input[index]
    const rms = Math.sqrt(sum / input.length)
    const target = rms < threshold ? shape.floor : 1
    // shut quickly, open gently
    gain += (target - gain) * (target < gain ? 0.45 : 0.06)
    for (let index = 0; index < input.length; index++) output[index] = input[index] * gain
  }

  source.connect(highpass)
  highpass.connect(processor)
  processor.connect(destination)
  // Chrome only pulls the graph when it reaches the context destination; keep
  // the tap silent.
  processor.connect(sink)
  sink.connect(context.destination)

  const track = destination.stream.getAudioTracks()[0]
  if (!track) {
    try {
      context.close()
    } catch {
    }
    return null
  }

  return {
    track,
    setAmount(next) {
      shape = gateShape(next)
      threshold = Math.pow(10, shape.threshold / 20)
    },
    dispose() {
      processor.onaudioprocess = null
      try {
        source.disconnect()
        highpass.disconnect()
        processor.disconnect()
        destination.disconnect()
        sink.disconnect()
      } catch {
      }
      try {
        context.close()
      } catch {
      }
      try {
        track.stop()
      } catch {
      }
      try {
        raw.stop()
      } catch {
      }
    },
  }
}
