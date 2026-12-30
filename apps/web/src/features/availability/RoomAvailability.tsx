import { CheckCircle, ChevronLeft, ChevronRight, Clock3, X } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { useSearchParams } from 'react-router-dom'
import { dateLabel, effectiveWindows, isCalendarDate, moveDate, officeDate, roomAmenities, type Availability, type RoomAmenity, type Slot } from './availability'
import { DayStrip, RoomIcon, nextAvailable } from './RoomVisuals'
import { useRoomSchedules } from './useRoomSchedules'
import { useSeriesConfirmation, type SeriesConfirmation } from '../bookings/SeriesConfirmation'
import { BookingDialog } from '../bookings/BookingDialog'
import type { Booking, BookingTarget } from '../bookings/booking'
import { useToast } from '../../shared/ui/Toast'

const statusLabels = { available: 'Available', occupied: 'Occupied', past: 'Past', closed: 'Closed' }

function ScheduleSlots({ slots, title, onSelect }: { slots: Slot[]; title: string; onSelect: (startTime: string) => void }) {
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      <ol className="slots">
        {slots.map(slot => (
          <li key={slot.startTime} data-state={slot.status}>
            <button className="slot-button" type="button" disabled={slot.status !== 'available'} onClick={() => onSelect(slot.startTime)}>
              <time dateTime={slot.startTime}>{slot.startTime}</time>
              <span>{statusLabels[slot.status]}</span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  )
}

function Schedule({ availability, onSelect }: { availability: Availability; onSelect: (startTime: string) => void }) {
  const { slots } = availability
  const windows = effectiveWindows(availability)
  const availableCount = slots.filter(slot => slot.status === 'available').length
  const morning = slots.filter(slot => slot.startTime < '12:00')
  const afternoon = slots.filter(slot => slot.startTime >= '12:00')
  const first = slots[0]?.startTime
  const last = slots.at(-1)?.endTime
  const message = !windows.length ? 'Closed on this date'
    : slots.every(slot => slot.status === 'past') ? 'All times have passed'
    : availableCount === 0 ? 'No available times' : ''

  return (
    <>
      <p className={message ? 'message' : 'availability-count'} role="status">
        {message || `${availableCount} available times`}
      </p>
      {slots.length > 0 && (
        <>
          <div className="overview" aria-hidden="true">
            <DayStrip slots={slots} />
            <div className="axis">
              <span>{first}</span>
              {first < '12:00' && last! > '12:00' && <span>12:00</span>}
              <span>{last}</span>
            </div>
          </div>
          <div className="periods">
            {morning.length > 0 && <ScheduleSlots title="Morning" onSelect={onSelect} slots={morning} />}
            {afternoon.length > 0 && <ScheduleSlots title="Afternoon" onSelect={onSelect} slots={afternoon} />}
          </div>
        </>
      )}
    </>
  )
}

export type AvailabilityMemory = {
  search: string
  location: string
  capacity: string
  amenities: RoomAmenity[]
  selectionRequired: boolean
  params: URLSearchParams
}

export function RoomAvailability({ memory, onSessionExpired, onBookingChanged, series }: { series?: SeriesConfirmation; memory?: RefObject<AvailabilityMemory | null>; onSessionExpired: () => void; onBookingChanged?: () => void }) {
  const localSeries = useSeriesConfirmation(onSessionExpired, onBookingChanged)
  const [params, setParams] = useSearchParams()
  const [saved] = useState(() => params.size === 0 ? memory?.current : null)
  const [restoring, setRestoring] = useState(!!saved)
  const requestedDate = params.get('date') ?? ''
  const date = isCalendarDate(requestedDate) ? requestedDate : officeDate()
  const [search, setSearch] = useState(saved?.search ?? '')
  const [location, setLocation] = useState(saved?.location ?? '')
  const [capacity, setCapacity] = useState(saved?.capacity ?? '')
  const [amenities, setAmenities] = useState<RoomAmenity[]>(saved?.amenities ?? [])
  const [filtersOpen, setFiltersOpen] = useState(false)
  const filters = new URLSearchParams()
  if (search.trim()) filters.set('q', search.trim())
  if (location.trim()) filters.set('location', location.trim())
  const validCapacity = !capacity || /^\d+$/.test(capacity) && Number(capacity) >= 1 && Number(capacity) <= 1000
  if (capacity && validCapacity) filters.set('minCapacity', String(Number(capacity)))
  for (const amenity of amenities) filters.append('amenity', amenity)
  const hasFilters = !!(search || location || capacity || amenities.length)

  const { rooms, roomError, schedules, failed, loading, refresh } = useRoomSchedules(date, onSessionExpired, filters.toString())
  const [selectionRequired, setSelectionRequired] = useState(saved?.selectionRequired ?? false)
  const previousRoom = useRef<string | undefined>(undefined)
  const requestedRoom = params.get('room')
  const roomToCheck = requestedRoom ?? previousRoom.current
  const selectionLost = !!(rooms && roomToCheck && !rooms.some(room => room.id === roomToCheck))
  const selected = selectionLost || selectionRequired && !requestedRoom ? undefined
    : roomToCheck ? rooms?.find(room => room.id === roomToCheck) : rooms?.[0]
  const selectedId = selected?.id
  const availability = schedules?.find(schedule => schedule.roomId === selectedId)
  const windows = availability ? effectiveWindows(availability) : []
  const [bookingTarget, setBookingTarget] = useState<BookingTarget | null>(null)
  const [confirmation, setConfirmation] = useState<{ booking: Booking; roomName: string } | null>(null)
  const agendaHeading = useRef<HTMLHeadingElement>(null)
  const confirmationHeading = useRef<HTMLHeadingElement>(null)
  const notify = useToast()

  useEffect(() => {
    if (restoring && saved) {
      setParams(saved.params, { replace: true })
      setRestoring(false)
      return
    }
    if (!memory) return
    const next = new URLSearchParams(params)
    const previous = selectedId ?? previousRoom.current
    if (previous) next.set('room', previous)
    next.set('date', date)
    memory.current = { search, location, capacity, amenities, params: next, selectionRequired }
  }, [restoring, saved, setParams, memory, params, selectedId, date, search, location, capacity, amenities, selectionRequired])

  useEffect(() => {
    if (selectionLost) {
      previousRoom.current = undefined
      setSelectionRequired(true)
      if (requestedRoom) {
        setParams(current => {
          const next = new URLSearchParams(current)
          next.delete('room')
          return next
        }, { replace: true })
      }
    } else if (selectedId) {
      previousRoom.current = selectedId
    }
  }, [selectionLost, requestedRoom, selectedId, setParams])

  useEffect(() => {
    if (confirmation) confirmationHeading.current?.focus()
  }, [confirmation])

  function openBooking(startTime: string) {
    if (selected) setBookingTarget({ roomId: selected.id, roomName: selected.name, date, startTime })
  }

  function confirmBooking(booking: Booking) {
    setConfirmation({ booking, roomName: bookingTarget!.roomName })
    setBookingTarget(null)
    refresh()
    notify({ tone: 'success', message: 'Booking confirmed.' })
    onBookingChanged?.()
  }

  function selectDate(next: string) {
    const room = selectedId ?? requestedRoom ?? previousRoom.current
    setParams({ ...(room ? { room } : {}), date: next })
  }

  function selectRoom(id: string) {
    setSelectionRequired(false)
    setParams({ room: id, date })
  }

  function clearFilters() {
    setSearch('')
    setLocation('')
    setCapacity('')
    setAmenities([])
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
          <div className="room-tools">
            <select aria-label="Meeting room" value={selectedId ?? ''} disabled={!rooms?.length}
              onChange={event => selectRoom(event.target.value)}>
              <option value="" disabled>Choose a room</option>
              {rooms?.map(room => <option key={room.id} value={room.id}>
                {room.name}{room.capacity != null && ' · ' + room.capacity + ' seats'}
              </option>)}
            </select>
            <button className="quiet" type="button" aria-controls={rooms?.length ? "room-filters room-list" : "room-filters"} aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen(!filtersOpen)}>Filters{hasFilters && ' · Active'}</button>
          </div>
          <div id="room-filters" className="room-catalog-filters" hidden={!filtersOpen}>
            <div className="room-catalog-fields">
              <label>Search rooms
                <input type="search" placeholder="Name or location" maxLength={100} value={search} onChange={event => setSearch(event.target.value)} />
              </label>
              <label>Location
                <input type="search" placeholder="Any location" maxLength={120} value={location} onChange={event => setLocation(event.target.value)} />
              </label>
              <label>Minimum capacity
                <input type="number" placeholder="Any" min={1} max={1000} step={1} value={capacity} onChange={event => setCapacity(event.target.value)}
                  aria-invalid={!validCapacity} aria-describedby={!validCapacity ? 'room-capacity-error' : undefined} />
              </label>
            </div>
            {!validCapacity && <p className="muted" role="alert" id="room-capacity-error">Minimum capacity must be a whole number from 1 to 1000.</p>}
            <fieldset className="room-amenities-filter">
              <legend>Amenities</legend>
              {(Object.entries(roomAmenities) as [RoomAmenity, string][]).map(([value, label]) => (
                <label key={value}>
                  <input type="checkbox" checked={amenities.includes(value)} onChange={event => {
                    setAmenities(current => event.target.checked ? [...current, value] : current.filter(item => item !== value))
                  }} /> {label}
                </label>
              ))}
            </fieldset>
            {hasFilters && <button className="quiet" type="button" onClick={clearFilters}>Clear filters</button>}
          </div>
          {rooms?.length ? (
            <div id="room-list" className="room-grid" data-expanded={filtersOpen}>
              {rooms.map(room => {
                return (
                  <label key={room.id} className="room-card" data-room={room.id}>
                    <input type="radio" name="room" value={room.id} checked={room.id === selectedId} onChange={() => selectRoom(room.id)} />
                    <RoomIcon roomId={room.id} />
                    <span className="room-text">
                      <strong>{room.name}</strong>
                      <small>{nextAvailable(schedules?.find(schedule => schedule.roomId === room.id), loading)}</small>
                      <small className="room-catalog-meta">Location: {room.location ?? 'Not set'} · Capacity: {room.capacity ?? 'Not set'}{room.capacity != null ? ' seats' : ''}</small>
                      <span className="room-catalog-amenities">
                        {room.amenities?.length ? room.amenities.map(amenity => <span key={amenity}>{roomAmenities[amenity]}</span>) : <small>No amenities recorded</small>}
                      </span>
                    </span>
                  </label>
                )
              })}
            </div>
          ) : <p className="message" role="status">{roomError ? 'Unable to load meeting rooms.' : rooms ? hasFilters ? 'No matching rooms.' : 'No meeting rooms found.' : 'Loading meeting rooms…'}</p>}
        </fieldset>

        {confirmation && (
          <section className="booking-confirmation" aria-labelledby="confirmed-booking">
            <CheckCircle aria-hidden="true" />
            <div>
              <h3 ref={confirmationHeading} id="confirmed-booking" tabIndex={-1}>Booking confirmed</h3>
              {confirmation.booking.title && <p><strong>{confirmation.booking.title}</strong></p>}
              <p>{confirmation.roomName} · {dateLabel(confirmation.booking.date)} · {confirmation.booking.startTime}–{confirmation.booking.endTime}</p>
            </div>
            <button className="quiet icon-button" type="button" aria-label="Dismiss booking confirmation" onClick={() => {
              setConfirmation(null)
              agendaHeading.current?.focus()
            }}><X aria-hidden="true" /></button>
          </section>
        )}

        <section className="agenda" aria-labelledby="room-heading">
          <div className="agenda-head">
            <div className="agenda-room">
              <h2 ref={agendaHeading} id="room-heading" tabIndex={-1}>{selected?.name ?? 'Daily agenda'}</h2>
              {availability && <p className="opening-hours">
                {windows.length ? 'Office hours · ' + windows.map(window => `${window.startTime}–${window.endTime}`).join(' · ') : 'Closed'}
              </p>}
            </div>
            <div className="date-controls">
              <label htmlFor="availability-date">Date</label>
              <div className="date-inputs">
                <button className="arrow" type="button" aria-label="Previous day" disabled={date === '0001-01-01'} onClick={() => selectDate(moveDate(date, -1))}><ChevronLeft aria-hidden="true" /></button>
                <input id="availability-date" type="date" min="0001-01-01" max="9999-12-31" value={date} onChange={event => {
                  if (isCalendarDate(event.target.value)) selectDate(event.target.value)
                }} />
                <button className="arrow" type="button" aria-label="Next day" disabled={date === '9999-12-31'} onClick={() => selectDate(moveDate(date, 1))}><ChevronRight aria-hidden="true" /></button>
              </div>
            </div>
          </div>
          {failed ? (
            <div className="message failure">
              <p role="alert">Unable to load availability.</p>
              <button className="quiet" type="button" onClick={refresh}>Retry</button>
            </div>
          ) : selectionLost || selectionRequired && !selected && rooms ? (
            <p className="message" role="status">{rooms?.length ? 'Choose a meeting room to view its availability.' : 'No schedule to display.'}</p>
          ) : availability ? (
            <Schedule availability={availability} onSelect={openBooking} />
          ) : (
            <p className="message" role="status">{rooms?.length === 0 ? 'No schedule to display.' : 'Loading availability…'}</p>
          )}
        </section>
      </div>
      {bookingTarget && (
        <BookingDialog
          series={series ?? localSeries}
          target={bookingTarget}
          schedule={schedules?.find(schedule => schedule.roomId === bookingTarget.roomId && schedule.date === bookingTarget.date)}
          loading={loading}
          failed={failed}
          onClose={() => setBookingTarget(null)}
          onRefresh={() => { refresh(); onBookingChanged?.() }}
          onConfirmed={confirmBooking}
          onSessionExpired={onSessionExpired}
          fallbackFocusRef={agendaHeading}
        />
      )}
    </main>
  )
}
