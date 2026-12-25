import { SessionExpired } from '../availability/availability'

export type Notification = {
  id: string
  bookingId: string
  type: 'BOOKING_CONFIRMED' | 'BOOKING_CANCELED' | 'BOOKING_RESCHEDULED'
  canceledByAdministration?: boolean
  previous?: { roomName: string; date: string; startTime: string; endTime: string }
  createdAt: string
  readAt: string | null
  roomName: string
  date: string
  startTime: string
  endTime: string
}

export type NotificationInbox = {
  items: Notification[]
  unreadCount: number
}

export function notificationTitle(notification: Notification) {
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
