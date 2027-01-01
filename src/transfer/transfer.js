import { writeFile } from './vfs'

const CHUNK_MAX = 256 * 1024
const HEADER_BYTES = 14
const ACK_EVERY = 256 * 1024
const ACK_MS = 100
const WINDOW = 16 * 1024 * 1024
const FAST_LIMIT = 2 * 1024 * 1024
const WORKERS = 12
const OFFSET_BYTES = 8
const RESYNC_GAP_MS = 500
const GAP_WAIT_MS = 2500

function linkTargetFor(size) {
  if (size < 2 * 1024 * 1024) return 1
  if (size < 16 * 1024 * 1024) return 3
  return 6
}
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
    Object.assign(this, { session, onChange, onError, out: null, in: null, waiters: new Set() })
  }

  push() {
    this.onChange({ out: this.out && { ...this.out }, in: this.in && { ...this.in } })
  }

  sys(message) {
    return this.session.link?.sendJSON('sys', message).catch(() => {})
  }

  wakeSend() {
    const waiters = [...this.waiters]
    this.waiters.clear()
    for (const wake of waiters) wake()
  }

  wait(ms) {
    return new Promise((resolve) => {
      const done = () => {
        this.waiters.delete(done)
        clearTimeout(timer)
        resolve()
      }
      const timer = ms ? setTimeout(done, ms) : null
      this.waiters.add(done)
    })
  }

  links() {
    if (typeof this.session.fileLinks === 'function') return this.session.fileLinks()
    return this.session.link?.connected ? [this.session.link] : []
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
    this.session.ensureLinks?.(linkTargetFor(o.size))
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
    Object.assign(i, {
      status: 'receiving',
      queue: Promise.resolve(),
      chunks: [],
      buffer: new Map(),
      gapTimer: null,
      progressAt: Date.now(),
      ackAt: 0,
    })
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
      inc.buffer = new Map()
      inc.queue = Promise.resolve()
      inc.gapTimer = null
      inc.progressAt = Date.now()
      inc.ackAt = 0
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
    clearTimeout(t?.gapTimer)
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
        existing.buffer = new Map()
        existing.progressAt = Date.now()
        existing.ackAt = 0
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
    if (!this.session.link) return
    o.running = true
    try {
      const workers = []
      for (let i = 0; i < WORKERS; i++) workers.push(this.pump(o))
      await Promise.all(workers)
    } finally {
      o.running = false
    }
  }

  pickLink() {
    let best = null
    let low = FAST_LIMIT
    for (const link of this.links()) {
      const buffered = link.laneBuffered?.('file')
      if (buffered === null || buffered === undefined || buffered >= low) continue
      low = buffered
      best = link
    }
    return best
  }

  chunkSize(link) {
    return Math.max(1024, Math.min(CHUNK_MAX, (link.maxMessage?.() || 65536) - HEADER_BYTES - OFFSET_BYTES))
  }

  async pump(o) {
    while (this.out === o && o.status === 'sending' && o.acked < o.size) {
      if (this.session.state !== 'connected' || o.paused || o.peerPaused) {
        await this.wait(15)
        continue
      }
      if (o.sent >= o.size || o.sent - o.acked >= WINDOW) {
        await this.wait(20)
        continue
      }
      const link = this.pickLink()
      if (!link) {
        await this.wait(8)
        continue
      }
      const pos = o.sent
      const end = Math.min(o.size, pos + this.chunkSize(link))
      o.sent = end
      const gen = o.gen
      let chunk
      try {
        chunk = new Uint8Array(OFFSET_BYTES + end - pos)
        new DataView(chunk.buffer).setFloat64(0, pos)
        chunk.set(new Uint8Array(await o.file.slice(pos, end).arrayBuffer()), OFFSET_BYTES)
      } catch (e) {
        if (this.out !== o) return
        this.onError(e)
        this.cancel('out')
        return
      }
      if (this.out !== o || o.status !== 'sending') return
      // resync rewound o.sent while we were reading: drop this chunk
      if (o.gen !== gen) continue
      while (this.out === o && o.status === 'sending' && o.gen === gen) {
        if (this.session.state !== 'connected' || o.paused || o.peerPaused) {
          await this.wait(15)
          continue
        }
        const target = this.pickLink()
        if (target) {
          try {
            if (target.fastBinary?.('file', chunk, FAST_LIMIT)) break
          } catch (e) {
            if (this.out !== o) return
            this.onError(e)
            this.cancel('out')
            return
          }
        }
        await this.wait(target ? 4 : 8)
      }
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
      .then(() => this.intake(i, offset, view.subarray(OFFSET_BYTES)))
      .catch((e) => {
        if (this.in !== i) return
        this.onError(e)
        this.cancel('in')
      })
  }

  async intake(i, offset, data) {
    if (this.in !== i || i.status !== 'receiving') return
    if (offset + data.byteLength > i.size) {
      this.onError(new Error('The sender sent more data than the file size.'))
      this.cancel('in')
      return
    }
    if (offset + data.byteLength <= i.received) return
    const start = Math.max(offset, i.received)
    const trimmed = start === offset ? data : data.subarray(start - offset)
    const existing = i.buffer.get(start)
    if (!existing || existing.byteLength < trimmed.byteLength) i.buffer.set(start, trimmed)
    await this.drain(i)
  }

  async drain(i) {
    while (this.in === i && i.status === 'receiving') {
      const data = i.buffer.get(i.received)
      if (!data) break
      i.buffer.delete(i.received)
      if (i.writer) await i.writer.write(data)
      else i.chunks.push(data.slice())
      await this.step(i, data.byteLength)
    }
    if (this.in === i && i.status === 'receiving' && i.buffer.size) {
      if (!i.gapTimer) {
        i.gapTimer = setTimeout(() => {
          i.gapTimer = null
          if (this.in !== i || i.status !== 'receiving' || !i.buffer.size) return
          this.requestResync(i)
          this.drain(i).catch(() => {})
        }, GAP_WAIT_MS)
      }
    }
  }

  requestResync(i) {
    const now = Date.now()
    if (now - (i.resyncAt || 0) < RESYNC_GAP_MS) return
    i.resyncAt = now
    this.sys({ type: 'resync', offset: i.received })
  }

  async step(i, n) {
    i.received += n
    i.progressAt = Date.now()
    const final = i.received === i.size
    if (!final) {
      const sinceAck = Date.now() - (i.ackAt || 0)
      if (i.received - i.acked < ACK_EVERY && sinceAck < ACK_MS) return
    } else {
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
      clearTimeout(i.gapTimer)
      i.gapTimer = null
      i.chunks = null
      i.buffer = new Map()
      i.status = 'done'
    }
    i.acked = i.received
    i.ackAt = Date.now()
    this.sys({ type: 'ack', bytes: i.received })
    this.push()
  }
}
