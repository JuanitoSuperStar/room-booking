import { useCallback, useEffect, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useMatch } from 'react-router-dom'
import { AdminUsers } from '../features/admin/AdminUsers'
import { AdminOperations } from '../features/admin/AdminOperations'
import { RoomReports } from '../features/reports/RoomReports'
import { AdminRooms } from '../features/rooms-admin/AdminRooms'
import { RoomAvailability, type AvailabilityMemory } from '../features/availability/RoomAvailability'
import { Dashboard } from '../features/dashboard/Dashboard'
import { SeriesRecovery, useSeriesConfirmation } from '../features/bookings/SeriesConfirmation'
import { MyBookings } from '../features/bookings/MyBookings'
import { Notifications } from '../features/notifications/Notifications'
import { NotificationsProvider, useNotifications } from '../features/notifications/NotificationsProvider'
import { ScheduleRefreshContext } from '../shared/useScheduleRefresh'
import { ToastProvider } from '../shared/ui/Toast'
import { Brand, WorkspaceFooter, WorkspaceShell, type ApiStatus } from './WorkspaceShell'
import { clearReturnPath, readReturnPath, rememberReturnPath } from './returnPath'
import { canReadReports, isAdministrator, readWorkspaceIdentity, workspaceIdentityKey, type WorkspaceIdentity } from './session'

type Session =
  | { status: 'loading' | 'signed-out' | 'unavailable' }
  | { status: 'signed-in'; identity: WorkspaceIdentity }

function HomeRedirect() {
  const [destination] = useState(readReturnPath)
  useEffect(clearReturnPath, [])
  return <Navigate to={destination} replace />
}

function ProtectedWorkspace({ identity, status, checkingSession, onSeriesChanged, appearance, onAppearance, onSessionExpired, onPermissionDenied }: {
  identity: WorkspaceIdentity
  status: ApiStatus
  checkingSession: boolean
  onSeriesChanged: () => void
  appearance: string
  onAppearance: (value: string) => void
  onSessionExpired: () => void
  onPermissionDenied: () => void
}) {
  const { refresh } = useNotifications()
  const series = useSeriesConfirmation(onSessionExpired, () => {
    refresh()
    onSeriesChanged()
  })
  const availability = useRef<AvailabilityMemory | null>(null)
  const adminVisible = !!useMatch('/admin/users')
  const scheduleVisible = !!useMatch('/admin/rooms/:roomId/schedule')
  const roomsVisible = !!useMatch('/admin/rooms') || scheduleVisible
  return (
    <WorkspaceShell identity={identity} status={status} appearance={appearance} onAppearance={onAppearance}>
      <SeriesRecovery series={series} />
      <Routes>
        <Route path="/" element={<HomeRedirect />} />
        <Route path="/dashboard" element={<Dashboard onSessionExpired={onSessionExpired} />} />
        <Route path="/bookings" element={<MyBookings series={series} onSessionExpired={onSessionExpired} onBookingChanged={refresh} />} />
        <Route path="/availability" element={<RoomAvailability series={series} memory={availability} onSessionExpired={onSessionExpired} onBookingChanged={refresh} />} />
        <Route path="/notifications" element={<Notifications onSessionExpired={onSessionExpired} />} />
        <Route path="/admin/bookings" element={<></>} />
        <Route path="/admin/reports" element={canReadReports(identity)
          ? <RoomReports active={!checkingSession} onSessionExpired={onSessionExpired} onPermissionDenied={onPermissionDenied} />
          : <main><div className="dashboard-body"><section className="admin-access-panel">
            <h1>Access denied</h1><p>Reporting permission is required.</p>
          </section></div></main>} />
        <Route path="/admin/audit" element={<></>} />
        <Route path="/admin/users" element={<></>} />
        <Route path="/admin/rooms/:roomId/schedule" element={<></>} />
        <Route path="/admin/rooms" element={<></>} />
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
      <AdminOperations allowed={isAdministrator(identity)} active={!checkingSession}
        onSessionExpired={onSessionExpired} onPermissionDenied={onPermissionDenied} onChanged={refresh} />
      <AdminUsers allowed={isAdministrator(identity)} employeeId={identity.employeeId} visible={adminVisible}
        active={adminVisible && !checkingSession} onSessionExpired={onSessionExpired} onPermissionDenied={onPermissionDenied} />
      <AdminRooms allowed={isAdministrator(identity)} visible={roomsVisible}
        active={roomsVisible && !checkingSession} onSessionExpired={onSessionExpired} onPermissionDenied={onPermissionDenied} />
    </WorkspaceShell>
  )
}

function readAppearance() {
  try {
    const value = window.localStorage.getItem('room-booking.appearance')
    if (value === 'light' || value === 'dark') return value
  } catch {
    // Browsers may block storage.
  }
  return 'system'
}

export function App() {
  const [appearance, setAppearance] = useState(readAppearance)
  useEffect(() => {
    const root = document.documentElement
    const previous = root.style.colorScheme
    root.style.colorScheme = appearance === 'system' ? 'light dark' : appearance
    return () => { root.style.colorScheme = previous }
  }, [appearance])

  function changeAppearance(value: string) {
    setAppearance(value)
    try {
      window.localStorage.setItem('room-booking.appearance', value)
    } catch {
      // The current session can still use the selected scheme.
    }
  }

  const location = useLocation()
  const [status, setStatus] = useState<ApiStatus>('pending')
  const [session, setSession] = useState<Session>({ status: 'loading' })
  const [expired, setExpired] = useState(false)
  const [sessionAttempt, setSessionAttempt] = useState(0)
  const [scheduleRevision, setScheduleRevision] = useState(0)
  const [checkingSession, setCheckingSession] = useState(false)
  const previousFocus = useRef<HTMLElement | null>(null)
  const identityKey = useRef<string | null>(null)
  const sessionRequest = useRef<AbortController | null>(null)
  const sessionCheck = useRef<(() => Promise<void>) | null>(null)

  const onSessionExpired = useCallback(() => {
    sessionRequest.current?.abort()
    sessionRequest.current = null
    identityKey.current = null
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
          if (response.status === 401 && identityKey.current) setExpired(true)
          identityKey.current = null
          setSession({ status: response.status === 401 ? 'signed-out' : 'unavailable' })
          return
        }
        const identity = readWorkspaceIdentity(await response.json())
        if (signal.aborted) return
        const key = workspaceIdentityKey(identity)
        if (identityKey.current === key) {
          setScheduleRevision(value => value + 1)
        }
        identityKey.current = key
        setExpired(false)
        setSession({ status: 'signed-in', identity })
      } catch {
        if (!signal.aborted) {
          identityKey.current = null
          setSession({ status: 'unavailable' })
        }
      } finally {
        if (sessionRequest.current === controller) sessionRequest.current = null
        if (!signal.aborted) setCheckingSession(false)
      }
    }
    function onForeground() {
      if (document.visibilityState === 'visible') {
        if (!sessionRequest.current && document.activeElement instanceof HTMLElement) previousFocus.current = document.activeElement
        void checkSession()
      }
    }
    sessionCheck.current = checkSession
    void checkSession()
    document.addEventListener('visibilitychange', onForeground)
    window.addEventListener('focus', onForeground)
    return () => {
      sessionRequest.current?.abort()
      sessionRequest.current = null
      sessionCheck.current = null
      document.removeEventListener('visibilitychange', onForeground)
      window.removeEventListener('focus', onForeground)
    }
  }, [sessionAttempt])

  const onPermissionDenied = useCallback(() => { void sessionCheck.current?.() }, [])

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
              <ToastProvider key={workspaceIdentityKey(session.identity)}>
                <NotificationsProvider onSessionExpired={onSessionExpired}>
                  <ProtectedWorkspace onSeriesChanged={() => setScheduleRevision(value => value + 1)} appearance={appearance} onAppearance={changeAppearance} identity={session.identity} status={status} checkingSession={checkingSession}
                    onSessionExpired={onSessionExpired} onPermissionDenied={onPermissionDenied} />
                </NotificationsProvider>
              </ToastProvider>
            </ScheduleRefreshContext.Provider>
          </div>
        </>
      ) : (
        <>
          <header className="topbar"><Brand /></header>
          <main className="login">
            <div className="welcome-photo" role="img" aria-label="A meeting room overlooking the mountains of La Paz" />
            <div className="login-panel">
              <h1>Room <em>Booking</em></h1>
              <p>Find a room, book a time and manage your reservations.</p>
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
