import { HttpException } from '@nestjs/common'

const bookingErrors = {
  SERIES_NOT_FOUND: { status: 404, message: 'Booking series not found.' },
  PREVIEW_NOT_FOUND: { status: 404, message: 'Preview not found.' },
  PREVIEW_EXPIRED: { status: 409, message: 'This preview has expired. Request a new preview.' },
  PREVIEW_CHANGED: { status: 409, message: 'Availability changed. Request a new preview.' },
  INVALID_BOOKING: { status: 400, message: 'The booking data or selected time is invalid.' },
  AUTHENTICATION_REQUIRED: { status: 401, message: 'Sign in to access bookings.' },
  IDENTITY_UNAVAILABLE: { status: 503, message: 'Identity verification is unavailable.' },
  INVALID_ORIGIN: { status: 403, message: 'Invalid request origin.' },
  ROOM_NOT_FOUND: { status: 404, message: 'Room not found.' },
  ROOM_CLOSED: { status: 409, message: 'The room is closed for part or all of the requested time.' },
  ROOM_INACTIVE: { status: 409, message: 'This room no longer accepts reservations.' },
  TEMPORARILY_UNAVAILABLE: { status: 503, message: 'The booking operation could not be confirmed.' },
  BOOKING_NOT_FOUND: { status: 404, message: 'Booking not found.' },
  STALE_BOOKING: { status: 409, message: 'The record has changed. Reload and confirm again.' },
  ACTION_UNAVAILABLE: { status: 409, message: 'This action is unavailable for the current record.' },
  IDEMPOTENCY_CONFLICT: { status: 409, message: 'The operation key was used for a different request.' },
  BOOKING_STARTED: { status: 409, message: 'This booking has already started and cannot be canceled.' },
  BOOKING_CONFLICT: { status: 409, message: 'This room is already booked for the selected time.' },
} as const

export type BookingErrorCode = keyof typeof bookingErrors

export function bookingError(code: BookingErrorCode) {
  const { status, message } = bookingErrors[code]
  return new HttpException({ code, message }, status)
}

export function bookingErrorExample(code: BookingErrorCode) {
  return { code, message: bookingErrors[code].message }
}
