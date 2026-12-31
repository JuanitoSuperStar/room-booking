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

type Interval = Pick<UpcomingBooking, 'durationMinutes' | 'roomName'>
type SeriesSnapshot = {
  seriesId: string
  revision: number
  pattern: Pick<UpcomingBooking, 'roomId' | 'durationMinutes' | 'title'>
  roomName: string
  entries: { originalStart: string; booking: (UpcomingBooking & { status: string }) | null }[]
}

function event(start: Date, interval: Interval, fields: string[]) {
  const end = new Date(start.getTime() + interval.durationMinutes * 60_000)
  if (end.getUTCFullYear() > 9999) throw bookingError('INVALID_BOOKING')
  return [
    'BEGIN:VEVENT', ...fields, 'DTSTART:' + timestamp(start), 'DTEND:' + timestamp(end),
    'LOCATION:' + escapeText(interval.roomName), 'END:VEVENT',
  ]
}

function calendar(scope: 'standalone' | 'series', id: string, revision: number, title: string | null) {
  const uid = createHash('sha256').update('room-booking:' + scope + ':' + id).digest('hex')
  const fields = [
    'UID:' + uid, 'SEQUENCE:' + revision, 'DTSTAMP:' + timestamp(new Date()),
    'SUMMARY:' + escapeText(title || 'Room booking'),
  ]
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Room Booking//V2.1//EN']
  return {
    add(start: Date, interval: Interval, extra: string[] = []) {
      lines.push(...event(start, interval, [...fields, ...extra]))
    },
    finish() {
      return [...lines, 'END:VCALENDAR', ''].map(fold).join('\r\n')
    },
  }
}

function bookingStart(booking: UpcomingBooking) {
  // The office clock uses UTC−04:00 for supported bookings.
  return new Date(booking.date + 'T' + booking.startTime + ':00-04:00')
}

export function bookingCalendar(booking: UpcomingBooking & { version: number; status: string }, includeTitle: boolean) {
  if (booking.status === 'canceled') throw bookingError('ACTION_UNAVAILABLE')
  const file = calendar('standalone', booking.id, booking.version, includeTitle ? booking.title : null)
  file.add(bookingStart(booking), booking)
  return file.finish()
}

export function seriesCalendar({ seriesId, revision, pattern, roomName, entries }: SeriesSnapshot, includeTitle: boolean) {
  const file = calendar('series', seriesId, revision, includeTitle ? pattern.title : null)
  const excluded: string[] = []
  const moves: { original: string; start: Date; booking: UpcomingBooking }[] = []
  let lastActive = 0
  for (const [index, entry] of entries.entries()) {
    const original = new Date(entry.originalStart)
    const booking = entry.booking
    if (!booking || booking.status === 'canceled') {
      excluded.push(timestamp(original))
      continue
    }
    lastActive = index + 1
    const start = bookingStart(booking)
    if (start.getTime() !== original.getTime() || booking.roomId !== pattern.roomId ||
        booking.durationMinutes !== pattern.durationMinutes) {
      moves.push({ original: timestamp(original), start, booking })
    }
  }
  if (!lastActive) throw bookingError('ACTION_UNAVAILABLE')
  // Google Calendar can restore a trailing EXDATE when the series has an override.
  const count = moves.length ? lastActive : entries.length
  const recurrence = ['RRULE:FREQ=WEEKLY;COUNT=' + count]
  if (excluded.length) recurrence.push('EXDATE:' + excluded.join(','))
  file.add(new Date(entries[0].originalStart), { roomName, durationMinutes: pattern.durationMinutes }, recurrence)
  for (const move of moves) file.add(move.start, move.booking, ['RECURRENCE-ID:' + move.original])
  return file.finish()
}
