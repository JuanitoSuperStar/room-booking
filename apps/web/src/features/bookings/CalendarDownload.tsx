import { useEffect, useRef, useState } from 'react'

export function CalendarDownload({ id, hasTitle, onRefresh, onSessionExpired }: {
  id: string
  hasTitle: boolean
  onRefresh: () => void
  onSessionExpired: () => void
}) {
  const [includeTitle, setIncludeTitle] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)

  useEffect(() => () => request.current?.abort(), [])

  async function download() {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError('')
    setIncludeTitle(false)
    try {
      const path = '/api/bookings/' + encodeURIComponent(id) + '/calendar.ics'
      const response = await fetch(path + (includeTitle ? '?includeTitle=true' : ''), {
        signal: controller.signal, cache: 'no-store',
      })
      if (controller.signal.aborted) return
      if (response.status === 401) return onSessionExpired()
      if (response.status === 400) {
        return setError('This booking cannot be represented in the calendar file.')
      }
      if (response.status === 404 || response.status === 409) {
        setError('This booking is no longer available for export.')
        return onRefresh()
      }
      if (!response.ok || !/^text\/calendar(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')) {
        throw new Error('Invalid calendar response')
      }
      const file = await response.blob()
      if (controller.signal.aborted) return
      const url = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = url
      link.download = 'room-booking.ics'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      if (!controller.signal.aborted) setError('Unable to download the calendar file. Try again.')
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <section aria-label="Calendar export">
    <p className="muted">This file is a snapshot. Download it again after changes and update your calendar manually.</p>
    {hasTitle && <>
      <label><input type="checkbox" disabled={busy} checked={includeTitle}
        onChange={event => setIncludeTitle(event.target.checked)} /> Include private title</label>
      <p className="muted">An imported private title may remain visible after a generic import. Remove the earlier entry to hide it.</p>
    </>}
    <button type="button" className="quiet" disabled={busy} onClick={download}>
      {busy ? 'Downloading…' : 'Download calendar (.ics)'}
    </button>
    {error && <p className="booking-error" role="alert">{error}</p>}
  </section>
}
