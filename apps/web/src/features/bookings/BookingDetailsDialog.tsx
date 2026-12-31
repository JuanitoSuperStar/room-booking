import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { CalendarDownload } from './CalendarDownload'
import { RescheduleForm } from './RescheduleForm'
import { Dialog } from '../../shared/ui/Dialog'
import { SessionExpired } from '../availability/availability'
import { bookingDateLabel, bookingTitle, BookingRequestError, cancelBooking, type UpcomingBooking } from './booking'

export function BookingDetailsDialog({ booking, upcoming, checking, failed, onClose, onRescheduled, onCanceled, onRefresh, onSessionExpired, fallbackFocusRef, children }: {
  children?: ReactNode
  booking: UpcomingBooking & { status?: string }
  upcoming: boolean
  checking: boolean
  failed: boolean
  onClose: () => void
  onRescheduled: () => void
  onCanceled: (booking: UpcomingBooking) => void
  onRefresh: () => void
  onSessionExpired: () => void
  fallbackFocusRef: RefObject<HTMLElement | null>
}) {
  const [editing, setEditing] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  const keepBooking = useRef<HTMLButtonElement>(null)
  const canCancel = upcoming && !checking && !failed

  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => { if (confirm) keepBooking.current?.focus() }, [confirm])

  async function submitCancellation() {
    if (!canCancel || request.current) return
    const controller = new AbortController()
    request.current = controller
    setSubmitting(true)
    setError('')
    try {
      await cancelBooking(booking.id, controller.signal)
      if (!controller.signal.aborted) onCanceled(booking)
    } catch (cause) {
      if (controller.signal.aborted) return
      if (cause instanceof SessionExpired) {
        onSessionExpired()
        return
      }
      setError(cause instanceof BookingRequestError
        ? cause.message
        : 'Unable to confirm cancellation. Check the refreshed list before trying again.')
      onRefresh()
    } finally {
      request.current = null
      if (!controller.signal.aborted) setSubmitting(false)
    }
  }

  return (
    <Dialog open title={editing ? 'Reschedule booking' : confirm ? 'Cancel this reservation?' : 'Booking details'} onClose={onClose} closeDisabled={submitting} fallbackFocusRef={fallbackFocusRef}>
      {editing ? <RescheduleForm booking={booking} onClose={() => setEditing(false)} onLock={setSubmitting}
        onSaved={onRescheduled} onRefresh={onRefresh} onSessionExpired={onSessionExpired} /> : <>
      <div className="dialog-body">
        <div className="booking-details-summary">
          <h3>{bookingTitle(booking)}</h3>
          <p>{booking.roomName}</p>
          <p>{bookingDateLabel(booking.date)}</p>
          <p>{booking.startTime}–{booking.endTime} · {booking.durationMinutes} minutes</p>
        </div>
        {!confirm && children}
        {!confirm && !checking && !failed && (upcoming || booking.status === 'completed' || booking.status === 'in_progress') &&
          <CalendarDownload id={booking.id} seriesId={booking.seriesId} hasTitle={!!booking.title} onRefresh={onRefresh} onSessionExpired={onSessionExpired} />}
        {confirm && <p className="booking-summary">This will release your reservation. Availability depends on the room schedule.</p>}
        {checking && <p className="muted" role="status">Checking booking status…</p>}
        {failed && <div className="message failure"><p role="alert">Unable to refresh your bookings.</p><button className="quiet" type="button" onClick={onRefresh} disabled={submitting}>Retry</button></div>}
        {!checking && !failed && !canCancel && <p className="booking-summary">This booking is no longer available for cancellation.</p>}
        {error && <p className="booking-error" role="alert">{error}</p>}
      </div>
      <div className="dialog-actions">
        {confirm ? (
          <>
            <button ref={keepBooking} className="quiet" type="button" disabled={submitting} onClick={() => setConfirm(false)}>Keep booking</button>
            <button className="destructive" type="button" disabled={!canCancel || submitting} onClick={submitCancellation}>{submitting ? 'Canceling…' : 'Cancel reservation'}</button>
          </>
        ) : (
          <>
            <button className="quiet" type="button" onClick={onClose}>Close</button>
            <button className="primary" type="button" disabled={!canCancel} onClick={() => setEditing(true)}>Reschedule</button>
            <button className="destructive" type="button" disabled={!canCancel} onClick={() => { setError(''); setConfirm(true) }}>{booking.seriesId ? 'Cancel this booking' : 'Cancel booking'}</button>
          </>
        )}
      </div>
      </>}
    </Dialog>
  )
}
