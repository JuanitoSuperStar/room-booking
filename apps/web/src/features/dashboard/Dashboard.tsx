import { ArrowRight, CalendarDays, RefreshCw } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { dateLabel, officeDate } from '../availability/availability'
import { DayStrip, RoomIcon, nextAvailable } from '../availability/RoomVisuals'
import { useRoomSchedules } from '../availability/useRoomSchedules'
import { useToast } from '../../shared/ui/Toast'
import { bookingDateLabel, bookingTitle } from '../bookings/booking'
import { BookingListItem } from '../bookings/BookingListItem'
import { useUpcomingBookings } from '../bookings/useUpcomingBookings'

export function Dashboard({ onSessionExpired }: { onSessionExpired: () => void }) {
  const date = officeDate()
  const { rooms, schedules, failed, loading, refresh, attempt } = useRoomSchedules(date, onSessionExpired)
  const { bookings, loading: bookingsLoading, failed: bookingsFailed, refresh: refreshBookings } = useUpcomingBookings(onSessionExpired)
  const nextBooking = bookings[0]
  const notify = useToast()
  const requestedAttempt = useRef<number | null>(null)

  useEffect(() => {
    if (requestedAttempt.current === null || attempt < requestedAttempt.current || loading) return
    requestedAttempt.current = null
    notify(failed
      ? { tone: 'error', message: 'Unable to refresh room availability.' }
      : { tone: 'success', message: 'Room availability refreshed.' })
  }, [attempt, failed, loading, notify])

  function refreshRooms() {
    requestedAttempt.current = attempt + 1
    refresh()
  }

  return (
    <main>
      <section className="hero" aria-labelledby="dashboard-title">
        <div className="hero-content">
          <h1 id="dashboard-title">Welcome to <em>your workspace</em></h1>
          <p>{dateLabel(date)}</p>
        </div>
        <Link className="primary action-link" to="/availability"><CalendarDays aria-hidden="true" /> Find a room</Link>
      </section>
      <div className="dashboard-body">
        <section aria-labelledby="today-rooms">
          <div className="section-heading">
            <h2 id="today-rooms">Today’s rooms</h2>
            <div className="section-actions">
              <button className="quiet icon-button" type="button" aria-label="Refresh room availability" disabled={loading || failed} onClick={refreshRooms}><RefreshCw aria-hidden="true" /></button>
              <Link className="quiet action-link" to="/availability">View agenda <ArrowRight aria-hidden="true" /></Link>
            </div>
          </div>
          {failed ? (
            <div className="message failure">
              <p role="alert">Unable to load room availability.</p>
              <button className="quiet" type="button" onClick={refreshRooms}>Retry</button>
            </div>
          ) : loading ? (
            <p className="message" role="status">Loading today’s availability…</p>
          ) : rooms?.length ? (
            <div className="room-grid dashboard-rooms">
              {rooms.map(room => {
                const schedule = schedules?.find(item => item.roomId === room.id)
                const free = schedule?.slots.filter(slot => slot.status === 'available').length ?? 0
                return (
                  <Link key={room.id} className="dashboard-room" data-room={room.id} to={`/availability?${new URLSearchParams({ room: room.id, date })}`}>
                    <RoomIcon roomId={room.id} />
                    <strong>{room.name}</strong>
                    <span>{nextAvailable(schedule, false)}</span>
                    {schedule?.openingHours && <small>{free} available times</small>}
                    {schedule?.slots.length ? <DayStrip slots={schedule.slots} /> : null}
                  </Link>
                )
              })}
            </div>
          ) : <p className="message" role="status">No meeting rooms found.</p>}
        </section>
        <section className="booking-panel dashboard-next" aria-labelledby="next-booking">
          <div>
            <h3 id="next-booking">Next booking</h3>
            {bookingsLoading ? <p role="status" className="muted">Loading your bookings…</p>
              : bookingsFailed ? <p role="alert">Unable to load your bookings.</p>
              : nextBooking ? (
                <>
                  <h2>{bookingTitle(nextBooking)}</h2>
                  <p>{nextBooking.roomName} · {bookingDateLabel(nextBooking.date)} · {nextBooking.startTime}–{nextBooking.endTime}</p>
                </>
              ) : <p className="muted">You have no upcoming bookings.</p>}
          </div>
          {bookingsFailed ? <button className="quiet" type="button" onClick={refreshBookings}>Retry bookings</button> : !bookingsLoading && (
            nextBooking ? <Link className="quiet action-link" to={`/bookings?booking=${encodeURIComponent(nextBooking.id)}`}>View details</Link>
              : <Link className="quiet action-link" to="/availability">Find a room</Link>
          )}
        </section>
        {!bookingsFailed && !bookingsLoading && bookings.length > 0 && (
          <section className="booking-panel" aria-labelledby="upcoming-reservations">
            <div className="section-heading"><h2 id="upcoming-reservations">Upcoming reservations</h2><Link className="quiet action-link" to="/bookings">View all <ArrowRight aria-hidden="true" /></Link></div>
            <ul className="booking-list">
              {bookings.slice(0, 3).map(booking => (
                <BookingListItem key={booking.id} booking={booking} action={<Link className="quiet action-link" aria-label={`Details for ${bookingTitle(booking)}`} to={`/bookings?booking=${encodeURIComponent(booking.id)}`}>Details</Link>} />
              ))}
            </ul>
          </section>
        )}
      </div>
    </main>
  )
}
