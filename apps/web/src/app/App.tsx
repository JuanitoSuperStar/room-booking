import { useCallback, useEffect, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { RoomAvailability } from '../features/availability/RoomAvailability'
import { Dashboard } from '../features/dashboard/Dashboard'
import { MyBookings } from '../features/bookings/MyBookings'
import { ScheduleRefreshContext } from '../shared/useScheduleRefresh'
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
  const [scheduleRevision, setScheduleRevision] = useState(0)
  const [checkingSession, setCheckingSession] = useState(false)
  const previousFocus = useRef<HTMLElement | null>(null)
  const employee = useRef<string | null>(null)
  const sessionRequest = useRef<AbortController | null>(null)

  const onSessionExpired = useCallback(() => {
    sessionRequest.current?.abort()
    employee.current = null
    setCheckingSession(false)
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
    async function checkSession() {
      sessionRequest.current?.abort()
      const controller = new AbortController()
      sessionRequest.current = controller
      const { signal } = controller
      setCheckingSession(true)
      try {
        const response = await fetch('/api/auth/me', { signal, cache: 'no-store' })
        if (signal.aborted) return
        if (!response.ok) {
          if (response.status === 401 && employee.current) setExpired(true)
          employee.current = null
          setSession({ status: response.status === 401 ? 'signed-out' : 'unavailable' })
          return
        }
        const { employeeId } = await response.json()
        if (typeof employeeId !== 'string' || !employeeId) throw new Error('Missing employee identity')
        if (signal.aborted) return
        if (employee.current === employeeId) {
          setScheduleRevision(value => value + 1)
        }
        employee.current = employeeId
        setExpired(false)
        setSession({ status: 'signed-in', employeeId })
      } catch {
        if (!signal.aborted) {
          employee.current = null
          setSession({ status: 'unavailable' })
        }
      } finally {
        if (!signal.aborted) setCheckingSession(false)
      }
    }
    function onVisible() {
      if (document.visibilityState === 'visible') {
        if (document.activeElement instanceof HTMLElement) previousFocus.current = document.activeElement
        void checkSession()
      }
    }
    void checkSession()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      sessionRequest.current?.abort()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [sessionAttempt])

  useEffect(() => {
    if (checkingSession) return
    if (previousFocus.current?.isConnected) previousFocus.current.focus()
    previousFocus.current = null
  }, [checkingSession])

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
        <>
          {checkingSession && <p className="message" role="status">Checking your session…</p>}
          <div hidden={checkingSession} inert={checkingSession}>
            <ScheduleRefreshContext.Provider value={scheduleRevision}>
              <ToastProvider key={session.employeeId}>
                <WorkspaceShell employeeId={session.employeeId} status={status}>
                  <Routes>
                    <Route path="/" element={<HomeRedirect />} />
                    <Route path="/dashboard" element={<Dashboard onSessionExpired={onSessionExpired} />} />
                    <Route path="/bookings" element={<MyBookings onSessionExpired={onSessionExpired} />} />
                    <Route path="/availability" element={<RoomAvailability onSessionExpired={onSessionExpired} />} />
                    <Route path="*" element={<Navigate to="/dashboard" replace />} />
                  </Routes>
                </WorkspaceShell>
              </ToastProvider>
            </ScheduleRefreshContext.Provider>
          </div>
        </>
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
