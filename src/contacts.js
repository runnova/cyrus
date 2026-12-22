// Contacts are stored in the account's key space. A single key value is capped
// at 500 bytes by the server, so the list is split across contacts/0, contacts/1, ...

export const CONTACT_CHUNK_PREFIX = 'contacts/'
export const MAX_CONTACT_CHUNK_BYTES = 500

export function chunkContacts(names) {
  if (!names.length) return []

  const chunks = []
  let current = []

  for (const name of names) {
    const candidate = [...current, name]
    // usernames are ASCII only, so string length is the byte length
    if (current.length && JSON.stringify(candidate).length > MAX_CONTACT_CHUNK_BYTES) {
      chunks.push(current)
      current = [name]
    } else {
      current = candidate
    }
  }

  if (current.length) chunks.push(current)
  return chunks
}

export function decodeContacts(keys) {
  const byIndex = new Map()
  for (const [path, value] of Object.entries(keys || {})) {
    if (!path.startsWith(CONTACT_CHUNK_PREFIX)) continue
    const index = Number(path.slice(CONTACT_CHUNK_PREFIX.length))
    if (!Number.isInteger(index) || index < 0 || !Array.isArray(value)) continue
    byIndex.set(index, value.filter((name) => typeof name === 'string' && name))
  }

  const indices = [...byIndex.keys()].sort((a, b) => a - b)
  const names = []
  const seen = new Set()

  for (const index of indices) {
    for (const name of byIndex.get(index)) {
      const key = name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      names.push(name)
    }
  }

  const chunks = indices.map((index) => byIndex.get(index))
  return { names, chunks }
}

// Writes only the chunks that actually changed.
// Returns the chunks as they now exist on the server.
export async function writeContacts(api, previousChunks, names) {
  const nextChunks = chunkContacts(names)
  const count = Math.max(previousChunks.length, nextChunks.length)

  for (let index = 0; index < count; index++) {
    const previous = previousChunks[index]
    const next = nextChunks[index]
    if (next === undefined) {
      await api.deleteKey(`${CONTACT_CHUNK_PREFIX}${index}`)
    } else if (!previous || JSON.stringify(previous) !== JSON.stringify(next)) {
      await api.putKey(`${CONTACT_CHUNK_PREFIX}${index}`, next)
    }
  }

  return nextChunks
}
