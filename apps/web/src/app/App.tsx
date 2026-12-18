import { useEffect, useState } from 'react'

const statusText = {
  pending: 'Checking the API…',
  online: 'API connected',
  offline: 'The API is unavailable',
}

type SessionStatus = 'loading' | 'signed-in' | 'signed-out' | 'unavailable'

export function App() {
  const [status, setStatus] = useState<keyof typeof statusText>('pending')
  const [session, setSession] = useState<SessionStatus>('loading')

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
    <main className="workspace">
      <h1>Room Booking</h1>
      <p className="status" data-status={status} role="status">{statusText[status]}</p>
      {session === 'loading' && <p role="status">Checking your session…</p>}
      {session === 'unavailable' && <p role="status">Sign-in is unavailable.</p>}
      {session === 'signed-out' && (
        <form action="/api/auth/login" method="post">
          <button type="submit">Sign in</button>
        </form>
      )}
      {session === 'signed-in' && (
        <form action="/api/auth/logout" method="post">
          <p role="status">Signed in</p>
          <button type="submit">Sign out</button>
        </form>
      )}
      <p><a href="/api/docs">Explore the API</a></p>
    </main>
  )
}
