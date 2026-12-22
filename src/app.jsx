import { useState } from 'preact/hooks'
import AuthScreen from './components/AuthScreen.jsx'
import Workspace from './components/Workspace.jsx'
import { loadSession, saveSession, clearSession } from './storage.js'

export default function App() {
  const [session, setSession] = useState(loadSession())
  const [notice, setNotice] = useState(null)

  function handleLogin(next) {
    saveSession(next)
    setNotice(null)
    setSession(next)
  }

  function handleLogout() {
    clearSession()
    setNotice(null)
    setSession(null)
  }

  function handleExpire(message) {
    clearSession()
    setNotice(message)
    setSession(null)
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
