import type { ReactNode } from 'react'
import { bookingDateLabel, bookingTitle, type UpcomingBooking } from './booking'

export function BookingListItem({ booking, action }: { booking: UpcomingBooking; action: ReactNode }) {
  const month = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(new Date(booking.date + 'T00:00:00Z'))
  return (
    <li className="booking-list-item">
      <time className="booking-date-stamp" dateTime={booking.date} aria-label={bookingDateLabel(booking.date)}>
        <span>{month}</span><strong>{Number(booking.date.slice(-2))}</strong><small>{booking.date.slice(0, 4)}</small>
      </time>
      <div className="booking-list-text">
        <strong>{bookingTitle(booking)}</strong>
        <p>{booking.roomName} · {booking.startTime}–{booking.endTime}</p>
      </div>
      {action}
    </li>
  )
}
