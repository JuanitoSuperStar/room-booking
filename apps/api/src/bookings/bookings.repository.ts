import { createHmac } from 'node:crypto'
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth-config'
import { Inject, HttpException, Injectable, type OnModuleInit, type OnApplicationShutdown } from '@nestjs/common'
import { Pool } from 'pg'
import { transaction, withActorTransaction, type SessionActor } from '../auth/session-state'
import { OFFICE_TIME_ZONE } from '../rooms/availability'
import { type Booking, type CreateBooking, type UpcomingBooking, endTime } from './booking'
import { bookingError, bookingErrorExample, type BookingErrorCode } from './booking-errors'

function databaseError(error: unknown, code: string, constraint?: string) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code &&
    (constraint === undefined || ('constraint' in error && error.constraint === constraint))
}

function domainFailure(error: unknown): BookingErrorCode | undefined {
  if (databaseError(error, 'P0001') && error instanceof Error) {
    switch (error.message) {
      case 'STALE_BOOKING': case 'BOOKING_STARTED': case 'BOOKING_NOT_FOUND': case 'ACTION_UNAVAILABLE': case 'IDEMPOTENCY_CONFLICT':
      case 'SERIES_NOT_FOUND': case 'PREVIEW_NOT_FOUND': case 'PREVIEW_EXPIRED': case 'PREVIEW_CHANGED':
      case 'INVALID_BOOKING': case 'ROOM_NOT_FOUND': case 'ROOM_CLOSED': case 'ROOM_INACTIVE': case 'AUTHENTICATION_REQUIRED':
        return error.message
    }
  }
  if (databaseError(error, '23P01', 'bookings_no_room_overlap')) return 'BOOKING_CONFLICT'
  if (databaseError(error, '23503', 'bookings_room_id_rooms_id_fk')) return 'ROOM_NOT_FOUND'
  if (databaseError(error, '23503', 'bookings_employee_id_employees_id_fk')) return 'AUTHENTICATION_REQUIRED'
}

@Injectable()
export class BookingsRepository implements OnModuleInit, OnApplicationShutdown {
  private readonly pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 })

  private readonly rescheduleKey: Buffer

  constructor(@Inject(AUTH_CONFIG) config: AuthConfig) {
    this.rescheduleKey = createHmac('sha256', config.sessionSecret).update('room-booking:reschedule:v1').digest()
  }

  private async transaction<T>(run: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try { return await run() }
      catch (error) {
        const code = domainFailure(error)
        if (code) throw bookingError(code)
        if (error instanceof HttpException) throw error
        // Retry only a transaction the database has explicitly rolled back.
        if (attempt >= 1 || !['40P01', '40001', '55P03'].some(code => databaseError(error, code))) {
          throw bookingError('TEMPORARILY_UNAVAILABLE')
        }
      }
    }
  }

  seriesDetail(actor: SessionActor, seriesId: string) {
    return this.read(actor, 'SELECT public.employee_series_detail($1,$2) AS data', [seriesId], 'SERIES_NOT_FOUND')
  }

  cancelPreview(actor: SessionActor, seriesId: string) {
    return this.read(actor, 'SELECT public.preview_series_cancellation($1,$2) AS data', [seriesId])
  }

  cancelSeries(actor: SessionActor, key: string, seriesId: string, previewId: string) {
    return this.read(actor, 'SELECT public.cancel_booking_series($1,$2,$3,$4) AS data', [key, seriesId, previewId])
  }

  async confirm(actor: SessionActor, key: string, input: { previewId: string; excludedDates: string[] }) {
    return this.transaction(() => withActorTransaction(this.pool, actor, () => bookingError('AUTHENTICATION_REQUIRED'), async client => {
      try {
        const { rows } = await client.query(
          'SELECT public.confirm_booking_series($1,$2,$3,$4) AS result',
          [actor, key, input.previewId, input.excludedDates],
        )
        return rows[0].result
      } catch (error) {
        if (databaseError(error, 'P0001') && error instanceof Error && error.message === 'PREVIEW_CHANGED' &&
            'detail' in error && typeof error.detail === 'string') {
          throw new HttpException({ ...bookingErrorExample('PREVIEW_CHANGED'), changes: JSON.parse(error.detail) }, 409)
        }
        throw error
      }
    }, true))
  }

  async preview(actor: SessionActor, booking: CreateBooking & { endDate: string }) {
    return this.transaction(() => withActorTransaction(this.pool, actor, () => bookingError('AUTHENTICATION_REQUIRED'), async client => {
      const { rows } = await client.query<{ preview: unknown }>(
        'SELECT public.preview_booking_series($1,$2,$3,$4,$5,$6,$7) AS preview',
        [actor, booking.roomId, booking.date, booking.endDate, booking.startTime, booking.durationMinutes, booking.title],
      )
      return rows[0].preview
    }, true))
  }

  async create(actor: SessionActor, booking: CreateBooking): Promise<Booking> {
    return this.transaction(() => withActorTransaction(this.pool, actor, () => bookingError('AUTHENTICATION_REQUIRED'), async client => {
      const { rows: [{ id }] } = await client.query<{ id: string }>(`
        SELECT public.create_employee_booking($1::jsonb,$2,$3::date,$4::time,$5::int,$6) AS id
      `, [JSON.stringify(actor), booking.roomId, booking.date, booking.startTime, booking.durationMinutes, booking.title])
      return { id, ...booking, endTime: endTime(booking) }
    }, true))
  }

  async listUpcoming(actor: SessionActor): Promise<UpcomingBooking[]> {
    return this.transaction(() => withActorTransaction(this.pool, actor, () => bookingError('AUTHENTICATION_REQUIRED'), async client => {
      const { rows } = await client.query<UpcomingBooking>(`
        SELECT id, room_id AS "roomId", room_name AS "roomName",
               to_char(starts_at AT TIME ZONE $2::text, 'YYYY-MM-DD') AS date,
               to_char(starts_at AT TIME ZONE $2::text, 'HH24:MI') AS "startTime",
               CASE WHEN (ends_at AT TIME ZONE $2::text)::date > (starts_at AT TIME ZONE $2::text)::date
                 AND (ends_at AT TIME ZONE $2::text)::time = time '00:00' THEN '24:00'
                 ELSE to_char(ends_at AT TIME ZONE $2::text, 'HH24:MI') END AS "endTime",
               (extract(epoch FROM ends_at - starts_at) / 60)::integer AS "durationMinutes",
               title, series_id AS "seriesId"
        FROM public.employee_upcoming_with_series($1::uuid)
        ORDER BY starts_at, id
      `, [actor.employeeId, OFFICE_TIME_ZONE])
      return rows.map(({ seriesId, ...booking }) => seriesId ? { ...booking, seriesId } : booking)
    }, true))
  }

  private read(actor: SessionActor, query: string, params: unknown[], missing: BookingErrorCode = 'BOOKING_NOT_FOUND') {
    return this.transaction(() => withActorTransaction(this.pool, actor, () => bookingError('AUTHENTICATION_REQUIRED'), async client => {
      const { rows } = await client.query(query, [actor, ...params])
      if (!rows[0].data) throw bookingError(missing)
      return rows[0].data
    }, true))
  }

  history(actor: SessionActor, filters: unknown[]) {
    return this.read(actor, 'SELECT public.employee_booking_history($1,$2,$3,$4,$5,$6,$7) AS data', filters)
  }

  historyRooms(actor: SessionActor) {
    return this.read(actor, 'SELECT public.employee_history_rooms($1) AS data', [])
  }

  detail(actor: SessionActor, id: string) {
    return this.read(actor, 'SELECT public.employee_booking_detail($1,$2) AS data', [id])
  }

  reschedule(actor: SessionActor, key: string, id: string, change: ReturnType<typeof import('./booking').parseReschedule>) {
    const fingerprint = createHmac('sha256', this.rescheduleKey).update(JSON.stringify([id, change])).digest('hex')
    return this.read(actor, 'SELECT public.reschedule_employee_booking($1,$2,$3,$4,$5,$6,$7,$8,$9) AS data',
      [key, fingerprint, id, change.version, change.roomId, change.date, change.startTime, change.durationMinutes])
  }

  async cancel(actor: SessionActor, bookingId: string): Promise<void> {
    return this.transaction(() => withActorTransaction(this.pool, actor, () => bookingError('AUTHENTICATION_REQUIRED'), async client => {
      const { rows: [{ outcome }] } = await client.query<{ outcome: string }>(
        'SELECT public.cancel_employee_booking($1::jsonb,$2::uuid) AS outcome',
        [JSON.stringify(actor), bookingId],
      )
      if (outcome === 'not_found') throw bookingError('BOOKING_NOT_FOUND')
      if (outcome === 'started') throw bookingError('BOOKING_STARTED')
      if (outcome !== 'canceled') throw new Error('Unexpected cancellation outcome.')
    }, true))
  }

  private cleanupTimer?: NodeJS.Timeout
  private cleanup?: Promise<void>
  private stopping = false

  onModuleInit() {
    this.scheduleCleanup()
  }

  private scheduleCleanup() {
    this.cleanup = this.purgeExpiredPreviews().finally(() => {
      if (!this.stopping) {
        this.cleanupTimer = setTimeout(() => this.scheduleCleanup(), 60_000)
        this.cleanupTimer.unref()
      }
    })
  }

  private async purgeExpiredPreviews() {
    try {
      while (!this.stopping) {
        const count = await transaction(this.pool, async client => {
          await client.query("SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '8s'")
          const { rows } = await client.query<{ count: number }>('SELECT public.purge_series_previews() AS count')
          return rows[0].count
        })
        if (count < 100) return
      }
    } catch {
      // Retry on the next scheduled pass without exposing private patterns.
    }
  }

  async onApplicationShutdown() {
    this.stopping = true
    clearTimeout(this.cleanupTimer)
    await this.cleanup
    await this.pool.end()
  }
}
