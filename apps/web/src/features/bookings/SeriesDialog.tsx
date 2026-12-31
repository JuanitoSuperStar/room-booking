import { useEffect, useRef, useState, type RefObject } from 'react'
import { CalendarDownload } from './CalendarDownload'
import { Dialog } from '../../shared/ui/Dialog'
import { getJson, SessionExpired } from '../availability/availability'
import { bookingDateLabel, BookingRequestError, previewCancellation, timeAfter, type CancellationPreview, type UpcomingBooking } from './booking'
import { SeriesRecovery, type SeriesConfirmation } from './SeriesConfirmation'

type SeriesDetail = {
  seriesId: string
  roomName: string
  pattern: { roomId: string; firstDate: string; endDate: string; startTime: string; durationMinutes: number; title: string | null }
  entries: { originalDate: string; excluded: boolean; booking: (UpcomingBooking & { status: string }) | null }[]
}

const officeDateTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/La_Paz', month: 'long', day: 'numeric', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const officeTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/La_Paz', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function Occurrences({ detail }: { detail: SeriesDetail }) {
  const { pattern, roomName, entries } = detail
  return <>
    <h3>{pattern.title || 'Room reservation'}</h3>
    <p>Weekly · {roomName} · {pattern.startTime}–{timeAfter(pattern.startTime, pattern.durationMinutes)}</p>
    <p>{bookingDateLabel(pattern.firstDate)} through {bookingDateLabel(pattern.endDate)}</p>
    <ol className="series-entries">
      {entries.map(({ originalDate, excluded, booking }) => {
        const moved = booking && (booking.date !== originalDate || booking.startTime !== pattern.startTime ||
          booking.roomId !== pattern.roomId || booking.durationMinutes !== pattern.durationMinutes)
        return <li key={originalDate}>
          <strong>{bookingDateLabel(originalDate)}</strong>
          {excluded ? <p>Excluded</p> : booking && <>
            <p>{moved && 'Moved to '}{bookingDateLabel(booking.date)} · {booking.roomName} · {booking.startTime}–{booking.endTime}</p>
            <span className="history-status" data-status={booking.status}>
              {booking.status === 'in_progress' ? 'In progress' : booking.status[0].toUpperCase() + booking.status.slice(1)}
            </span>
          </>}
        </li>
      })}
    </ol>
  </>
}

export function SeriesDialog({ seriesId, series, onClose, onSessionExpired, fallbackFocusRef }: {
  seriesId: string
  series: SeriesConfirmation
  onClose: () => void
  onSessionExpired: () => void
  fallbackFocusRef: RefObject<HTMLElement | null>
}) {
  const [detail, setDetail] = useState<SeriesDetail>()
  const [preview, setPreview] = useState<CancellationPreview>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [none, setNone] = useState(false)
  const request = useRef<AbortController | null>(null)
  const mounted = useRef(false)
  const focus = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    mounted.current = true
    const controller = new AbortController()
    setDetail(undefined)
    getJson<SeriesDetail>('/api/booking-series/' + encodeURIComponent(seriesId), controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (result.seriesId !== seriesId || !Array.isArray(result.entries)) throw new Error('Invalid series')
      setDetail(result)
    }).catch(cause => {
      if (controller.signal.aborted) return
      if (cause instanceof SessionExpired) onSessionExpired()
      else setError('Unable to load the series.')
    })
    return () => {
      mounted.current = false
      controller.abort()
      request.current?.abort()
    }
  }, [seriesId, attempt, onSessionExpired])

  function reset(message: string) {
    setPreview(undefined)
    setError(message)
    setAttempt(value => value + 1)
  }

  useEffect(() => {
    if (!preview || series.pending) return
    focus.current?.focus()
    const timer = window.setTimeout(() => reset('This preview expired. Review the remaining bookings again.'),
      Math.max(0, Date.parse(preview.expiresAt) - Date.now()))
    return () => window.clearTimeout(timer)
  }, [preview, series.pending])

  async function review() {
    if (request.current || series.pending) return
    const controller = new AbortController()
    request.current = controller
    setError('')
    setLoading(true)
    try {
      const result = await previewCancellation(seriesId, controller.signal)
      if (!controller.signal.aborted) setPreview(result)
    } catch (cause) {
      if (controller.signal.aborted) return
      if (cause instanceof SessionExpired) onSessionExpired()
      else if (cause instanceof BookingRequestError && cause.code === 'ACTION_UNAVAILABLE') {
        series.refresh?.()
        setNone(true)
        setAttempt(value => value + 1)
      } else setError(cause instanceof BookingRequestError ? cause.message : 'Unable to preview cancellation. Try again.')
    } finally {
      request.current = null
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  function confirm() {
    if (!preview || series.pending) return
    if (Date.parse(preview.expiresAt) <= Date.now()) return reset('This preview expired. Review the remaining bookings again.')
    series.send({
      operation: {
        seriesId, key: crypto.randomUUID(), body: { previewId: preview.previewId },
        revision: preview.revision, targets: preview.targets.map(target => target.bookingId),
      },
      onSuccess: () => { if (mounted.current) onClose() },
      onRejected: cause => {
        if (!mounted.current) return false
        reset(cause.message)
        return true
      },
    })
  }

  const remaining = !none && detail?.entries.some(entry => entry.booking?.status === 'upcoming')
  return <Dialog open title="Weekly series" onClose={onClose} fallbackFocusRef={fallbackFocusRef}>
    <div className="series-management">
      <div className="dialog-body">
        {series.pending ? <SeriesRecovery series={series} onLeave={onClose} /> : <>
          {error && <p className="booking-error" role="alert">{error}</p>}
          {preview ? <>
            <h3 ref={focus} tabIndex={-1}>Cancel {preview.targets.length} remaining {preview.targets.length === 1 ? 'booking' : 'bookings'}?</h3>
            <p>This will release the following reservations. Times are in Bolivia time.</p>
            <ol className="series-entries">
              {preview.targets.map(target => <li key={target.bookingId}>
                <strong>{officeDateTime.format(new Date(target.startsAt))}–{officeTime.format(new Date(target.endsAt))}</strong>
                <p>{target.roomName}</p>
              </li>)}
            </ol>
          </> : detail ? <>
            <Occurrences detail={detail} />
            <p>All times are in Bolivia time.</p>
            {detail.entries.some(entry => entry.booking && entry.booking.status !== 'canceled') &&
              <CalendarDownload seriesId={seriesId} hasTitle={!!detail.pattern.title} onSessionExpired={onSessionExpired}
                onRefresh={() => {
                  series.refresh?.()
                  reset('This series is no longer available for export.')
                }} />}
            {!remaining && <p role="status">No remaining bookings to cancel.</p>}
          </> : !error && <p role="status">Loading series…</p>}
        </>}
      </div>
      <div className="dialog-actions">
        <button type="button" className="quiet" onClick={onClose}>Close</button>
        {!series.pending && (preview ? <>
          <button type="button" className="quiet" onClick={() => setPreview(undefined)}>Keep bookings</button>
          <button type="button" className="destructive" onClick={confirm}>Confirm cancellation</button>
        </> : remaining ? <button type="button" className="destructive" disabled={loading} onClick={review}>
          {loading ? 'Checking…' : 'Cancel remaining bookings'}
        </button> : !detail && error && <button type="button" className="quiet" onClick={() => reset('')}>Retry</button>)}
      </div>
    </div>
  </Dialog>
}
