import { HttpException } from '@nestjs/common'

const errors = {
  INVALID_PREFERENCES: { status: 400, message: 'The notification preferences are invalid.' },
  STALE_PREFERENCES: { status: 409, message: 'Your preferences changed. Reload and review them before saving.' },
  INVALID_NOTIFICATION: { status: 400, message: 'The notification request is invalid.' },
  AUTHENTICATION_REQUIRED: { status: 401, message: 'Sign in to access notifications.' },
  IDENTITY_UNAVAILABLE: { status: 503, message: 'Identity verification is unavailable.' },
  INVALID_ORIGIN: { status: 403, message: 'Invalid request origin.' },
  NOTIFICATION_NOT_FOUND: { status: 404, message: 'Notification not found.' },
} as const

export type NotificationErrorCode = keyof typeof errors

export function notificationError(code: NotificationErrorCode) {
  return new HttpException(notificationErrorExample(code), errors[code].status)
}

export function notificationErrorExample(code: NotificationErrorCode) {
  return { code, message: errors[code].message }
}
