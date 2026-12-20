import { CheckCircle, ChevronLeft, ChevronRight, Clock3, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { dateLabel, isCalendarDate, moveDate, officeDate, type Availability, type Slot } from './availability'
import { DayStrip, RoomIcon, nextAvailable } from './RoomVisuals'
import { useRoomSchedules } from './useRoomSchedules'
import { BookingDialog } from '../bookings/BookingDialog'
import type { Booking, BookingTarget } from '../bookings/booking'
import { useToast } from '../../shared/ui/Toast'

const statusLabels = { available: 'Available', occupied: 'Occupied', past: 'Past' }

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
            <DayStrip slots={slots} />
            <div className="axis"><span>{openingHours.startTime}</span><span>12:00</span><span>{openingHours.endTime}</span></div>
          </div>
          <div className="periods">
            <ScheduleSlots title="Morning" onSelect={onSelect} slots={slots.filter(slot => slot.startTime < '12:00')} />
            <ScheduleSlots title="Afternoon" onSelect={onSelect} slots={slots.filter(slot => slot.startTime >= '12:00')} />
          </div>
        </>
      )}
    </>
  )
}

export function RoomAvailability({ onSessionExpired, onBookingChanged }: { onSessionExpired: () => void; onBookingChanged?: () => void }) {
  const [params, setParams] = useSearchParams()
  const requestedDate = params.get('date') ?? ''
  const date = isCalendarDate(requestedDate) ? requestedDate : officeDate()
  const { rooms, roomError, schedules, failed, loading, refresh } = useRoomSchedules(date, onSessionExpired)
  const selected = rooms?.find(room => room.id === params.get('room')) ?? rooms?.[0]
  const selectedId = selected?.id
  const availability = schedules?.find(schedule => schedule.roomId === selectedId)
  const [bookingTarget, setBookingTarget] = useState<BookingTarget | null>(null)
  const [confirmation, setConfirmation] = useState<{ booking: Booking; roomName: string } | null>(null)
  const agendaHeading = useRef<HTMLHeadingElement>(null)
  const confirmationHeading = useRef<HTMLHeadingElement>(null)
  const notify = useToast()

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
    setParams({ ...(selectedId ? { room: selectedId } : {}), date: next })
  }

  function selectRoom(id: string) {
    setParams({ room: id, date })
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
                return (
                  <label key={room.id} className="room-card" data-room={room.id}>
                    <input type="radio" name="room" value={room.id} checked={room.id === selectedId} onChange={() => selectRoom(room.id)} />
                    <RoomIcon roomId={room.id} />
                    <span className="room-text">
                      <strong>{room.name}</strong>
                      <small>{nextAvailable(schedules?.find(schedule => schedule.roomId === room.id), loading)}</small>
                    </span>
                  </label>
                )
              })}
            </div>
          ) : <p className="message" role="status">{roomError ? 'Unable to load meeting rooms.' : rooms ? 'No meeting rooms found.' : 'Loading meeting rooms…'}</p>}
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
            <div>
              <h2 ref={agendaHeading} id="room-heading" tabIndex={-1}>{selected?.name ?? 'Daily agenda'}</h2>
              {availability && <p className="opening-hours">
                {availability.openingHours ? `Office hours · ${availability.openingHours.startTime}–${availability.openingHours.endTime}` : 'Closed'}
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
          ) : availability ? (
            <Schedule availability={availability} onSelect={openBooking} />
          ) : (
            <p className="message" role="status">{rooms?.length === 0 ? 'No schedule to display.' : 'Loading availability…'}</p>
          )}
        </section>
      </div>
      {bookingTarget && (
        <BookingDialog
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
