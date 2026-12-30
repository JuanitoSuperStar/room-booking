import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { dateLabel, SessionExpired, type Availability } from '../availability/availability'
import { Dialog } from '../../shared/ui/Dialog'
import { BookingRequestError, bookingDateLabel, previewWeekly, weeklyDates, type WeeklyPreview, canReserve, createBooking, durations, timeAfter, type Booking, type BookingTarget, type Duration } from './booking'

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
  const [weekly, setWeekly] = useState(false)
  const [endDate, setEndDate] = useState(target.date)
  const [preview, setPreview] = useState<WeeklyPreview>()
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)

  useEffect(() => () => request.current?.abort(), [])

  useEffect(() => {
    if (!preview) return
    const timer = setTimeout(() => {
      setPreview(undefined)
      setError('Preview expired. Refresh to check availability again.')
    }, Math.max(0, Date.parse(preview.expiresAt) - Date.now()))
    return () => clearTimeout(timer)
  }, [preview])

  function resetPreview() {
    request.current?.abort()
    request.current = null
    setSubmitting(false)
    setPreview(undefined)
    setError('')
  }

  const slots = schedule?.slots ?? []
  const dates = weekly ? weeklyDates(target.date, endDate) : []
  const valid = weekly ? dates.length > 0 && !slots.some(slot => slot.startTime === startTime && slot.status === 'past') &&
    timeAfter(startTime, duration) <= '24:00' &&
    !(dates.at(-1) === '9999-12-31' && timeAfter(startTime, duration) === '24:00')
    : canReserve(schedule, startTime, duration)
  const containsStart = slots.some(slot => slot.startTime === startTime)
  const waiting = submitting || (!weekly && loading)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!valid || waiting || (!weekly && failed) || request.current) return
    const controller = new AbortController()
    request.current = controller
    setSubmitting(true)
    setError('')
    try {
      const booking = {
        roomId: target.roomId,
        date: target.date,
        startTime,
        durationMinutes: duration,
        ...(title.trim() ? { title: title.trim() } : {}),
      }
      if (weekly) {
        setPreview(undefined)
        const result = await previewWeekly(booking, endDate, controller.signal)
        if (!controller.signal.aborted) setPreview(result)
        return
      }
      const confirmed = await createBooking(booking, controller.signal)
      if (!controller.signal.aborted) onConfirmed(confirmed)
    } catch (cause) {
      if (controller.signal.aborted) return
      if (cause instanceof SessionExpired) {
        onSessionExpired()
        return
      }
      if (weekly) {
        setError(cause instanceof BookingRequestError ? cause.message : 'Unable to preview the series. Try again.')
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
      if (request.current === controller) request.current = null
      if (!controller.signal.aborted) setSubmitting(false)
    }
  }

  return (
    <Dialog open title={`Book ${target.roomName}`} onClose={onClose} closeDisabled={submitting && !weekly} fallbackFocusRef={fallbackFocusRef}>
      <form onSubmit={submit} className={weekly ? 'weekly-booking' : undefined}>
        <div className="dialog-body booking-form">
          <div className="booking-pattern">
            <p className="muted">{dateLabel(target.date)} · Bolivia time</p>
            <label className="repeat-weekly">
              <input type="checkbox" checked={weekly} disabled={submitting && !weekly} onChange={event => {
                resetPreview()
                setWeekly(event.target.checked)
              }} /> Repeat weekly
            </label>
            {weekly && <label>End date (inclusive)
              <input type="date" required min={target.date} value={endDate} onChange={event => {
                resetPreview()
                setEndDate(event.target.value)
              }} />
            </label>}
            <div className="booking-fields">
              <label htmlFor="booking-start">Start time
                <select id="booking-start" value={startTime} disabled={!weekly && (waiting || !schedule || failed)} onChange={event => {
                  setStartTime(event.target.value)
                  resetPreview()
                }}>
                  {!containsStart && <option value={startTime} disabled>{startTime}</option>}
                  {slots.map(slot => <option key={slot.startTime} value={slot.startTime} disabled={weekly ? slot.status === 'past' : slot.status !== 'available'}>
                    {slot.startTime}{slot.status === 'available' ? '' : ` · ${slot.status}`}
                  </option>)}
                </select>
              </label>
              <label htmlFor="booking-duration">Duration
                <select id="booking-duration" value={duration} disabled={!weekly && (waiting || failed)} onChange={event => {
                  setDuration(Number(event.target.value) as Duration)
                  resetPreview()
                }}>
                  {durations.map(value => <option key={value} value={value} disabled={weekly ? timeAfter(startTime, value) > '24:00' : !canReserve(schedule, startTime, value)}>{value} minutes</option>)}
                </select>
              </label>
            </div>
            <label htmlFor="booking-title">Meeting title (optional)
              <input id="booking-title" value={title} disabled={submitting && !weekly} placeholder="e.g. Team planning" onChange={event => { resetPreview(); setTitle(event.target.value) }} />
            </label>
            <p className="booking-summary">{startTime}–{timeAfter(startTime, duration)} · {duration} minutes</p>
            {!weekly && loading && <p className="muted" role="status">Refreshing availability…</p>}
            {!weekly && failed && <div className="message failure"><p role="alert">Unable to refresh availability.</p><button className="quiet" type="button" onClick={onRefresh}>Retry</button></div>}
            {!weekly && !loading && !failed && !valid && <p className="muted" role="status">Choose an available start time and duration.</p>}
            {weekly && !valid && <p role="status">Choose a valid time and an end date for up to 12 weekly bookings.</p>}
            {error && <p className="booking-error" role="alert">{error}</p>}
          </div>
          {weekly && <section className="weekly-dates" aria-label="Weekly availability">
            <p>Preview only. No bookings are held.</p>
            <p role="status">{preview
              ? `${preview.dates.filter(item => item.status === 'available').length} of ${preview.dates.length} dates available`
              : `${dates.length} weekly dates`}</p>
            {preview && <ul>{preview.dates.map(item => <li key={item.date}>
              <span>{bookingDateLabel(item.date)}</span>
              <strong>{item.status === 'available' ? 'Available' : item.status === 'closed' ? 'Room closed' : 'Occupied'}</strong>
            </li>)}</ul>}
          </section>}
        </div>
        <div className="dialog-actions">
          <button className="quiet" type="button" disabled={submitting && !weekly} onClick={onClose}>Back</button>
          <button className="primary" type="submit" disabled={!valid || waiting || (!weekly && failed)}>
            {weekly ? submitting ? 'Checking…' : preview ? 'Refresh preview' : 'Preview dates'
              : submitting ? 'Confirming…' : 'Confirm booking'}</button>
        </div>
      </form>
    </Dialog>
  )
}
