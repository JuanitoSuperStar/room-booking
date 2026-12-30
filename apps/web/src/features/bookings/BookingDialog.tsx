import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { dateLabel, SessionExpired, type Availability } from '../availability/availability'
import { SeriesRecovery, type SeriesConfirmation } from './SeriesConfirmation'
import { Dialog } from '../../shared/ui/Dialog'
import { BookingRequestError, bookingDateLabel, previewWeekly, weeklyDates, type WeeklyPreview, canReserve, createBooking, durations, timeAfter, type Booking, type BookingTarget, type Duration } from './booking'

export function BookingDialog({ series, target, schedule, loading, failed, onClose, onRefresh, onConfirmed, onSessionExpired, fallbackFocusRef }: {
  series: SeriesConfirmation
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
  const [excluded, setExcluded] = useState<string[]>([])
  const [review, setReview] = useState(false)
  const [changes, setChanges] = useState<string[]>([])
  const previous = useRef<WeeklyPreview | undefined>(undefined)
  const focus = useRef<HTMLDivElement>(null)
  const mounted = useRef(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      request.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (review) focus.current?.focus()
    else if (preview && changes.length) {
      document.getElementById('exclude-' + changes[0])?.focus()
    }
  }, [review, preview, changes])

  useEffect(() => {
    if (!preview || series.pending) return
    const timer = setTimeout(() => {
      previous.current = preview
      setPreview(undefined)
      setReview(false)
      setError('Preview expired. Refresh to check availability again.')
    }, Math.max(0, Date.parse(preview.expiresAt) - Date.now()))
    return () => clearTimeout(timer)
  }, [preview, series.pending])

  function resetPreview() {
    request.current?.abort()
    request.current = null
    setSubmitting(false)
    setPreview(undefined)
    setError('')
    setExcluded([])
    setChanges([])
    setReview(false)
    previous.current = undefined
  }

  const slots = schedule?.slots ?? []
  const dates = weekly ? weeklyDates(target.date, endDate) : []
  const valid = weekly ? dates.length > 0 && !slots.some(slot => slot.startTime === startTime && slot.status === 'past') &&
    timeAfter(startTime, duration) <= '24:00' &&
    !(dates.at(-1) === '9999-12-31' && timeAfter(startTime, duration) === '24:00')
    : canReserve(schedule, startTime, duration)
  const containsStart = slots.some(slot => slot.startTime === startTime)
  const waiting = submitting || (!weekly && loading)

  const selected = preview?.dates.filter(item => !excluded.includes(item.date)) ?? []
  const canReview = selected.length > 0 && selected.every(item => item.status === 'available')

  function confirmSeries() {
    if (!preview || !review || !canReview || series.pending || Date.parse(preview.expiresAt) <= Date.now()) return
    series.send({
      operation: {
        key: crypto.randomUUID(),
        body: { previewId: preview.previewId, excludedDates: [...excluded].sort() },
        selected: selected.map(item => item.date),
      },
      onSuccess: () => {
        if (!mounted.current) return
        onClose()
        onRefresh()
      },
      onRejected: cause => {
        if (!mounted.current) return false
        previous.current = preview
        setPreview(undefined)
        setReview(false)
        setChanges(cause.changedDates)
        setError(cause.message)
        if (cause.code === 'PREVIEW_CHANGED') void submit(undefined, cause.changedDates)
        return true
      },
    })
  }

  async function submit(event?: FormEvent<HTMLFormElement>, changedDates: string[] = changes) {
    event?.preventDefault()
    if ((event && (series.pending || review)) || !valid || waiting || (!weekly && failed) || request.current) return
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
        previous.current = preview ?? previous.current
        setPreview(undefined)
        const result = await previewWeekly(booking, endDate, controller.signal)
        if (!controller.signal.aborted) {
          const changed = result.dates.filter((item, i) =>
            changedDates.includes(item.date) || previous.current && previous.current.dates[i]?.status !== item.status)
          setChanges(changed.map(item => item.date))
          setPreview(result)
          if (changed.length) setError('Availability changed. Review the updated dates before confirming.')
          previous.current = undefined
        }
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
      {series.pending ? <div className="dialog-body">
        <SeriesRecovery series={series} onLeave={onClose} />
        <button type="button" className="quiet" onClick={onClose}>Close</button>
      </div> : <form onSubmit={event => void submit(event)} className={weekly ? 'weekly-booking' : undefined}>
        <div className="dialog-body booking-form">
          {review ? <div className="booking-pattern" ref={focus} tabIndex={-1}>
            <h3>Review weekly bookings</h3>
            <p>{target.roomName} · {startTime}–{timeAfter(startTime, duration)} · Bolivia time</p>
            {title.trim() && <p>{title.trim()}</p>}
            <p>{selected.length} selected · {excluded.length} excluded</p>
          </div> : <div className="booking-pattern">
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
          </div>}
          {weekly && <section className="weekly-dates" aria-label="Weekly availability">
            <p>{review ? 'Only the selected dates will be booked.' : 'Preview only. No bookings are held.'}</p>
            {!review && <p className="muted">After a reload, check My bookings before starting another series.</p>}
            <p role="status">{preview
              ? `${preview.dates.filter(item => item.status === 'available').length} of ${preview.dates.length} dates available`
              : `${dates.length} weekly dates`}</p>
            {preview && <ul>{preview.dates.map(item => <li key={item.date}>
              {review ? <span>{bookingDateLabel(item.date)} · {excluded.includes(item.date) ? 'Excluded' : 'Selected'}</span>
                : <label className="repeat-weekly">
                  <input type="checkbox" id={'exclude-' + item.date} checked={excluded.includes(item.date)}
                    onChange={event => setExcluded(event.target.checked
                      ? [...excluded, item.date] : excluded.filter(date => date !== item.date))} />
                  <span>Exclude {bookingDateLabel(item.date)} · <strong>{item.status === 'available' ? 'Available' : item.status === 'closed' ? 'Room closed' : 'Occupied'}</strong>
                    {changes.includes(item.date) && ' · Changed'}</span>
                </label>}
            </li>)}</ul>}
          </section>}
        </div>
        <div className="dialog-actions">
          <button className="quiet" type="button" disabled={submitting && !weekly}
            onClick={review ? () => setReview(false) : onClose}>{review ? 'Edit dates' : 'Back'}</button>
          {weekly && preview && <span role="status">{selected.length} selected</span>}
          {review ? <button type="button" className="primary" onClick={confirmSeries}>Confirm series</button> : <>
            <button className="primary" type="submit" disabled={!valid || waiting || (!weekly && failed)}>
              {weekly ? submitting ? 'Checking…' : preview ? 'Refresh preview' : 'Preview dates'
                : submitting ? 'Confirming…' : 'Confirm booking'}
            </button>
            {weekly && preview && <button type="button" className="primary" disabled={!canReview}
              onClick={() => setReview(true)}>Review dates</button>}
          </>}
        </div>
      </form>}
    </Dialog>
  )
}
