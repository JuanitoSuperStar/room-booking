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

export type UpcomingBooking = Booking & { roomName: string; seriesId?: string }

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
  constructor(readonly status: number, readonly code: string, message: string, readonly changedDates: string[] = []) {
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

const identifier = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export type WeeklyPreview = {
  previewId: string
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
  if (!identifier.test(result.previewId) || !Number.isFinite(Date.parse(result.expiresAt)) || !Array.isArray(result.dates) ||
      result.dates.length !== dates.length || result.dates.some((item, i) =>
        item.date !== dates[i] || !['available', 'closed', 'occupied'].includes(item.status))) {
    throw new Error('Invalid preview')
  }
  return result
}

export type SeriesOperation = {
  key: string
  body: { previewId: string; excludedDates: string[] }
  selected: string[]
}

export type CancellationPreview = {
  previewId: string
  expiresAt: string
  revision: number
  targets: { bookingId: string; roomName: string; startsAt: string; endsAt: string }[]
}

export type CancellationOperation = {
  seriesId: string
  key: string
  body: { previewId: string }
  revision: number
  targets: string[]
}

export async function previewCancellation(seriesId: string, signal: AbortSignal) {
  const response = await fetch('/api/booking-series/' + encodeURIComponent(seriesId) + '/cancel-preview', {
    method: 'POST', cache: 'no-store', signal, headers: { 'Content-Type': 'application/json' }, body: '{}',
  })
  if (response.status !== 200) return bookingFailure(response, 'Unable to preview cancellation.')
  const preview: CancellationPreview = await response.json()
  if (!identifier.test(preview.previewId) || !Number.isFinite(Date.parse(preview.expiresAt)) ||
      !Number.isSafeInteger(preview.revision) || preview.revision < 1 ||
      !Array.isArray(preview.targets) || !preview.targets.length || preview.targets.length > 12 ||
      preview.targets.some(target => !identifier.test(target.bookingId) || !target.roomName ||
        !Number.isFinite(Date.parse(target.startsAt)) || !(Date.parse(target.endsAt) > Date.parse(target.startsAt))) ||
      new Set(preview.targets.map(target => target.bookingId)).size !== preview.targets.length) {
    throw new Error('Invalid cancellation preview')
  }
  return preview
}

export async function cancelWeekly(operation: CancellationOperation, signal: AbortSignal) {
  const response = await fetch('/api/booking-series/' + encodeURIComponent(operation.seriesId) + '/cancel', {
    method: 'POST', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operation.key },
    body: JSON.stringify(operation.body),
  })
  if (response.status !== 200) return bookingFailure(response, 'Unable to cancel the series.')
  const receipt = await response.json()
  if (receipt.seriesId !== operation.seriesId || receipt.revision !== operation.revision + 1 ||
      !Array.isArray(receipt.canceledIds) || receipt.canceledIds.length !== operation.targets.length ||
      !operation.targets.every(id => receipt.canceledIds.includes(id))) {
    throw new Error('Invalid cancellation receipt')
  }
}

export async function confirmWeekly(operation: SeriesOperation, signal: AbortSignal) {
  const response = await fetch('/api/booking-series', {
    method: 'POST', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operation.key },
    body: JSON.stringify(operation.body),
  })
  if (response.status !== 201) return bookingFailure(response, 'Unable to confirm the series.')
  const receipt = await response.json()
  if (!identifier.test(receipt.seriesId) || receipt.revision !== 1 ||
      !Array.isArray(receipt.excludedDates) || receipt.excludedDates.length !== operation.body.excludedDates.length ||
      receipt.excludedDates.some((date: string, i: number) => date !== operation.body.excludedDates[i]) ||
      !Array.isArray(receipt.bookings) || receipt.bookings.length !== operation.selected.length ||
      receipt.bookings.some((item: { bookingId: string; originalDate: string }, i: number) =>
        !identifier.test(item.bookingId) || item.originalDate !== operation.selected[i]) ||
      new Set(receipt.bookings.map((item: { bookingId: string }) => item.bookingId)).size !== receipt.bookings.length) {
    throw new Error('Invalid series receipt')
  }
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
    const changedDates = Array.isArray(error.changes) ? error.changes.map((item: { date: string }) => item?.date) : []
    throw new BookingRequestError(response.status, error.code, error.message, changedDates)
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
