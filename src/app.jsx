import { useEffect, useState } from 'preact/hooks'
import AuthScreen from './components/AuthScreen.jsx'
import ConsentScreen, { clearAuthorizeURL, readAuthorizeParams } from './components/ConsentScreen.jsx'
import Workspace from './components/Workspace.jsx'
import { loadSession, saveSession, clearSession, serverOverride } from './storage.js'
import { clearPushAuth } from './push.js'
import { unlockSounds } from './sounds.js'

const AUTHORIZE_NOTICE = 'Sign in to continue to the app that sent you here.'

function initialSession() {
  const session = loadSession()
  const override = serverOverride()
  if (override && session && session.server !== override) return null
  return session
}

export default function App() {
  const [session, setSession] = useState(initialSession)
  const [notice, setNotice] = useState(null)
  const [authorize, setAuthorize] = useState(() => readAuthorizeParams())

  useEffect(() => {
    function onHashChange() {
      setAuthorize(readAuthorizeParams())
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  useEffect(() => {
    function prime() {
      unlockSounds()
      window.removeEventListener('pointerdown', prime, true)
      window.removeEventListener('keydown', prime, true)
    }
    window.addEventListener('pointerdown', prime, true)
    window.addEventListener('keydown', prime, true)
    return () => {
      window.removeEventListener('pointerdown', prime, true)
      window.removeEventListener('keydown', prime, true)
    }
  }, [])

  function handleLogin(next) {
    saveSession(next)
    setNotice(null)
    setSession(next)
  }

  function handleLogout() {
    clearSession()
    clearPushAuth()
    setNotice(null)
    setSession(null)
  }

  function handleExpire(message) {
    clearSession()
    clearPushAuth()
    setNotice(message)
    setSession(null)
  }

  function cancelAuthorize() {
    clearAuthorizeURL()
    setAuthorize(null)
  }

  if (authorize) {
    if (session) {
      return (
        <ConsentScreen
          key={`${session.server}|${session.token}`}
          session={session}
          params={authorize}
          onExpire={handleExpire}
          onCancel={cancelAuthorize}
        />
      )
    }
    return <AuthScreen notice={notice || AUTHORIZE_NOTICE} onLogin={handleLogin} />
  }

  if (session) {
    return (
      <Workspace
        key={`${session.server}|${session.token}`}
        session={session}
        onLogout={handleLogout}
        onExpire={handleExpire}
      />
    )
  }

  return <AuthScreen notice={notice} onLogin={handleLogin} />
}
