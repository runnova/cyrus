import { ngrokHeaders } from './api.js'

const DEFAULT_RETRY_MS = 3000

export function connectEvents({ server, token, onEvent, onStatus, lastEventId }) {
  let stopped = false
  let controller = null
  let retryMs = DEFAULT_RETRY_MS
  let retryTimer = null
  let since = lastEventId === null || lastEventId === undefined || lastEventId === '' ? null : String(lastEventId)

  const base = String(server || '').replace(/\/+$/, '')
  const hostHeaders = ngrokHeaders(base)

  const wait = (ms) =>
    new Promise((resolve) => {
      retryTimer = setTimeout(resolve, ms)
    })

  async function run() {
    while (!stopped) {
      controller = new AbortController()
      try {
        onStatus('connecting')
        const res = await fetch(`${base}/events${since ? `?since=${encodeURIComponent(since)}` : ''}`, {
          headers: {
            ...hostHeaders,
            Authorization: `Bearer ${token}`,
            Accept: 'text/event-stream',
          },
          signal: controller.signal,
        })

        if (res.status === 401 || res.status === 403) {
          onStatus('unauthorized')
          return
        }
        if (!res.ok || !res.body) {
          throw new Error(`event stream failed (${res.status})`)
        }

        onStatus('open')

        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let eventName = null
        let dataLines = []
        let lastId = null

        const dispatch = () => {
          if (eventName === null && dataLines.length === 0) return
          const name = eventName || 'message'
          const raw = dataLines.join('\n')
          let data = raw
          if (raw) {
            try {
              data = JSON.parse(raw)
            } catch {
              data = raw
            }
          } else {
            data = null
          }
          if (!stopped) onEvent({ type: name, data, id: lastId })
          if (lastId !== null) since = lastId
          eventName = null
          dataLines = []
          lastId = null
        }

        while (!stopped) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })

          let newline
          while ((newline = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, newline).replace(/\r$/, '')
            buffer = buffer.slice(newline + 1)

            if (line === '') {
              dispatch()
              continue
            }
            if (line.startsWith(':')) continue

            const colon = line.indexOf(':')
            const field = colon === -1 ? line : line.slice(0, colon)
            let fieldValue = colon === -1 ? '' : line.slice(colon + 1)
            if (fieldValue.startsWith(' ')) fieldValue = fieldValue.slice(1)

            if (field === 'event') eventName = fieldValue
            else if (field === 'data') dataLines.push(fieldValue)
            else if (field === 'id') lastId = fieldValue
            else if (field === 'retry') {
              const parsed = Number(fieldValue)
              if (Number.isFinite(parsed) && parsed > 0) retryMs = parsed
            }
          }
        }
      } catch {
        if (stopped) return
      }

      if (stopped) return
      onStatus('reconnecting')
      await wait(retryMs)
    }
  }

  run()

  return {
    stop() {
      stopped = true
      clearTimeout(retryTimer)
      controller?.abort()
    },
  }
}
