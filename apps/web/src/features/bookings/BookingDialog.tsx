import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { dateLabel, SessionExpired, type Availability } from '../availability/availability'
import { Dialog } from '../../shared/ui/Dialog'
import { BookingRequestError, canReserve, createBooking, durations, timeAfter, type Booking, type BookingTarget, type Duration } from './booking'

export function BookingDialog({ target, schedule, loading, failed, onClose, onRefresh, onConfirmed, onSessionExpired, fallbackFocusRef }: {
  target: BookingTarget
  schedule?: Availability
  loading: boolean
  failed: boolean
  onClose: () => void
  onRefresh: () => void
  onConfirmed: (booking: Booking) => void
  onSessionExpired: () => void
  fallbackFocusRef: RefObject<HTMLElement | null>
}) {
  const [startTime, setStartTime] = useState(target.startTime)
  const [duration, setDuration] = useState<Duration>(30)
  const [title, setTitle] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)

  useEffect(() => () => request.current?.abort(), [])

  const valid = canReserve(schedule, startTime, duration)
  const slots = schedule?.slots ?? []
  const containsStart = slots.some(slot => slot.startTime === startTime)
  const waiting = submitting || loading

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!valid || waiting || failed || request.current) return
    const controller = new AbortController()
    request.current = controller
    setSubmitting(true)
    setError('')
    try {
      const confirmed = await createBooking({
        roomId: target.roomId,
        date: target.date,
        startTime,
        durationMinutes: duration,
        ...(title.trim() ? { title: title.trim() } : {}),
      }, controller.signal)
      if (!controller.signal.aborted) onConfirmed(confirmed)
    } catch (cause) {
      if (controller.signal.aborted) return
      if (cause instanceof SessionExpired) {
        onSessionExpired()
        return
      }
      if (cause instanceof BookingRequestError) {
        if (cause.code === 'ROOM_CLOSED') {
          setError('The room schedule has changed. Choose a time within the refreshed opening hours.')
        } else if (cause.code === 'BOOKING_CONFLICT') {
          setError('This time is already occupied. Choose another available start time.')
        } else {
          setError(cause.message)
        }
      } else {
        setError('Unable to confirm the booking. Check the refreshed availability before trying again.')
      }
      onRefresh()
    } finally {
      request.current = null
      if (!controller.signal.aborted) setSubmitting(false)
    }
  }

  return (
    <Dialog open title={`Book ${target.roomName}`} onClose={onClose} closeDisabled={submitting} fallbackFocusRef={fallbackFocusRef}>
      <form onSubmit={submit}>
        <div className="dialog-body booking-form">
          <p className="muted">{dateLabel(target.date)} · Bolivia time</p>
          <div className="booking-fields">
            <label htmlFor="booking-start">Start time
              <select id="booking-start" value={startTime} disabled={waiting || !schedule || failed} onChange={event => {
                setStartTime(event.target.value)
                setError('')
              }}>
                {!containsStart && <option value={startTime} disabled>{startTime}</option>}
                {slots.map(slot => <option key={slot.startTime} value={slot.startTime} disabled={slot.status !== 'available'}>
                  {slot.startTime}{slot.status === 'available' ? '' : ` · ${slot.status}`}
                </option>)}
              </select>
            </label>
            <label htmlFor="booking-duration">Duration
              <select id="booking-duration" value={duration} disabled={waiting || failed} onChange={event => {
                setDuration(Number(event.target.value) as Duration)
                setError('')
              }}>
                {durations.map(value => <option key={value} value={value} disabled={!canReserve(schedule, startTime, value)}>{value} minutes</option>)}
              </select>
            </label>
          </div>
          <label htmlFor="booking-title">Meeting title (optional)
            <input id="booking-title" value={title} disabled={submitting} placeholder="e.g. Team planning" onChange={event => setTitle(event.target.value)} />
          </label>
          <p className="booking-summary">{startTime}–{timeAfter(startTime, duration)} · {duration} minutes</p>
          {loading && <p className="muted" role="status">Refreshing availability…</p>}
          {failed && <div className="message failure"><p role="alert">Unable to refresh availability.</p><button className="quiet" type="button" onClick={onRefresh}>Retry</button></div>}
          {!loading && !failed && !valid && <p className="muted" role="status">Choose an available start time and duration.</p>}
          {error && <p className="booking-error" role="alert">{error}</p>}
        </div>
        <div className="dialog-actions">
          <button className="quiet" type="button" disabled={submitting} onClick={onClose}>Back</button>
          <button className="primary" type="submit" disabled={!valid || waiting || failed}>{submitting ? 'Confirming…' : 'Confirm booking'}</button>
        </div>
      </form>
    </Dialog>
  )
}
