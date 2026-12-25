export function formatSize(bytes) {
  const value = Number(bytes) || 0
  const i = Math.min(3, Math.floor(Math.log2(Math.max(value, 1)) / 10))
  return `${(value / 1024 ** i).toFixed(i ? 1 : 0)} ${['B', 'KB', 'MB', 'GB'][i]}`
}

export function formatRate(bytesPerSecond) {
  if (bytesPerSecond == null || !Number.isFinite(bytesPerSecond)) return '—'
  if (bytesPerSecond >= 1024 ** 2) return `${(bytesPerSecond / 1024 ** 2).toFixed(2)} MB/s`
  if (bytesPerSecond >= 1024) return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`
  return `${bytesPerSecond.toFixed(0)} B/s`
}

export function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.ceil(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hours) return `${hours}h ${minutes}m`
  if (minutes) return `${minutes}m ${secs}s`
  return `${secs}s`
}

export function rollingRate(samples, now, windowMs) {
  const cutoff = now - windowMs
  let baseline = null
  for (const sample of samples) {
    if (sample.at <= cutoff) baseline = sample
    else break
  }
  if (!baseline || !samples.length) return null
  const latest = samples[samples.length - 1]
  const elapsed = latest.at - baseline.at
  if (elapsed <= 0) return null
  return Math.max(0, ((latest.bytes - baseline.bytes) * 1000) / elapsed)
}
