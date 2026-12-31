import { useEffect, useState } from 'preact/hooks'
import { AppWindow } from 'lucide-preact'
import { createApi } from '../api.js'
import { PERM_LABELS, PERM_ORDER, sortPerms } from '../perms.js'

export function readAuthorizeParams() {
  try {
    const hash = window.location.hash || ''
    const queryAt = hash.indexOf('?')
    const route = queryAt >= 0 ? hash.slice(0, queryAt) : hash
    if ((route === '#/authorize' || route === '#authorize') && queryAt >= 0) {
      return new URLSearchParams(hash.slice(queryAt + 1))
    }
    const search = new URLSearchParams(window.location.search)
    if (search.get('app_id') && search.get('redirect_uri')) return search
  } catch {
  }
  return null
}

export function clearAuthorizeURL() {
  try {
    window.history.replaceState(null, '', window.location.pathname)
  } catch {
  }
}

function hostOf(uri) {
  try {
    return new URL(uri).host
  } catch {
    return uri
  }
}

function splitPerms(raw) {
  const out = []
  for (const piece of String(raw || '').split(/[\s,]+/)) {
    const perm = piece.trim().toLowerCase()
    if (perm && !out.includes(perm)) out.push(perm)
  }
  return sortPerms(out)
}

function denyURL(redirectUri, state) {
  try {
    const target = new URL(redirectUri)
    target.searchParams.set('error', 'access_denied')
    if (state) target.searchParams.set('state', state)
    return target.toString()
  } catch {
    return ''
  }
}

export default function ConsentScreen({ session, params, onExpire, onCancel }) {
  const [api] = useState(() => createApi(session.server, session.token))

  const appId = (params.get('app_id') || '').trim()
  const redirectUri = (params.get('redirect_uri') || '').trim()
  const state = params.get('state') || ''
  const codeChallenge = (params.get('code_challenge') || '').trim()
  const codeChallengeMethod = (params.get('code_challenge_method') || '').trim()
  const requested = splitPerms(params.get('perms'))
  const requestedKey = requested.join(',')

  const [info, setInfo] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [chosen, setChosen] = useState(requested)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState(null)

  useEffect(() => {
    let live = true
    async function load() {
      if (!appId || !redirectUri) {
        setLoadError('This sign-in link is missing its app ID or redirect address.')
        setLoading(false)
        return
      }
      if (!requestedKey) {
        setLoadError('This app did not ask for any permissions.')
        setLoading(false)
        return
      }
      try {
        const data = await api.oauthRequest({
          app_id: appId,
          redirect_uri: redirectUri,
          perms: requestedKey.split(','),
        })
        if (!live) return
        setInfo(data)
        setChosen(sortPerms(data.perms || requestedKey.split(',')))
      } catch (err) {
        if (!live) return
        if (err?.status === 404) {
          setLoadError(
            `No app with that ID on ${hostOf(session.server)}. Check the link, or check you are signed in to the server the app lives on.`,
          )
        } else {
          setLoadError(err?.message || 'Could not check this sign-in request.')
        }
      } finally {
        if (live) setLoading(false)
      }
    }
    load()
    return () => {
      live = false
    }
  }, [api, appId, redirectUri, requestedKey, session.server])

  function togglePerm(perm) {
    if (busy) return
    setChosen((prev) =>
      prev.includes(perm) ? prev.filter((item) => item !== perm) : sortPerms([...prev, perm]),
    )
  }

  async function approve() {
    if (busy || !chosen.length) return
    setBusy(true)
    setActionError(null)
    const payload = {
      app_id: appId,
      redirect_uri: redirectUri,
      perms: sortPerms(chosen),
      state,
    }
    if (codeChallenge) {
      payload.code_challenge = codeChallenge
      if (codeChallengeMethod) payload.code_challenge_method = codeChallengeMethod
    }
    try {
      const data = await api.oauthAuthorize(payload)
      window.location.href = data.redirect_url
    } catch (err) {
      setBusy(false)
      if (err?.status === 401) {
        onExpire('Your session expired. Log in again to continue.')
        return
      }
      setActionError(err?.message || 'Could not approve the app.')
    }
  }

  function deny() {
    if (busy) return
    const target = denyURL(redirectUri, state)
    if (!target) {
      onCancel()
      return
    }
    window.location.href = target
  }

  if (loading) {
    return (
      <div class="consent-screen">
        <div class="card consent-card">
          <h2>Checking the sign-in request…</h2>
        </div>
      </div>
    )
  }

  if (loadError || !info) {
    return (
      <div class="consent-screen">
        <div class="card consent-card">
          <h2>This sign-in can't go ahead</h2>
          <p class="hint">{loadError || 'The app request was not valid.'}</p>
          <div class="row-actions">
            <button type="button" class="btn primary" onClick={onCancel}>
              Back to Cyrus
            </button>
          </div>
        </div>
      </div>
    )
  }

  const perms = PERM_ORDER.filter((perm) => (info.perms || []).includes(perm))
  const icon = info.app?.icon_url

  return (
    <div class="consent-screen">
      <div class="card consent-card">
        <div class="consent-app">
          <span class="consent-icon">
            {icon ? (
              <img
                src={icon}
                alt=""
                onError={(event) => {
                  event.currentTarget.style.display = 'none'
                }}
              />
            ) : (
              <AppWindow size={24} />
            )}
          </span>
          <div>
            <h2>{info.app.name}</h2>
            <span class="muted">by @{info.app.owner || 'unknown'}</span>
          </div>
        </div>

        <p class="consent-lead">
          <strong>{info.app.name}</strong> wants to sign you in to your Cyrus account on{' '}
          <strong>{hostOf(session.server)}</strong>.
        </p>
        <p class="hint">
          Tick what it may do. Untick anything you would rather not give; the app only gets what
          is left. You can revoke it later from the Apps page.
        </p>

        <div class="consent-perms">
          {perms.map((perm) => {
            const on = chosen.includes(perm)
            return (
              <label class={`consent-perm ${on ? 'on' : ''}`} key={perm}>
                <input
                  type="checkbox"
                  checked={on}
                  disabled={busy}
                  onChange={() => togglePerm(perm)}
                />
                <span class="consent-perm-text">
                  <strong>{PERM_LABELS[perm] || perm}</strong>
                  <span>{info.permissions?.[perm] || ''}</span>
                </span>
              </label>
            )
          })}
        </div>

        <p class="hint consent-back">
          After you choose, you'll be sent back to <code>{hostOf(info.redirect_uri)}</code>.
        </p>

        {actionError && <div class="banner banner-warn">{actionError}</div>}

        <div class="row-actions consent-actions">
          <button
            type="button"
            class="btn primary"
            disabled={busy || !chosen.length}
            onClick={approve}
          >
            {busy ? 'Allowing…' : `Allow ${info.app.name}`}
          </button>
          <button type="button" class="btn ghost" disabled={busy} onClick={deny}>
            Deny
          </button>
        </div>

        <p class="hint consent-fine">
          Not you? Close this tab, or sign out in Cyrus and come back to the same link.
        </p>
      </div>
    </div>
  )
}
