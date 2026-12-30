import { Injectable, type OnApplicationShutdown } from '@nestjs/common'
import { Pool } from 'pg'
import { withActorTransaction, type SessionActor } from '../auth/session-state'
import type { Preferences } from './preferences'
import { notificationError } from './notification-errors'

type Notification = {
  id: string
  bookingId: string | null
  type: 'SERIES_CANCELED' | 'SERIES_CONFIRMED' | 'BOOKING_CONFIRMED' | 'BOOKING_CANCELED' | 'BOOKING_RESCHEDULED'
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
      const items = rows.map(({ snapshot, bookingId, ...event }) => ({
        ...event, ...(bookingId === null ? {} : { bookingId }), ...snapshot,
      }))
      return { items, unreadCount: items.filter(item => item.readAt === null).length }
    })
  }

  async preferences(actor: SessionActor, update?: Preferences): Promise<Preferences> {
    try {
      const query = update
        ? 'SELECT public.save_notification_preferences($1,$2,$3,$4,$5,$6,$7) AS settings'
        : 'SELECT public.employee_notification_preferences($1) AS settings'
      const params = update
        ? [actor, update.version, update.confirmation, update.cancellation, update.reschedule, update.reminder, update.reminderMinutes]
        : [actor]
      const { rows } = await this.pool.query<{ settings: Preferences }>(query, params)
      return rows[0].settings
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'P0001') {
        switch (error.message) {
          case 'AUTHENTICATION_REQUIRED': case 'INVALID_PREFERENCES': case 'STALE_PREFERENCES':
            throw notificationError(error.message)
        }
      }
      throw notificationError('IDENTITY_UNAVAILABLE')
    }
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
