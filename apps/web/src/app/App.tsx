import { useCallback, useEffect, useState } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { RoomAvailability } from '../features/availability/RoomAvailability'
import { Dashboard } from '../features/dashboard/Dashboard'
import { ToastProvider } from '../shared/ui/Toast'
import { Brand, WorkspaceFooter, WorkspaceShell, type ApiStatus } from './WorkspaceShell'
import { clearReturnPath, readReturnPath, rememberReturnPath } from './returnPath'

type Session =
  | { status: 'loading' | 'signed-out' | 'unavailable' }
  | { status: 'signed-in'; employeeId: string }

function HomeRedirect() {
  const [destination] = useState(readReturnPath)
  useEffect(clearReturnPath, [])
  return <Navigate to={destination} replace />
}

export function App() {
  const location = useLocation()
  const [status, setStatus] = useState<ApiStatus>('pending')
  const [session, setSession] = useState<Session>({ status: 'loading' })
  const [expired, setExpired] = useState(false)
  const [sessionAttempt, setSessionAttempt] = useState(0)

  const onSessionExpired = useCallback(() => {
    setExpired(true)
    setSession({ status: 'signed-out' })
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    fetch('/api/health', { signal }).then(async response => {
      const result = response.ok ? await response.json() : null
      if (!signal.aborted) setStatus(result?.status === 'ok' ? 'online' : 'offline')
    }).catch(() => {
      if (!signal.aborted) setStatus('offline')
    })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    fetch('/api/auth/me', { signal, cache: 'no-store' }).then(async response => {
      if (signal.aborted) return
      if (!response.ok) {
        setSession({ status: response.status === 401 ? 'signed-out' : 'unavailable' })
        return
      }
      const { employeeId } = await response.json()
      if (typeof employeeId !== 'string' || !employeeId) throw new Error('Missing employee identity')
      if (!signal.aborted) {
        setExpired(false)
        setSession({ status: 'signed-in', employeeId })
      }
    }).catch(() => {
      if (!signal.aborted) setSession({ status: 'unavailable' })
    })
    return () => controller.abort()
  }, [sessionAttempt])

  const retrySession = useCallback(() => {
    setSession({ status: 'loading' })
    setSessionAttempt(value => value + 1)
  }, [])

  useEffect(() => {
    function refreshRestoredPage(event: PageTransitionEvent) {
      if (event.persisted) retrySession()
    }
    window.addEventListener('pageshow', refreshRestoredPage)
    return () => window.removeEventListener('pageshow', refreshRestoredPage)
  }, [retrySession])

  return (
    <div className="workspace">
      {session.status === 'signed-in' ? (
        <ToastProvider>
          <WorkspaceShell employeeId={session.employeeId} status={status}>
            <Routes>
              <Route path="/" element={<HomeRedirect />} />
              <Route path="/dashboard" element={<Dashboard onSessionExpired={onSessionExpired} />} />
              <Route path="/availability" element={<RoomAvailability onSessionExpired={onSessionExpired} />} />
              <Route path="*" element={<Navigate to="/dashboard" replace />} />
            </Routes>
          </WorkspaceShell>
        </ToastProvider>
      ) : (
        <>
          <header className="topbar"><Brand /></header>
          <main className="login">
            <section className="hero">
              <div className="hero-content"><h1>Room <em>Booking</em></h1></div>
            </section>
            <div className="login-panel">
              <h2>Sign in to Room Booking</h2>
              {session.status === 'loading' && <p role="status">Checking your session…</p>}
              {session.status === 'unavailable' && (
                <>
                  <p role="alert">Sign-in is unavailable.</p>
                  <button className="quiet" type="button" onClick={retrySession}>Retry</button>
                </>
              )}
              {session.status === 'signed-out' && (
                <>
                  {expired && <p role="status">Your session has expired. Please sign in again.</p>}
                  <form action="/api/auth/login" method="post" onSubmit={() => rememberReturnPath(location.pathname + location.search)}>
                    <button className="primary" type="submit">Continue with Keycloak</button>
                  </form>
                </>
              )}
            </div>
          </main>
          <WorkspaceFooter status={status} />
        </>
      )}
    </div>
  )
}
