import { useState } from 'preact/hooks'
import { initials, safeImageUrl } from '../format.js'

export default function Avatar({ profile, username, size = 'md', status }) {
  const [broken, setBroken] = useState(false)

  const name = (profile && profile.display_name) || username || '?'
  const avatar = profile ? safeImageUrl(profile.avatar) : ''
  const className = `avatar avatar-${size}`

  const face =
    avatar && !broken ? (
      <span class={className}>
        <img src={avatar} alt="" onError={() => setBroken(true)} />
      </span>
    ) : (
      <span class={className} aria-hidden="true">
        {initials(name)}
      </span>
    )

  if (!status) return face

  return (
    <span class={`avatar-wrap avatar-wrap-${size}`}>
      {face}
      <span class={`avatar-status status-${status}`} title={status} aria-label={status} />
    </span>
  )
}
