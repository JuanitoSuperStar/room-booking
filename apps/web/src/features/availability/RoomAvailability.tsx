import { ChevronLeft, ChevronRight, Clock3, Mountain, Sunrise, Trees } from 'lucide-react'
import { useEffect, useState } from 'react'
import { dateLabel, getJson, isCalendarDate, moveDate, officeDate, SessionExpired, type Availability, type Room, type Slot } from './availability'

const roomIcons = {
  'room-andes': Mountain,
  'room-sajama': Sunrise,
  'room-tunari': Trees,
}

const statusLabels = { available: 'Available', occupied: 'Occupied', past: 'Past' }

type Snapshot = {
  date: string
  rooms: Room[]
  attempt: number
  schedules: Availability[] | null
}

function ScheduleSlots({ slots, title }: { slots: Slot[]; title: string }) {
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      <ol className="slots">
        {slots.map(slot => (
          <li key={slot.startTime} data-state={slot.status}>
            <time dateTime={slot.startTime}>{slot.startTime}</time>
            <span>{statusLabels[slot.status]}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}

function Schedule({ availability }: { availability: Availability }) {
  const { slots, openingHours } = availability
  const availableCount = slots.filter(slot => slot.status === 'available').length
  const message = !openingHours ? 'Closed on weekends'
    : slots.every(slot => slot.status === 'past') ? 'All times have passed'
    : availableCount === 0 ? 'No available times' : ''

  return (
    <>
      <p className={message ? 'message' : 'sr-only'} role="status">
        {message || `${availableCount} available times`}
      </p>
      {openingHours && (
        <>
          <div className="overview" aria-hidden="true">
            <div className="bars">
              {slots.map(slot => <span key={slot.startTime} data-state={slot.status} />)}
            </div>
            <div className="axis"><span>{openingHours.startTime}</span><span>12:00</span><span>{openingHours.endTime}</span></div>
          </div>
          <div className="periods">
            <ScheduleSlots title="Morning" slots={slots.filter(slot => slot.startTime < '12:00')} />
            <ScheduleSlots title="Afternoon" slots={slots.filter(slot => slot.startTime >= '12:00')} />
          </div>
        </>
      )}
    </>
  )
}

function nextAvailable(availability: Availability | undefined, pending: boolean) {
  if (!availability) return pending ? 'Loading times…' : 'Unable to load'
  if (!availability.openingHours) return 'Closed'
  const next = availability.slots.find(slot => slot.status === 'available')
  return next ? `Next at ${next.startTime}` : 'No open times'
}

export function RoomAvailability({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [rooms, setRooms] = useState<Room[] | null>(null)
  const [roomError, setRoomError] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const [date, setDate] = useState(officeDate)
  const [attempt, setAttempt] = useState(0)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)

  useEffect(() => {
    if (rooms !== null) return
    const controller = new AbortController()
    const { signal } = controller
    getJson<Room[]>('/api/rooms', signal).then(result => {
      if (signal.aborted) return
      setRooms(result)
      setSelectedId(result[0]?.id ?? '')
    }).catch(error => {
      if (signal.aborted) return
      if (error instanceof SessionExpired) onSessionExpired()
      else setRoomError(true)
    })
    return () => controller.abort()
  }, [rooms, attempt, onSessionExpired])

  useEffect(() => {
    if (!rooms?.length) return
    const controller = new AbortController()
    const { signal } = controller
    const requests = rooms.map(room => getJson<Availability>(
      `/api/rooms/${encodeURIComponent(room.id)}/availability?date=${encodeURIComponent(date)}`, signal,
    ))
    Promise.allSettled(requests).then(results => {
      if (signal.aborted) return
      if (results.some(result => result.status === 'rejected' && result.reason instanceof SessionExpired)) {
        onSessionExpired()
        return
      }
      const schedules = results.every(result => result.status === 'fulfilled')
        ? results.map(result => result.value) : null
      setSnapshot({ date, rooms, attempt, schedules })
    })
    return () => controller.abort()
  }, [rooms, date, attempt, onSessionExpired])

  const current = snapshot?.date === date && snapshot.rooms === rooms && snapshot.attempt === attempt ? snapshot : null
  const selected = rooms?.find(room => room.id === selectedId)
  const availability = current?.schedules?.find(schedule => schedule.roomId === selectedId)
  const failed = roomError || current?.schedules === null

  function retry() {
    setRoomError(false)
    setAttempt(value => value + 1)
  }

  return (
    <main>
      <section className="hero" aria-labelledby="availability-title">
        <div className="hero-content">
          <h1 id="availability-title">Room <em>availability</em></h1>
          <p>{dateLabel(date)}</p>
        </div>
        <span className="zone"><Clock3 aria-hidden="true" /> Bolivia time · UTC−4</span>
      </section>

      <div className="availability-body">
        <fieldset className="room-picker">
          <legend>Meeting rooms</legend>
          {rooms?.length ? (
            <div className="room-grid">
              {rooms.map(room => {
                const Icon = roomIcons[room.id as keyof typeof roomIcons] ?? Mountain
                return (
                  <label key={room.id} className="room-card" data-room={room.id}>
                    <input type="radio" name="room" value={room.id} checked={room.id === selectedId} onChange={() => setSelectedId(room.id)} />
                    <span className="room-icon"><Icon aria-hidden="true" /></span>
                    <span className="room-text">
                      <strong>{room.name}</strong>
                      <small>{nextAvailable(current?.schedules?.find(schedule => schedule.roomId === room.id), current === null)}</small>
                    </span>
                  </label>
                )
              })}
            </div>
          ) : <p className="message" role="status">{roomError ? 'Unable to load meeting rooms.' : rooms ? 'No meeting rooms found.' : 'Loading meeting rooms…'}</p>}
        </fieldset>

        <section className="agenda" aria-labelledby="room-heading">
          <div className="agenda-head">
            <div>
              <h2 id="room-heading">{selected?.name ?? 'Daily agenda'}</h2>
              {availability && <p className="opening-hours">
                {availability.openingHours ? `Office hours · ${availability.openingHours.startTime}–${availability.openingHours.endTime}` : 'Closed'}
              </p>}
            </div>
            <div className="date-controls">
              <label htmlFor="availability-date">Date</label>
              <div className="date-inputs">
                <button className="arrow" type="button" aria-label="Previous day" disabled={date === '0001-01-01'} onClick={() => setDate(moveDate(date, -1))}><ChevronLeft aria-hidden="true" /></button>
                <input id="availability-date" type="date" min="0001-01-01" max="9999-12-31" value={date} onChange={event => {
                  if (isCalendarDate(event.target.value)) setDate(event.target.value)
                }} />
                <button className="arrow" type="button" aria-label="Next day" disabled={date === '9999-12-31'} onClick={() => setDate(moveDate(date, 1))}><ChevronRight aria-hidden="true" /></button>
              </div>
            </div>
          </div>
          {failed ? (
            <div className="message failure">
              <p role="alert">Unable to load availability.</p>
              <button className="quiet" type="button" onClick={retry}>Retry</button>
            </div>
          ) : availability ? (
            <Schedule availability={availability} />
          ) : (
            <p className="message" role="status">{rooms?.length === 0 ? 'No schedule to display.' : 'Loading availability…'}</p>
          )}
        </section>
      </div>
    </main>
  )
}
