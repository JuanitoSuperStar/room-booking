import { Injectable, type OnApplicationShutdown } from '@nestjs/common'
import { Pool } from 'pg'
import { withActorTransaction, type SessionActor } from '../auth/session-state'
import { notificationError } from './notification-errors'

type Notification = {
  id: string
  bookingId: string
  type: 'BOOKING_CONFIRMED' | 'BOOKING_CANCELED' | 'BOOKING_RESCHEDULED'
  createdAt: Date
  readAt: Date | null
  snapshot: Record<string, unknown>
}

@Injectable()
export class NotificationsRepository implements OnApplicationShutdown {
  private readonly pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
  })

  async list(actor: SessionActor) {
    return withActorTransaction(this.pool, actor, () => notificationError('AUTHENTICATION_REQUIRED'), async client => {
      const { rows } = await client.query<Notification>(`
        SELECT id, booking_id AS "bookingId", event_type AS type,
               created_at AS "createdAt", read_at AS "readAt", snapshot
        FROM public.employee_notifications($1::uuid)
        ORDER BY created_at DESC, event_type ASC, id DESC
      `, [actor.employeeId])
      const items = rows.map(({ snapshot, ...event }) => ({ ...event, ...snapshot }))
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
