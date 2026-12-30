import { calendarDate } from '../rooms/availability'
import { bookingError } from './booking-errors'

export type CreateBooking = {
  roomId: string
  date: string
  startTime: string
  durationMinutes: 30 | 60 | 90
  title: string | null
}

export type Booking = CreateBooking & { id: string; endTime: string }
export type UpcomingBooking = Booking & { roomName: string; seriesId?: string }

export function parseBookingId(value: string) {
  if (value.length !== 36 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw bookingError('INVALID_BOOKING')
  }
  return value
}

function minutes(time: string) {
  const [hours, minutes] = time.split(':').map(Number)
  return hours * 60 + minutes
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && !value.includes('\u0000') &&
    Buffer.from(value, 'utf8').toString('utf8') === value
}

export function parseBooking(body: unknown): CreateBooking {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bookingError('INVALID_BOOKING')
  const input = body as Record<string, unknown>
  const fields = ['roomId', 'date', 'startTime', 'durationMinutes', 'title']
  if (Object.keys(input).some(key => !fields.includes(key))) throw bookingError('INVALID_BOOKING')

  const { roomId, date, startTime, durationMinutes, title } = input
  const day = calendarDate(date)
  if (!validText(roomId) || roomId.trim().length === 0 || typeof date !== 'string' || !day ||
    typeof startTime !== 'string' || startTime.length !== 5 || !/^(?:[01]\d|2[0-3]):(?:00|30)$/.test(startTime) ||
    (durationMinutes !== 30 && durationMinutes !== 60 && durationMinutes !== 90) ||
    (title !== undefined && !validText(title))) {
    throw bookingError('INVALID_BOOKING')
  }

  const start = minutes(startTime)
  if (start + durationMinutes > 1440 || date === '9999-12-31' && start + durationMinutes === 1440) {
    throw bookingError('INVALID_BOOKING')
  }

  return { roomId, date, startTime, durationMinutes, title: title === undefined ? null : title }
}

export function parseSeriesConfirmation(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bookingError('INVALID_BOOKING')
  const { previewId, excludedDates } = body as Record<string, unknown>
  if (Object.keys(body).length !== 2 || typeof previewId !== 'string' || !Array.isArray(excludedDates) ||
      excludedDates.length > 12 || new Set(excludedDates).size !== excludedDates.length ||
      excludedDates.some(value => !calendarDate(value))) throw bookingError('INVALID_BOOKING')
  return { previewId: parseBookingId(previewId), excludedDates: excludedDates as string[] }
}

export function parseSeriesPreview(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bookingError('INVALID_BOOKING')
  const { firstDate, endDate, ...fields } = body as Record<string, unknown>
  if ('date' in fields || typeof endDate !== 'string') throw bookingError('INVALID_BOOKING')
  const booking = parseBooking({ ...fields, date: firstDate })
  const end = calendarDate(endDate)
  const days = end ? (end.getTime() - Date.parse(booking.date)) / 86400000 : -1
  if (days < 0 || days >= 84) throw bookingError('INVALID_BOOKING')
  if (endDate === '9999-12-31' && days % 7 === 0 && minutes(booking.startTime) + booking.durationMinutes === 1440) {
    throw bookingError('INVALID_BOOKING')
  }
  return { ...booking, endDate }
}

export function endTime(booking: CreateBooking) {
  const end = minutes(booking.startTime) + booking.durationMinutes
  return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`
}

export function parseHistory(query: Record<string, unknown>) {
  const invalid = () => { throw bookingError('INVALID_BOOKING') }
  if (Object.keys(query).some(key => !['status', 'roomId', 'from', 'to', 'page', 'pageSize'].includes(key)) ||
      Object.values(query).some(value => typeof value !== 'string')) invalid()
  const { status, roomId, from, to } = query as Record<string, string | undefined>
  if (status !== undefined && !['canceled', 'upcoming', 'in_progress', 'completed'].includes(status)) invalid()
  if (roomId !== undefined && (!/^[a-zA-Z0-9._-]{1,200}$/.test(roomId) || roomId === '.' || roomId === '..')) invalid()
  if (from !== undefined && !calendarDate(from) || to !== undefined && !calendarDate(to) || from && to && from > to) invalid()
  function positive(value: unknown, fallback: number, limit: number) {
    if (value === undefined) return fallback
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || Number(value) > limit) invalid()
    return Number(value)
  }
  return [status, roomId, from, to, positive(query.page, 1, Number.MAX_SAFE_INTEGER), positive(query.pageSize, 20, 100)]
}

export function parseReschedule(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || 'title' in body) throw bookingError('INVALID_BOOKING')
  const { version, ...data } = body as Record<string, unknown>
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > 2147483647) throw bookingError('INVALID_BOOKING')
  const { roomId, date, startTime, durationMinutes } = parseBooking(data)
  if (!/^[a-zA-Z0-9._-]{1,200}$/.test(roomId) || roomId === '.' || roomId === '..') throw bookingError('INVALID_BOOKING')
  return { version, roomId, date, startTime, durationMinutes }
}
