import { SessionExpired } from '../availability/availability'

export type Notification = {
  id: string
  createdAt: string
  readAt: string | null
} & ({
  type: 'SERIES_CANCELED'
  seriesId: string
  count: number
  occurrences: { roomName: string; date: string; startTime: string; endTime: string }[]
} | ({
  roomName: string
  startTime: string
  endTime: string
} & ({
  type: 'SERIES_CONFIRMED'
  seriesId: string
  dates: string[]
  count: number
} | {
  type: 'BOOKING_CONFIRMED' | 'BOOKING_CANCELED' | 'BOOKING_RESCHEDULED'
  bookingId: string
  date: string
  canceledByAdministration?: boolean
  previous?: { roomName: string; date: string; startTime: string; endTime: string }
})))

export type NotificationInbox = {
  items: Notification[]
  unreadCount: number
}

export function notificationTitle(notification: Notification) {
  if (notification.type === 'SERIES_CANCELED') return 'Booking series canceled'
  if (notification.type === 'SERIES_CONFIRMED') return 'Booking series confirmed'
  if (notification.type === 'BOOKING_RESCHEDULED') return 'Booking rescheduled'
  if (notification.canceledByAdministration) return 'Canceled by administration'
  return notification.type === 'BOOKING_CONFIRMED' ? 'Booking confirmed' : 'Booking canceled'
}

export async function markNotificationRead(id: string | undefined, signal: AbortSignal) {
  const path = id ? `/api/notifications/${encodeURIComponent(id)}/read` : '/api/notifications/read-all'
  const response = await fetch(path, { method: 'PATCH', cache: 'no-store', signal })
  if (response.status === 204) return
  if (response.status === 401) throw new SessionExpired()
  if (response.status === 404) throw new NotificationUnavailable()
  throw new Error('The request failed.')
}

export class NotificationUnavailable extends Error {}
