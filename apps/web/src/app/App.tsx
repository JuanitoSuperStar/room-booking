import { Mountain } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { RoomAvailability } from '../features/availability/RoomAvailability'

const statusText = {
  pending: 'Checking the API…',
  online: 'API connected',
  offline: 'The API is unavailable',
}

type SessionStatus = 'loading' | 'signed-in' | 'signed-out' | 'unavailable'

export function App() {
  const [status, setStatus] = useState<keyof typeof statusText>('pending')
  const [session, setSession] = useState<SessionStatus>('loading')
  const [expired, setExpired] = useState(false)

  const onSessionExpired = useCallback(() => {
    setExpired(true)
    setSession('signed-out')
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller

    async function checkApi() {
      try {
        const response = await fetch('/api/health', { signal })
        const result = response.ok ? await response.json() : null
        if (!signal.aborted) setStatus(result?.status === 'ok' ? 'online' : 'offline')
      } catch {
        if (!signal.aborted) setStatus('offline')
      }
    }

    async function checkSession() {
      try {
        const response = await fetch('/api/auth/me', { signal, cache: 'no-store' })
        if (signal.aborted) return
        if (response.ok) setSession('signed-in')
        else setSession(response.status === 401 ? 'signed-out' : 'unavailable')
      } catch {
        if (!signal.aborted) setSession('unavailable')
      }
    }

    function refreshRestoredPage(event: PageTransitionEvent) {
      if (event.persisted) void checkSession()
    }

    void checkApi()
    void checkSession()
    window.addEventListener('pageshow', refreshRestoredPage)
    return () => {
      window.removeEventListener('pageshow', refreshRestoredPage)
      controller.abort()
    }
  }, [])

  return (
    <div className="workspace">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><Mountain aria-hidden="true" /></span>
          <span>Room Booking</span>
        </div>
        {session === 'signed-in' && (
          <form action="/api/auth/logout" method="post">
            <button className="quiet" type="submit">Sign out</button>
          </form>
        )}
      </header>
      {session === 'signed-in' ? <RoomAvailability onSessionExpired={onSessionExpired} /> : (
        <main className="login">
          <section className="hero">
            <div className="hero-content"><h1>Room <em>Booking</em></h1></div>
          </section>
          <div className="login-panel">
            <h2>Sign in to Room Booking</h2>
            {session === 'loading' && <p role="status">Checking your session…</p>}
            {session === 'unavailable' && <p role="status">Sign-in is unavailable.</p>}
            {session === 'signed-out' && (
              <>
                {expired && <p role="status">Your session has expired. Please sign in again.</p>}
                <form action="/api/auth/login" method="post">
                  <button className="primary" type="submit">Continue with Keycloak</button>
                </form>
              </>
            )}
          </div>
        </main>
      )}
      <footer>
        <p className="status" data-status={status} role="status">{statusText[status]}</p>
        <a href="/api/docs">Explore the API</a>
      </footer>
    </div>
  )
}
