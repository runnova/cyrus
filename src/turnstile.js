const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
const GATE_TTL = 60000

let scriptPromise = null
const gates = new Map()

function loadScript() {
  if (window.turnstile) return Promise.resolve()
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = SCRIPT_URL
      script.async = true
      script.onload = () => resolve()
      script.onerror = () => {
        scriptPromise = null
        script.remove()
        reject(new Error('could not load the human verification script'))
      }
      document.head.append(script)
    })
  }
  return scriptPromise
}

export async function gateInfo(server, signal) {
  const cached = gates.get(server)
  if (cached && Date.now() - cached.at < GATE_TTL) return cached.value
  const res = await fetch(server + '/gate', { signal })
  if (res.status === 404) {
    const value = { required: false, sitekey: '' }
    gates.set(server, { at: Date.now(), value })
    return value
  }
  if (!res.ok) throw new Error(`could not check the human verification gate (${res.status})`)
  const data = await res.json().catch(() => null)
  const value = { required: Boolean(data?.required), sitekey: data?.sitekey || '' }
  gates.set(server, { at: Date.now(), value })
  return value
}

export async function getGateToken(server, signal) {
  const gate = await gateInfo(server, signal)
  if (!gate.required) return ''
  if (!gate.sitekey) throw new Error('this server wants human verification but has no site key set')

  await loadScript()
  if (signal?.aborted) throw new DOMException('aborted', 'AbortError')

  return new Promise((resolve, reject) => {
    const holder = document.createElement('div')
    holder.className = 'turnstile-holder'
    document.body.append(holder)

    let widget
    const finish = () => {
      try {
        if (widget !== undefined) window.turnstile.remove(widget)
      } catch {
      }
      holder.remove()
    }
    const fail = (message) => {
      finish()
      reject(new Error(message))
    }

    try {
      widget = window.turnstile.render(holder, {
        sitekey: gate.sitekey,
        appearance: 'interaction-only',
        execution: 'execute',
        retry: 'never',
        callback: (token) => {
          finish()
          resolve(token)
        },
        'error-callback': () => fail('human verification failed, try again'),
        'timeout-callback': () => fail('human verification timed out, try again'),
        'unsupported-callback': () => fail('this browser cannot run human verification'),
      })
      window.turnstile.execute(widget)
    } catch {
      fail('human verification failed, try again')
    }
  })
}
