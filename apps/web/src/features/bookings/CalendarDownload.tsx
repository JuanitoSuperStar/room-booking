import { useEffect, useRef, useState } from 'react'

export function CalendarDownload({ id, seriesId, hasTitle, onRefresh, onSessionExpired }: {
  id?: string
  seriesId?: string
  hasTitle: boolean
  onRefresh: () => void
  onSessionExpired: () => void
}) {
  const [wholeSeries, setWholeSeries] = useState(!id)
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
      const path = wholeSeries
        ? '/api/booking-series/' + encodeURIComponent(seriesId!) + '/calendar.ics'
        : '/api/bookings/' + encodeURIComponent(id!) + '/calendar.ics'
      const response = await fetch(path + (includeTitle ? '?includeTitle=true' : ''), {
        signal: controller.signal, cache: 'no-store',
      })
      if (controller.signal.aborted) return
      if (response.status === 401) return onSessionExpired()
      if (response.status === 400) {
        return setError('This calendar file cannot represent the requested dates.')
      }
      if (response.status === 404 || response.status === 409) {
        setError(wholeSeries ? 'This series is no longer available for export.' : 'This booking is no longer available for export.')
        return onRefresh()
      }
      if (response.status !== 200 || !/^text\/calendar(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')) {
        throw new Error('Invalid calendar response')
      }
      const file = await response.blob()
      if (controller.signal.aborted) return
      if (!file.size) throw new Error('Empty calendar response')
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

  function changeScope(value: boolean) {
    setWholeSeries(value)
    setIncludeTitle(false)
    setError('')
  }

  return <section aria-label="Calendar export">
    {id && seriesId && <fieldset disabled={busy}>
      <legend>Calendar download</legend>
      <label><input type="radio" name="calendar-scope" checked={!wholeSeries} onChange={() => changeScope(false)} /> This booking</label>
      <label><input type="radio" name="calendar-scope" checked={wholeSeries} onChange={() => changeScope(true)} /> Entire series</label>
    </fieldset>}
    <p className="muted">This file is a snapshot. Download it again after changes and update your calendar manually.</p>
    {seriesId && <p className="muted">Importing both a booking and its series can create duplicates. After a change, you may need to remove earlier entries manually.</p>}
    {hasTitle && <>
      <label><input type="checkbox" disabled={busy} checked={includeTitle}
        onChange={event => setIncludeTitle(event.target.checked)} /> Include private title</label>
      <p className="muted">If you import a booking with its private title, that title may remain visible in your calendar even after you import a version with a generic title. Remove the earlier entry from your calendar to hide it.</p>
    </>}
    <button type="button" className="quiet" disabled={busy} onClick={download}>
      {busy ? 'Downloading…' : wholeSeries ? 'Download series (.ics)' : 'Download calendar (.ics)'}
    </button>
    {error && <p className="booking-error" role="alert">{error}</p>}
  </section>
}
