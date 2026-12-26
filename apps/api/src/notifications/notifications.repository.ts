import { Injectable, type OnApplicationShutdown } from '@nestjs/common'
import { Pool } from 'pg'
import { withActorTransaction, type SessionActor } from '../auth/session-state'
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

  async list(actor: SessionActor) {
    return withActorTransaction(this.pool, actor, () => notificationError('AUTHENTICATION_REQUIRED'), async client => {
      const { rows: items } = await client.query<Notification>(`
        SELECT id, booking_id AS "bookingId", event_type AS type,
               created_at AS "createdAt", read_at AS "readAt", room_name AS "roomName",
               to_char(starts_at AT TIME ZONE $2::text, 'YYYY-MM-DD') AS date,
               to_char(starts_at AT TIME ZONE $2::text, 'HH24:MI') AS "startTime",
               CASE WHEN (ends_at AT TIME ZONE $2::text)::date > (starts_at AT TIME ZONE $2::text)::date
                 AND (ends_at AT TIME ZONE $2::text)::time = time '00:00' THEN '24:00'
                 ELSE to_char(ends_at AT TIME ZONE $2::text, 'HH24:MI') END AS "endTime"
        FROM public.employee_notifications($1::uuid)
        ORDER BY created_at DESC, event_type ASC, id DESC
      `, [actor.employeeId, OFFICE_TIME_ZONE])
      return { items, unreadCount: items.filter(item => item.readAt === null).length }
    })
  }

  async markRead(actor: SessionActor, notificationId: string) {
    return withActorTransaction(this.pool, actor, () => notificationError('AUTHENTICATION_REQUIRED'), async client => {
      const { rows: [{ found }] } = await client.query<{ found: boolean }>(
        'SELECT public.read_employee_notification($1::uuid, $2::uuid) AS found',
        [actor.employeeId, notificationId],
      )
      if (!found) throw notificationError('NOTIFICATION_NOT_FOUND')
    })
  }

  async markAllRead(actor: SessionActor) {
    return withActorTransaction(this.pool, actor, () => notificationError('AUTHENTICATION_REQUIRED'), async client => {
      await client.query('SELECT public.read_all_employee_notifications($1::uuid)', [actor.employeeId])
    })
  }

  async onApplicationShutdown() {
    await this.pool.end()
  }
}
