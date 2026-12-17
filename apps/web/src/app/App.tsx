import { useEffect, useState } from 'react'

const statusText = {
  pending: 'Checking the API…',
  online: 'API connected',
  offline: 'The API is unavailable',
}

export function App() {
  const [status, setStatus] = useState<keyof typeof statusText>('pending')

  useEffect(() => {
    const controller = new AbortController()

    async function checkApi() {
      try {
        const response = await fetch('/api/health', { signal: controller.signal })
        const result = response.ok ? await response.json() : null
        if (!controller.signal.aborted) setStatus(result?.status === 'ok' ? 'online' : 'offline')
      } catch {
        if (!controller.signal.aborted) setStatus('offline')
      }
    }

    void checkApi()
    return () => controller.abort()
  }, [])

  return (
    <main className="workspace">
      <h1>Room Booking</h1>
      <p className="status" data-status={status} role="status">{statusText[status]}</p>
      <a href="/api/docs">Explore the API</a>
    </main>
  )
}
