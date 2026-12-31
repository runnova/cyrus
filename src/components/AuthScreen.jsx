import { useState } from 'preact/hooks'
import { createApi } from '../api.js'
import { DEFAULT_SERVER, serverOverride, normalizeServer } from '../storage.js'
import { validUsername } from '../format.js'

const SERVER_KEY = 'cyrus.server'

function rememberedServer() {
  const override = serverOverride()
  if (override) return override
  try {
    return normalizeServer(localStorage.getItem(SERVER_KEY)) || DEFAULT_SERVER
  } catch {
    return DEFAULT_SERVER
  }
}

function loginError(err) {
  if (err?.code === 'turnstile') return 'Human verification failed. Try again.'
  if (err?.status === 0) return 'Could not reach that server. Is Cyrus running?'
  if (err?.status === 401) return 'Wrong username or password.'
  if (err?.status === 409) return 'Too many active sessions. Log out somewhere else first.'
  if (err?.status === 429) return 'Rate limited. Try again in a little while.'
  if (err?.status === 403) return 'This account is banned.'
  return err?.message || 'Login failed.'
}

function registerError(err) {
  if (err?.code === 'turnstile') return 'Human verification failed. Try again.'
  if (err?.status === 0) return 'Could not reach that server. Is Cyrus running?'
  if (err?.status === 400) return 'Check the fields: username 2-30 chars, valid email, password 8+ chars.'
  if (err?.status === 409) {
    if (/username/i.test(err.message)) return 'That username is taken.'
    if (/email/i.test(err.message)) return 'That email is already registered.'
    return err.message
  }
  if (err?.status === 429) return 'Rate limited: registration allows 3 tries a day per email and IP.'
  if (err?.status === 403 && /invite/i.test(err.message)) return 'That invite code is not valid, already used, or revoked.'
  if (err?.status === 403) return 'Registration is not allowed for that username or email.'
  return err?.message || 'Registration failed.'
}

export default function AuthScreen({ notice, onLogin }) {
  const [server, setServer] = useState(rememberedServer)
  const [mode, setMode] = useState('login')
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [invite, setInvite] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')

  function switchMode(next) {
    setMode(next)
    setError('')
    setInfo('')
  }

  async function submit(event) {
    event.preventDefault()
    if (busy) return

    const serverUrl = normalizeServer(server)
    const name = username.trim()
    const mail = email.trim()

    if (!serverUrl) {
      setError('Enter the Cyrus server address.')
      return
    }
    if (!name || !password) {
      setError('Username and password are both needed.')
      return
    }
    if (mode === 'register') {
      if (!validUsername(name)) {
        setError('Usernames are 2-30 characters: letters, numbers, _ . -')
        return
      }
      if (!mail) {
        setError('An email is needed to register.')
        return
      }
      if (password.length < 8 || password.length > 100) {
        setError('Passwords must be 8-100 characters.')
        return
      }
      if (!invite.trim()) {
        setError('This server is invite only. Enter the invite code from its admin.')
        return
      }
    }

    setBusy(true)
    setError('')
    try {
      const api = createApi(serverUrl, null)
      if (mode === 'register') {
        await api.register(mail, name, password, invite.trim())
        try {
          localStorage.setItem(SERVER_KEY, serverUrl)
        } catch {
        }
        setMode('login')
        setPassword('')
        setEmail('')
        setInvite('')
        setInfo(`Account created. Log in as ${name}.`)
      } else {
        const result = await api.login(name, password)
        try {
          localStorage.setItem(SERVER_KEY, serverUrl)
        } catch {
        }
        onLogin({ server: serverUrl, token: result.token, expiry: result.expiry })
      }
    } catch (err) {
      setError(mode === 'register' ? registerError(err) : loginError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div class="auth-screen">
      <div class="auth-card">
        <div className="data advert y">
          <div class="brand brand-large">
            <img src="cyrus.png" alt="" />
          </div>
          <p class="auth-tagline">
            Storage, presence and peer-to-peer calling on your own Cyrus server.
          </p>

        </div>
        <div className="fill y data">
          {notice && <div class="banner banner-warn">{notice}</div>}
        {info && <div class="banner banner-good">{info}</div>}
        {error && <div class="banner banner-bad">{error}</div>}

        <label class="field">
          <span>Server</span>
          <input
            type="url"
            value={server}
            onInput={(event) => setServer(event.currentTarget.value)}
            placeholder={DEFAULT_SERVER}
            spellcheck={false}
            autocomplete="url"
          />
        </label>

        <div class="tabs" role="tablist">
          <button
            type="button"
            class={`tab ${mode === 'login' ? 'active' : ''}`}
            onClick={() => switchMode('login')}
          >
            Log in
          </button>
          <button
            type="button"
            class={`tab ${mode === 'register' ? 'active' : ''}`}
            onClick={() => switchMode('register')}
          >
            Register
          </button>
        </div>

        <form onSubmit={submit}>
          <label class="field">
            <span>Username</span>
            <input
              value={username}
              onInput={(event) => setUsername(event.currentTarget.value)}
              autocomplete="username"
              spellcheck={false}
              placeholder="your username"
            />
          </label>

          {mode === 'register' && (
            <label class="field">
              <span>Email</span>
              <input
                type="email"
                value={email}
                onInput={(event) => setEmail(event.currentTarget.value)}
                autocomplete="email"
                spellcheck={false}
                placeholder="you@example.com"
              />
            </label>
          )}

          {mode === 'register' && (
            <label class="field">
              <span>Invite code</span>
              <input
                value={invite}
                onInput={(event) => setInvite(event.currentTarget.value)}
                autocomplete="off"
                spellcheck={false}
                placeholder="from the server admin"
              />
            </label>
          )}

          <label class="field">
            <span>Password</span>
            <input
              type="password"
              value={password}
              onInput={(event) => setPassword(event.currentTarget.value)}
              autocomplete={mode === 'login' ? 'current-password' : 'new-password'}
              placeholder={mode === 'register' ? 'at least 8 characters' : '••••••••'}
            />
          </label>

          <button class="btn primary wide" type="submit" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Create account'}
          </button>
        </form>

        <p class="auth-hint">
          {mode === 'login'
            ? 'Don’t have an account yet? Register on the same server.'
            : 'Registering creates the account on the server above and needs an invite code from its admin. Logins and calls are peer to peer after that.'}
        </p>
      </div>
        </div>

    </div>
  )
}
