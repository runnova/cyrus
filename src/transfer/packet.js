export const PROTOCOL_VERSION = 1
export const HEADER_SIZE = 14

export const Kind = Object.freeze({
  BINARY: 0,
  JSON: 1,
  TEXT: 2,
  ACK: 3,
  PING: 4,
  PONG: 5,
  SIGNAL: 6
})

export const Flag = Object.freeze({
  ACK_REQUEST: 1
})

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const EMPTY = new Uint8Array(0)
const SCRATCH_LIMIT = 1 << 20

let scratch = new Uint8Array(4096)

function writeHeader(bytes, kind, channel, id, flags, length) {
  bytes[0] = PROTOCOL_VERSION
  bytes[1] = kind
  bytes[2] = flags
  bytes[3] = 0
  bytes[4] = channel >>> 8
  bytes[5] = channel
  bytes[6] = id >>> 24
  bytes[7] = id >>> 16
  bytes[8] = id >>> 8
  bytes[9] = id
  bytes[10] = length >>> 24
  bytes[11] = length >>> 16
  bytes[12] = length >>> 8
  bytes[13] = length
}

function readUint32(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
}

function encodeString(kind, channel, id, flags, text) {
  const max = HEADER_SIZE + text.length * 3

  if (max > SCRATCH_LIMIT) {
    return Packet.encode(kind, channel, id, flags, encoder.encode(text))
  }

  if (scratch.length < max) {
    scratch = new Uint8Array(Math.max(max, scratch.length * 2))
  }

  const { written } = encoder.encodeInto(text, scratch.subarray(HEADER_SIZE, max))
  writeHeader(scratch, kind, channel, id, flags, written)
  return scratch.buffer.slice(0, HEADER_SIZE + written)
}

export async function toBytes(data) {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer())
  throw new TypeError('binary data must be ArrayBuffer, typed array, DataView or Blob')
}

export const Packet = {
  encode(kind, channel = 0, id = 0, flags = 0, payload = EMPTY) {
    const length = payload.byteLength
    const buffer = new ArrayBuffer(HEADER_SIZE + length)
    const bytes = new Uint8Array(buffer)
    writeHeader(bytes, kind, channel, id, flags, length)
    if (length) bytes.set(payload, HEADER_SIZE)
    return buffer
  },

  encodeValue(kind, channel, id, flags, value) {
    switch (kind) {
      case Kind.JSON: {
        const text = JSON.stringify(value)
        if (text === undefined) throw new TypeError('value is not JSON serializable')
        return encodeString(kind, channel, id, flags, text)
      }
      case Kind.TEXT:
        return encodeString(kind, channel, id, flags, String(value))
      case Kind.BINARY:
        return Packet.encode(kind, channel, id, flags, value)
      default:
        throw new Error(`cannot encode packet kind ${kind}`)
    }
  },

  decode(input) {
    let bytes

    if (input instanceof ArrayBuffer) {
      bytes = new Uint8Array(input)
    } else if (ArrayBuffer.isView(input)) {
      bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    } else {
      throw new Error('malformed packet')
    }

    if (bytes.length < HEADER_SIZE) throw new Error('malformed packet')
    if (bytes[0] !== PROTOCOL_VERSION) throw new Error('unsupported protocol version')

    const length = readUint32(bytes, 10)
    if (length !== bytes.length - HEADER_SIZE) throw new Error('packet length mismatch')

    return {
      kind: bytes[1],
      flags: bytes[2],
      channel: (bytes[4] << 8) | bytes[5],
      id: readUint32(bytes, 6),
      payload: bytes.subarray(HEADER_SIZE)
    }
  },

  decodeText(payload) {
    return decoder.decode(payload)
  }
}
