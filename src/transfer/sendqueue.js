export const Priority = Object.freeze({
  CONTROL: 0,
  NORMAL: 1,
  BULK: 2
})

const PRIORITY_NAMES = Object.freeze({
  control: Priority.CONTROL,
  normal: Priority.NORMAL,
  bulk: Priority.BULK
})

export function resolvePriority(value) {
  if (typeof value === 'string') {
    const priority = PRIORITY_NAMES[value.toLowerCase()]
    if (priority === undefined) throw new Error(`invalid priority: ${value}`)
    return priority
  }

  if (Number.isInteger(value) && value >= Priority.CONTROL && value <= Priority.BULK) return value

  throw new Error(`invalid priority: ${value}`)
}

const DEFAULTS = {
  lowWater: 64 * 1024,
  highWater: 1024 * 1024,
  minTarget: 16 * 1024,
  maxTarget: 1024 * 1024,
  targetDelayMs: 50,
  pollMs: 20,
  maxBurst: 16,
  adaptive: true,
  smoothing: 0.25,
  limits: [
    { bytes: 256 * 1024, items: 1024, overflow: 'reject' },
    { bytes: 2 * 1024 * 1024, items: 4096, overflow: 'reject' },
    { bytes: 8 * 1024 * 1024, items: 4096, overflow: 'wait' }
  ]
}

const DEFAULT_ORDER = [Priority.CONTROL, Priority.NORMAL, Priority.BULK]
const FAIR_ORDER = [Priority.BULK, Priority.CONTROL, Priority.NORMAL]

function mergeConfig(overrides) {
  const limits = DEFAULTS.limits.map((base, index) => ({ ...base, ...(overrides.limits?.[index] ?? {}) }))
  const merged = { ...DEFAULTS, ...overrides, limits }
  merged.maxTarget = Math.min(merged.maxTarget, merged.highWater)
  merged.minTarget = Math.min(merged.minTarget, merged.maxTarget)
  return merged
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

class Fifo {
  constructor() {
    this.items = []
    this.head = 0
  }

  get length() {
    return this.items.length - this.head
  }

  push(item) {
    this.items.push(item)
  }

  peek() {
    return this.items[this.head]
  }

  shift() {
    const item = this.items[this.head]
    this.items[this.head] = undefined
    this.head++

    if (this.head === this.items.length) {
      this.items.length = 0
      this.head = 0
    } else if (this.head > 512 && this.head * 2 > this.items.length) {
      this.items = this.items.slice(this.head)
      this.head = 0
    }

    return item
  }

  drain() {
    const rest = this.items.slice(this.head)
    this.items.length = 0
    this.head = 0
    return rest
  }
}

class DrainMeter {
  constructor(smoothing) {
    this.smoothing = smoothing
    this.rate = 0
    this.pendingBytes = 0
    this.lastBuffered = 0
    this.lastAt = performance.now()
  }

  record(bytes) {
    if (this.lastBuffered === 0 && this.pendingBytes === 0) this.lastAt = performance.now()
    this.pendingBytes += bytes
  }

  sample(buffered) {
    const now = performance.now()
    const elapsed = now - this.lastAt
    if (elapsed < 8) return

    const drained = this.lastBuffered + this.pendingBytes - buffered

    if (drained > 0 && (this.lastBuffered > 0 || this.pendingBytes > 0)) {
      const instant = (drained * 1000) / elapsed
      this.rate = this.rate === 0 ? instant : this.rate + (instant - this.rate) * this.smoothing
    }

    this.pendingBytes = 0
    this.lastBuffered = buffered
    this.lastAt = now
  }
}

export function dataChannelSink(dc) {
  return {
    get open() {
      return dc.readyState === 'open'
    },
    get buffered() {
      return dc.bufferedAmount
    },
    send(buffer) {
      dc.send(buffer)
    },
    setLowThreshold(value) {
      dc.bufferedAmountLowThreshold = value
    },
    onLow(callback) {
      dc.addEventListener('bufferedamountlow', callback)
      return () => dc.removeEventListener('bufferedamountlow', callback)
    }
  }
}

export class SendQueue {
  constructor(sink, config = {}) {
    this.sink = sink
    this.config = mergeConfig(config)
    this.queues = [new Fifo(), new Fifo(), new Fifo()]
    this.bytes = [0, 0, 0]
    this.waiters = [[], [], []]
    this.meter = new DrainMeter(this.config.smoothing)
    this.target = clamp(this.config.lowWater, this.config.minTarget, this.config.maxTarget)
    this.burst = 0
    this.pumping = false
    this.closed = false
    this.timer = null

    sink.setLowThreshold(Math.floor(this.target / 2))
    this.offLow = sink.onLow(() => this._pump())
  }

  async enqueue(priority, buffer) {
    const size = buffer.byteLength
    const limit = this.config.limits[priority]

    while (!this.closed && !this._fits(priority, size)) {
      if (limit.overflow === 'reject') {
        throw new RangeError(`send queue full (priority ${priority})`)
      }
      await new Promise((resolve) => this.waiters[priority].push(resolve))
    }

    if (this.closed) throw new Error('send queue closed')

    return new Promise((resolve, reject) => {
      this.queues[priority].push({ buffer, size, resolve, reject })
      this.bytes[priority] += size
      this._pump()
    })
  }

  stats() {
    return {
      buffered: this.sink.buffered,
      target: this.target,
      drainRate: this.meter.rate,
      queuedBytes: [...this.bytes],
      queuedItems: this.queues.map((queue) => queue.length)
    }
  }

  clear(reason = 'send queue cleared') {
    const error = new Error(reason)

    for (let priority = 0; priority < this.queues.length; priority++) {
      for (const item of this.queues[priority].drain()) item.reject(error)
      this.bytes[priority] = 0
      this._wake(priority)
    }
  }

  close(reason = 'send queue closed') {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    this.timer = null
    this.offLow?.()
    this.clear(reason)
  }

  _fits(priority, size) {
    const limit = this.config.limits[priority]
    const queue = this.queues[priority]
    if (queue.length >= limit.items) return false
    return queue.length === 0 || this.bytes[priority] + size <= limit.bytes
  }

  _wake(priority) {
    const list = this.waiters[priority]
    if (!list.length) return
    this.waiters[priority] = []
    for (const resolve of list) resolve()
  }

  _admit(priority, size, buffered) {
    if (buffered === 0) return true
    const limit = priority === Priority.BULK ? this.target : this.config.highWater
    return buffered + size <= limit
  }

  _next(buffered) {
    const bulk = this.queues[Priority.BULK]
    if (!bulk.length) this.burst = 0

    const order = this.burst >= this.config.maxBurst && bulk.length ? FAIR_ORDER : DEFAULT_ORDER

    for (let i = 0; i < order.length; i++) {
      const priority = order[i]
      const queue = this.queues[priority]
      if (queue.length && this._admit(priority, queue.peek().size, buffered)) return priority
    }

    return -1
  }

  _adapt(buffered) {
    const config = this.config
    if (!config.adaptive) return

    let next = this.target

    if (buffered === 0 && this.queues[Priority.BULK].length > 0) {
      next = this.target * 1.5
    } else if (this.meter.rate > 0) {
      const desired = (this.meter.rate * config.targetDelayMs) / 1000
      next = this.target + (desired - this.target) * 0.25
    }

    next = clamp(next, config.minTarget, config.maxTarget)

    if (Math.abs(next - this.target) > this.target * 0.1) {
      this.target = next
      this.sink.setLowThreshold(Math.floor(next / 2))
    }
  }

  _pending() {
    return this.queues[0].length + this.queues[1].length + this.queues[2].length > 0
  }

  _arm() {
    if (this.timer || this.closed) return
    this.timer = setTimeout(() => {
      this.timer = null
      this._pump()
    }, this.config.pollMs)
  }

  _pump() {
    if (this.pumping || this.closed) return
    this.pumping = true

    try {
      const sink = this.sink
      if (!sink.open) return

      let buffered = sink.buffered
      this.meter.sample(buffered)
      this._adapt(buffered)

      for (;;) {
        const priority = this._next(buffered)
        if (priority < 0) break

        const item = this.queues[priority].shift()
        this.bytes[priority] -= item.size

        try {
          sink.send(item.buffer)
          this.meter.record(item.size)
          item.resolve()
        } catch (error) {
          item.reject(error)
        }

        this.burst = priority === Priority.BULK ? 0 : this.burst + 1
        buffered = sink.buffered
        this._wake(priority)
      }
    } finally {
      this.pumping = false
      if (!this.closed && this._pending()) this._arm()
    }
  }
}
