import { createHash } from 'node:crypto'
import type { UpcomingBooking } from './booking'
import { bookingError } from './booking-errors'

function escapeText(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/\r\n?|\n/g, '\\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').replace(/[,;]/g, '\\$&')
}

function fold(line: string) {
  let result = ''
  let bytes = 0
  for (const char of line) {
    const size = Buffer.byteLength(char)
    if (bytes + size > 75) {
      result += '\r\n '
      bytes = 1
    }
    result += char
    bytes += size
  }
  return result
}

const timestamp = (date: Date) => date.toISOString().replace(/[-:]|\.\d{3}/g, '')

export function bookingCalendar(booking: UpcomingBooking & { version: number; status: string }, includeTitle: boolean) {
  if (booking.status === 'canceled') throw bookingError('ACTION_UNAVAILABLE')
  const uid = createHash('sha256').update('room-booking:standalone:' + booking.id).digest('hex')
  // Bolivia's office clock uses UTC−04:00. Derive the end from the interval to support 24:00.
  const start = new Date(booking.date + 'T' + booking.startTime + ':00-04:00')
  const end = new Date(start.getTime() + booking.durationMinutes * 60_000)
  if (end.getUTCFullYear() > 9999) throw bookingError('INVALID_BOOKING')
  const summary = includeTitle && booking.title ? booking.title : 'Room booking'
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Room Booking//V2.1//EN',
    'BEGIN:VEVENT', 'UID:' + uid, 'SEQUENCE:' + booking.version,
    'DTSTAMP:' + timestamp(new Date()), 'DTSTART:' + timestamp(start), 'DTEND:' + timestamp(end),
    'SUMMARY:' + escapeText(summary), 'LOCATION:' + escapeText(booking.roomName),
    'END:VEVENT', 'END:VCALENDAR', '',
  ].map(fold).join('\r\n')
}
