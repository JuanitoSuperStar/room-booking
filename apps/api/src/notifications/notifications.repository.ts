import { Injectable, type OnApplicationShutdown } from '@nestjs/common'
import { Pool } from 'pg'
import { OFFICE_TIME_ZONE } from '../rooms/availability'
import { notificationError } from './notification-errors'

type Notification = {
  id: string
  bookingId: string
  type: 'BOOKING_CONFIRMED' | 'BOOKING_CANCELED'
  createdAt: Date
  readAt: Date | null
  roomName: string
  date: string
  startTime: string
  endTime: string
}

@Injectable()
export class NotificationsRepository implements OnApplicationShutdown {
  private readonly pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
  })

  async list(employeeId: string) {
    const { rows: items } = await this.pool.query<Notification>(`
      SELECT id, booking_id AS "bookingId", event_type AS type,
             created_at AS "createdAt", read_at AS "readAt", room_name AS "roomName",
             to_char(starts_at AT TIME ZONE $2::text, 'YYYY-MM-DD') AS date,
             to_char(starts_at AT TIME ZONE $2::text, 'HH24:MI') AS "startTime",
             to_char(ends_at AT TIME ZONE $2::text, 'HH24:MI') AS "endTime"
      FROM public.employee_notifications($1::uuid)
      ORDER BY created_at DESC, event_type ASC, id DESC
    `, [employeeId, OFFICE_TIME_ZONE])
    return { items, unreadCount: items.filter(item => item.readAt === null).length }
  }

  async markRead(employeeId: string, notificationId: string) {
    const { rows: [{ found }] } = await this.pool.query<{ found: boolean }>(
      'SELECT public.read_employee_notification($1::uuid, $2::uuid) AS found',
      [employeeId, notificationId],
    )
    if (!found) throw notificationError('NOTIFICATION_NOT_FOUND')
  }

  async markAllRead(employeeId: string) {
    await this.pool.query('SELECT public.read_all_employee_notifications($1::uuid)', [employeeId])
  }

  async onApplicationShutdown() {
    await this.pool.end()
  }
}
