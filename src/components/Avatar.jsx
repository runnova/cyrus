import { useState } from 'preact/hooks'
import { initials, safeImageUrl } from '../format.js'

export default function Avatar({ profile, username, size = 'md' }) {
  const [broken, setBroken] = useState(false)

  const name = (profile && profile.display_name) || username || '?'
  const avatar = profile ? safeImageUrl(profile.avatar) : ''
  const className = `avatar avatar-${size}`

  if (avatar && !broken) {
    return (
      <span class={className}>
        <img src={avatar} alt="" onError={() => setBroken(true)} />
      </span>
    )
  }

  return (
    <span class={className} aria-hidden="true">
      {initials(name)}
    </span>
  )
}
