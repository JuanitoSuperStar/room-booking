import { useEffect, useRef, useState } from 'react'
import { getJson, isCalendarDate, SessionExpired, type Availability, type Room } from '../availability/availability'
import { BookingRequestError, canReserve, durations, rescheduleBooking, timeAfter, type Duration, type UpcomingBooking } from './booking'

type Original = UpcomingBooking & { version: number; allowedActions: string[] }
type Props = {
  booking: UpcomingBooking
  onClose: () => void
  onSaved: () => void
  onSessionExpired: () => void
  onLock: (locked: boolean) => void
  onRefresh: () => void
}

export function RescheduleForm({ booking, onClose, onSaved, onSessionExpired, onLock, onRefresh }: Props) {
  const [original, setOriginal] = useState<Original>()
  const [rooms, setRooms] = useState<Room[]>([])
  const [roomId, setRoom] = useState(booking.roomId)
  const [roomName, setRoomName] = useState(booking.roomName)
  const [date, setDate] = useState(booking.date)
  const [startTime, setStart] = useState(booking.startTime)
  const [durationMinutes, setDuration] = useState<Duration>(booking.durationMinutes)
  const [schedule, setSchedule] = useState<Availability>()
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [inactive, setInactive] = useState(false)
  const [failed, setFailed] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState<{ key: string; body: { version: number; roomId: string; date: string; startTime: string; durationMinutes: Duration } }>()
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setSchedule(undefined)
    setFailed(false)
    setConfirmed(false)
    setInactive(false)
    async function load() {
      const detailPath = '/api/bookings/' + booking.id
      const [current, catalog] = await Promise.all([
        getJson<Original>(detailPath, signal),
        getJson<Room[]>('/api/rooms', signal),
      ])
      if (signal.aborted) return
      setOriginal(current)
      setRooms(catalog)
      if (!catalog.some(room => room.id === roomId)) {
        setInactive(!!roomId)
        return
      }
      if (!isCalendarDate(date)) return
      const path = '/api/rooms/' + encodeURIComponent(roomId) + '/availability?date=' + encodeURIComponent(date)
      const availability = await getJson<Availability>(path, signal)
      if (signal.aborted) return
      // Occupied slots are anonymous. Only reuse them if the booking stayed unchanged across the agenda read.
      if (roomId === current.roomId && date === current.date) {
        const latest = await getJson<Original>(detailPath, signal)
        if (signal.aborted) return
        setOriginal(latest)
        if (latest.version !== current.version) {
          setError('The reservation changed. Refresh availability before confirming.')
          setFailed(true)
          return
        }
      }
      setSchedule(availability)
    }
    load().catch(err => {
      if (signal.aborted) return
      if (err instanceof SessionExpired) onSessionExpired()
      else setFailed(true)
    })
    return () => controller.abort()
  }, [booking.id, roomId, date, revision, onSessionExpired])

  const day = !failed && schedule && original && schedule.roomId === roomId && schedule.date === date ? {
    ...schedule,
    slots: schedule.slots.map(slot => slot.status === 'occupied' && roomId === original.roomId && date === original.date &&
      slot.startTime >= original.startTime && slot.endTime <= original.endTime ? { ...slot, status: 'available' as const } : slot),
  } : undefined
  const changed = original && (roomId !== original.roomId || date !== original.date ||
    startTime !== original.startTime || durationMinutes !== original.durationMinutes)
  const eligible = original?.allowedActions.includes('reschedule') && changed && canReserve(day, startTime, durationMinutes)
  const locked = busy || !!retry
  async function submit() {
    if (request.current || !original || !retry && (!confirmed || !eligible)) return
    const operation = retry ?? { key: crypto.randomUUID(), body: { version: original.version, roomId, date, startTime, durationMinutes } }
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    onLock(true)
    setError('')
    try {
      await rescheduleBooking(booking.id, operation.body, operation.key, controller.signal)
      if (!controller.signal.aborted) onSaved()
    } catch (err) {
      if (controller.signal.aborted) return
      if (err instanceof SessionExpired) return onSessionExpired()
      if (err instanceof BookingRequestError) {
        setRetry(undefined)
        onLock(false)
        setError(err.message)
        onRefresh()
        setRevision(value => value + 1)
      } else {
        setRetry(operation)
        setError('The change could not be confirmed. Retry the same request.')
      }
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <form className="booking-form reschedule-form" onSubmit={event => { event.preventDefault(); void submit() }}>
    <div className="dialog-body">
      {original && <p>Current reservation · {original.roomName} · {original.date} · {original.startTime}–{original.endTime}</p>}
      <div className="booking-fields" onChange={() => setConfirmed(false)}>
        <label>Destination room<select autoFocus disabled={locked} value={roomId} onChange={e => {
          setRoom(e.target.value)
          setRoomName(e.target.selectedOptions[0]?.text ?? '')
        }}>
          <option value="">Select a room</option>
          {roomId && !rooms.some(room => room.id === roomId) && <option disabled value={roomId}>{roomName}{inactive && ' · Inactive'}</option>}
          {rooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
        </select></label>
        <label>New date<input disabled={locked} type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
        <label>New start<select disabled={locked || !day} value={startTime} onChange={e => setStart(e.target.value)}>
          {!day?.slots.some(slot => slot.startTime === startTime) && <option disabled>{startTime}</option>}
          {day?.slots.map(slot => <option key={slot.startTime} value={slot.startTime} disabled={!canReserve(day, slot.startTime, 30)}>{slot.startTime}</option>)}
        </select></label>
        <label>New duration<select disabled={locked || !day} value={durationMinutes} onChange={e => setDuration(Number(e.target.value) as Duration)}>
          {durations.map(value => <option key={value} value={value} disabled={!canReserve(day, startTime, value)}>{value} minutes</option>)}
        </select></label>
      </div>
      {inactive ? <p role="alert">Choose an active destination room.</p>
        : failed ? <p role="alert">Unable to load availability. <button type="button" className="quiet" onClick={() => { setError(''); setRevision(value => value + 1) }}>Retry</button></p>
        : !roomId || !isCalendarDate(date) ? <p>Choose a room and valid date.</p>
        : !day ? <p role="status">Checking availability…</p>
        : !original?.allowedActions.includes('reschedule') ? <p>This reservation can no longer be moved.</p>
        : !changed ? <p>Choose a different room, date, start or duration.</p>
        : !eligible ? <p>Choose an available interval within opening hours.</p>
        : <label className="reschedule-confirm"><input type="checkbox" checked={confirmed} disabled={locked} onChange={e => setConfirmed(e.target.checked)} />
          Confirm {rooms.find(room => room.id === roomId)?.name} · {date} · {startTime}–{timeAfter(startTime, durationMinutes)} (Bolivia time)
        </label>}
      {error && <p role="alert" className="booking-error">{error}</p>}
    </div>
    <div className="dialog-actions">
      <button className="quiet" type="button" disabled={locked} onClick={onClose}>Back</button>
      <button className="primary" disabled={busy || !retry && (!eligible || !confirmed)}>
        {busy ? 'Saving…' : retry ? 'Retry same request' : 'Confirm reschedule'}
      </button>
    </div>
  </form>
}
