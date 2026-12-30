import { effectiveWindows, isCalendarDate, SessionExpired, type Availability } from '../availability/availability'

export const durations = [30, 60, 90] as const
export type Duration = typeof durations[number]

export type BookingRequest = {
  roomId: string
  date: string
  startTime: string
  durationMinutes: Duration
  title?: string
}

export type Booking = Omit<BookingRequest, 'title'> & { id: string; endTime: string; title: string | null }

export type UpcomingBooking = Booking & { roomName: string }

export type BookingTarget = {
  roomId: string
  roomName: string
  date: string
  startTime: string
}

export function timeAfter(startTime: string, duration: number) {
  const [hours, minutes] = startTime.split(':').map(Number)
  const end = hours * 60 + minutes + duration
  return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`
}

export function canReserve(schedule: Availability | undefined, startTime: string, duration: Duration) {
  const endTime = timeAfter(startTime, duration)
  if (!schedule || !effectiveWindows(schedule).some(window => startTime >= window.startTime && endTime <= window.endTime)) return false
  return Array.from({ length: duration / 30 }, (_, index) => timeAfter(startTime, index * 30))
    .every(time => schedule.slots.some(slot => slot.startTime === time && slot.endTime === timeAfter(time, 30) && slot.status === 'available'))
}

export class BookingRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

export function weeklyDates(first: string, end: string) {
  if (!isCalendarDate(end) || end < first) return []
  const days = (Date.parse(end) - Date.parse(first)) / 86400000
  if (days >= 84) return []
  return Array.from({ length: Math.floor(days / 7) + 1 }, (_, index) =>
    new Date(Date.parse(first) + index * 7 * 86400000).toISOString().slice(0, 10))
}

export type WeeklyPreview = {
  expiresAt: string
  dates: { date: string; status: 'available' | 'closed' | 'occupied' }[]
}

export async function previewWeekly({ date, ...booking }: BookingRequest, endDate: string, signal: AbortSignal) {
  const response = await fetch('/api/booking-series/preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', signal,
    body: JSON.stringify({ ...booking, firstDate: date, endDate }),
  })
  if (response.status !== 200) return bookingFailure(response, 'Unable to preview the series.')
  const result: WeeklyPreview = await response.json()
  const dates = weeklyDates(date, endDate)
  if (!Number.isFinite(Date.parse(result.expiresAt)) || !Array.isArray(result.dates) ||
      result.dates.length !== dates.length || result.dates.some((item, i) =>
        item.date !== dates[i] || !['available', 'closed', 'occupied'].includes(item.status))) {
    throw new Error('Invalid preview')
  }
  return result
}

export async function createBooking(booking: BookingRequest, signal: AbortSignal): Promise<Booking> {
  const response = await fetch('/api/bookings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(booking),
    signal,
    cache: 'no-store',
  })
  if (response.status === 201) return response.json()
  return bookingFailure(response, 'Unable to confirm the booking.')
}

export async function rescheduleBooking(id: string, body: Omit<BookingRequest, 'title'> & { version: number }, key: string, signal: AbortSignal) {
  const response = await fetch('/api/bookings/' + encodeURIComponent(id) + '/reschedule', {
    method: 'PUT', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body), signal, cache: 'no-store',
  })
  if (response.status !== 200) return bookingFailure(response, 'Unable to confirm the change.')
  const result = await response.json()
  if (result.id !== id || result.version !== body.version + 1) throw new Error('Unconfirmed reservation change.')
}

export async function cancelBooking(bookingId: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(`/api/bookings/${encodeURIComponent(bookingId)}`, {
    method: 'DELETE',
    signal,
    cache: 'no-store',
  })
  if (response.status === 204) return
  return bookingFailure(response, 'Unable to cancel the booking.')
}

async function bookingFailure(response: Response, fallback: string): Promise<never> {
  if (response.status === 401) throw new SessionExpired()
  const error = await response.json().catch(() => null)
  if (response.status >= 400 && response.status < 500 &&
      typeof error?.code === 'string' && typeof error?.message === 'string') {
    throw new BookingRequestError(response.status, error.code, error.message)
  }
  throw new Error(fallback)
}

export function bookingTitle(booking: UpcomingBooking) {
  return booking.title || 'Room reservation'
}

export function bookingDateLabel(date: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  }).format(new Date(date + 'T00:00:00Z'))
}
