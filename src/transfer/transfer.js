import { writeFile } from './vfs'

const CHUNK_MAX = 256 * 1024
const ACK_EVERY = 1024 * 1024
const WINDOW = 8 * 1024 * 1024
const OFFSET_BYTES = 8
const RESYNC_GAP_MS = 500
const flip = { out: 'in', in: 'out' }
const canStream = 'showSaveFilePicker' in window

function safeName(name) {
  const base = String(name ?? '').split(/[\\/]/).pop().trim()
  if (!base || base === '.' || base === '..') return 'file'
  return base.slice(0, 180)
}

function fileId(file) {
  return `${file.name}:${file.size}:${file.lastModified || 0}`
}

export class Transfer {
  constructor(session, onChange, onError) {
    Object.assign(this, { session, onChange, onError, out: null, in: null, wake: null })
  }

  push() {
    this.onChange({ out: this.out && { ...this.out }, in: this.in && { ...this.in } })
  }

  sys(message) {
    return this.session.link?.sendJSON('sys', message).catch(() => {})
  }

  wakeSend() {
    const wake = this.wake
    this.wake = null
    wake?.()
  }

  wait() {
    return new Promise((resolve) => {
      this.wake = resolve
    })
  }

  offer(file) {
    this.out = {
      id: fileId(file),
      file,
      name: file.name,
      size: file.size,
      mime: file.type,
      acked: 0,
      sent: 0,
      status: 'waiting',
      paused: false,
      peerPaused: false,
      offered: false,
      running: false,
      gen: 0,
    }
    this.sendOffer()
    this.push()
  }

  sendOffer() {
    const o = this.out
    if (!o || o.offered || this.session.state !== 'connected') return
    o.offered = true
    this.sys({ type: 'offer', id: o.id, name: o.name, size: o.size, mime: o.mime || '' })
  }

  async accept() {
    const i = this.in
    if (i?.status !== 'offered') return
    try {
      if (canStream) i.writer = await (await showSaveFilePicker({ suggestedName: i.name })).createWritable()
    } catch (e) {
      if (e.name === 'AbortError') return
    }
    if (this.in !== i) return i.writer?.abort?.()
    Object.assign(i, { status: 'receiving', queue: Promise.resolve(), chunks: [] })
    this.sys({ type: 'accept', offset: 0 })
    if (!i.size) await this.step(i, 0)
    this.push()
  }

  toggle(dir) {
    const t = this[dir]
    t.paused = !t.paused
    this.sys({ type: 'pause', dir, on: t.paused })
    this.wakeSend()
    this.push()
  }

  cancel(dir) {
    this.sys({ type: 'cancel', dir })
    this.drop(dir)
  }

  abort() {
    for (const d of ['out', 'in']) {
      if (this[d] && this[d].status !== 'done') {
        this.drop(d)
        this.onError(new Error('Transfer interrupted'))
      }
    }
  }

  dispose() {
    this.drop('out')
    this.drop('in')
  }

  hasProgress() {
    const o = this.out
    const i = this.in
    return Boolean((o && o.status !== 'done') || (i && i.status === 'receiving' && i.received > 0))
  }

  suspend() {
    const o = this.out
    const i = this.in
    const out =
      o && o.status !== 'done'
        ? { ...o, status: 'waiting', paused: false, peerPaused: false, offered: false, running: false, sent: 0, gen: 0 }
        : null
    const inc = i && i.status === 'receiving' && i.received > 0 ? i : null
    this.out = null
    this.in = null
    if (i && i !== inc) i.writer?.abort?.().catch(() => {})
    this.wakeSend()
    this.push()
    return { out, in: inc }
  }

  restore({ out, in: inc }) {
    if (out) {
      this.out = { ...out, status: 'waiting', paused: false, peerPaused: false, offered: false, running: false, sent: 0, gen: 0 }
    }
    if (inc) {
      inc.paused = false
      inc.peerPaused = false
      inc.acked = inc.received
      this.in = inc
    }
    this.push()
  }

  onConnected() {
    const o = this.out
    if (o?.status === 'waiting') this.sendOffer()
    else if (o?.status === 'sending') this.run()
    this.wakeSend()
  }

  drop(dir) {
    const t = this[dir]
    this[dir] = null
    t?.writer?.abort?.().catch(() => {})
    if (t?.url) URL.revokeObjectURL(t.url)
    this.wakeSend()
    this.push()
  }

  handle({ channel, data }) {
    if (channel === 'file') return this.chunk(data)
    if (channel !== 'sys') return
    const t = this[flip[data.dir]]
    if (data.type === 'offer') {
      if (typeof data.name !== 'string' || !Number.isSafeInteger(data.size) || data.size < 0) {
        return this.onError(new Error('Received an invalid file offer.'))
      }
      const id = typeof data.id === 'string' && data.id ? data.id : `${data.name}:${data.size}:0`
      const existing = this.in
      if (
        existing &&
        existing.id === id &&
        existing.size === data.size &&
        existing.status === 'receiving' &&
        existing.received > 0 &&
        existing.received <= data.size &&
        (existing.writer || existing.chunks)
      ) {
        existing.paused = false
        existing.peerPaused = false
        existing.acked = existing.received
        this.sys({ type: 'accept', offset: existing.received })
        this.push()
        return
      }
      this.drop('in')
      this.in = {
        id,
        name: safeName(data.name),
        size: data.size,
        mime: data.mime,
        received: 0,
        acked: 0,
        status: 'offered',
        paused: false,
        peerPaused: false,
      }
      this.push()
    } else if (data.type === 'accept') {
      const o = this.out
      if (!o || o.status !== 'waiting') return
      const offset = Number.isFinite(data.offset) ? Math.min(Math.max(0, Math.floor(data.offset)), o.size) : 0
      o.acked = offset
      o.sent = offset
      o.gen++
      o.status = 'sending'
      this.push()
      this.run()
    } else if (data.type === 'ack') {
      if (!this.out) return
      const bytes = Number.isFinite(data.bytes) ? Math.min(Math.max(0, Math.floor(data.bytes)), this.out.size) : this.out.acked
      if (bytes > this.out.acked) this.out.acked = bytes
      if (this.out.acked >= this.out.size) this.out.status = 'done'
      this.wakeSend()
      this.push()
    } else if (data.type === 'resync') {
      const o = this.out
      if (!o) return
      const offset = Number.isFinite(data.offset) ? Math.min(Math.max(0, Math.floor(data.offset)), o.size) : 0
      if (offset < o.sent) {
        o.acked = Math.min(o.acked, offset)
        o.sent = offset
        o.gen++
        this.wakeSend()
      }
      this.push()
    } else if (data.type === 'pause') {
      if (!t) return
      t.peerPaused = !!data.on
      this.wakeSend()
      this.push()
    } else if (data.type === 'cancel') {
      this.drop(flip[data.dir])
      this.onError(new Error('The peer cancelled the transfer.'))
    }
  }

  async run() {
    const o = this.out
    if (!o || o.running || o.status !== 'sending') return
    const link = this.session.link
    if (!link) return
    o.running = true
    const size = Math.max(1024, Math.min(CHUNK_MAX, (link.pc?.sctp?.maxMessageSize || 65536) - 14 - OFFSET_BYTES))
    try {
      while (this.out === o && o.status === 'sending' && o.acked < o.size) {
        const linkNow = this.session.link
        if (
          !linkNow ||
          this.session.state !== 'connected' ||
          o.paused ||
          o.peerPaused ||
          o.sent - o.acked >= WINDOW
        ) {
          await this.wait()
          continue
        }
        const pos = o.sent
        const end = Math.min(o.size, pos + size)
        const gen = o.gen
        const chunk = new Uint8Array(OFFSET_BYTES + end - pos)
        new DataView(chunk.buffer).setFloat64(0, pos)
        chunk.set(new Uint8Array(await o.file.slice(pos, end).arrayBuffer()), OFFSET_BYTES)
        if (this.out !== o || o.gen !== gen) continue
        await linkNow.sendBinary('file', chunk)
        if (this.out !== o) return
        if (o.gen === gen) o.sent = end
      }
    } catch (e) {
      if (this.out !== o) return
      if (this.session.ended || this.session.closed || this.session.state === 'failed') return
      this.onError(e)
      this.cancel('out')
    } finally {
      o.running = false
    }
  }

  chunk(bytes) {
    const i = this.in
    if (i?.status !== 'receiving') return
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
    if (view.byteLength < OFFSET_BYTES) return
    const offset = new DataView(view.buffer, view.byteOffset, OFFSET_BYTES).getFloat64(0)
    if (!Number.isFinite(offset) || offset < 0) return
    i.queue = i.queue
      .then(async () => {
        if (this.in !== i || i.status !== 'receiving') return
        let data = view.subarray(OFFSET_BYTES)
        if (offset > i.received) {
          this.requestResync(i)
          return
        }
        if (offset + data.byteLength <= i.received) return
        if (offset < i.received) data = data.subarray(i.received - offset)
        if (i.received + data.byteLength > i.size) {
          this.onError(new Error('The sender sent more data than the file size.'))
          this.cancel('in')
          return
        }
        if (i.writer) await i.writer.write(data)
        else i.chunks.push(data.slice())
        await this.step(i, data.byteLength)
      })
      .catch((e) => {
        if (this.in !== i) return
        this.onError(e)
        this.cancel('in')
      })
  }

  requestResync(i) {
    const now = Date.now()
    if (now - (i.resyncAt || 0) < RESYNC_GAP_MS) return
    i.resyncAt = now
    this.sys({ type: 'resync', offset: i.received })
  }

  async step(i, n) {
    i.received += n
    const final = i.received === i.size
    if (!final && i.received - i.acked < ACK_EVERY) return
    if (final) {
      try {
        if (i.writer) {
          await i.writer.close()
        } else {
          const blob = new Blob(i.chunks, { type: i.mime })
          try {
            const pendingPath = `/pending/${safeName(i.name)}`
            await writeFile(pendingPath, blob)
            i.pendingPath = pendingPath
          } catch {
            i.url = URL.createObjectURL(blob)
          }
        }
      } catch (e) {
        if (this.in === i) {
          this.onError(e)
          this.cancel('in')
        }
        return
      }
      if (this.in !== i) return
      i.chunks = null
      i.status = 'done'
    }
    i.acked = i.received
    this.sys({ type: 'ack', bytes: i.received })
    this.push()
  }
}
