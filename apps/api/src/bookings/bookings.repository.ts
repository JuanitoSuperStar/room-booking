import { Injectable, type OnApplicationShutdown } from '@nestjs/common'
import { Pool } from 'pg'
import { OFFICE_TIME_ZONE } from '../rooms/availability'
import { type Booking, type CreateBooking, type UpcomingBooking, endTime } from './booking'
import { bookingError } from './booking-errors'

type InsertResult = { roomExists: boolean; future: boolean; id: string | null }

function databaseError(error: unknown, code: string, constraint?: string) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code &&
    (constraint === undefined || ('constraint' in error && error.constraint === constraint))
}

@Injectable()
export class BookingsRepository implements OnApplicationShutdown {
  private readonly pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
  })

  async create(employeeId: string, booking: CreateBooking): Promise<Booking> {
    try {
      return await this.insert(employeeId, booking)
    } catch (error) {
      // A concurrent exclusion check can deadlock. PostgreSQL rolls the victim
      // back, so retry the full transaction once to resolve the overlap.
      if (!databaseError(error, '40P01')) throw error
      return this.insert(employeeId, booking)
    }
  }

  private async insert(employeeId: string, booking: CreateBooking): Promise<Booking> {
    const client = await this.pool.connect()
    let discard = false
    try {
      await client.query('BEGIN')
      const { rows: [result] } = await client.query<InsertResult>(`
        WITH candidate AS (
          SELECT ($3::date + $4::time) AT TIME ZONE $6::text AS start_at
        ), eligibility AS MATERIALIZED (
          SELECT start_at, start_at > clock_timestamp() AS future,
                 EXISTS (SELECT 1 FROM rooms WHERE id = $1) AS "roomExists"
          FROM candidate
        ), inserted AS (
          INSERT INTO bookings (room_id, employee_id, starts_at, ends_at, title)
          SELECT $1, $2::uuid, start_at, start_at + $5::integer * interval '1 minute', $7
          FROM eligibility
          WHERE future AND "roomExists"
          RETURNING id
        )
        SELECT eligibility."roomExists", eligibility.future, inserted.id
        FROM eligibility LEFT JOIN inserted ON true
      `, [
        booking.roomId, employeeId, booking.date, booking.startTime,
        booking.durationMinutes, OFFICE_TIME_ZONE, booking.title,
      ])

      if (!result.future) throw bookingError('INVALID_BOOKING')
      if (!result.roomExists) throw bookingError('ROOM_NOT_FOUND')
      if (!result.id) throw new Error('Booking insert returned no ID.')

      // The exclusion constraint may have waited for another transaction.
      const { rows: [{ future }] } = await client.query<{ future: boolean }>(`
        SELECT (($1::date + $2::time) AT TIME ZONE $3::text) > clock_timestamp() AS future
      `, [booking.date, booking.startTime, OFFICE_TIME_ZONE])
      if (!future) throw bookingError('INVALID_BOOKING')

      await client.query('COMMIT')
      return { id: result.id, ...booking, endTime: endTime(booking) }
    } catch (error) {
      try {
        await client.query('ROLLBACK')
      } catch {
        discard = true
      }
      if (databaseError(error, '23P01', 'bookings_no_room_overlap')) throw bookingError('BOOKING_CONFLICT')
      if (databaseError(error, '23503', 'bookings_room_id_rooms_id_fk')) throw bookingError('ROOM_NOT_FOUND')
      if (databaseError(error, '23503', 'bookings_employee_id_employees_id_fk')) throw bookingError('AUTHENTICATION_REQUIRED')
      throw error
    } finally {
      client.release(discard)
    }
  }

  async listUpcoming(employeeId: string): Promise<UpcomingBooking[]> {
    const { rows } = await this.pool.query<UpcomingBooking>(`
      SELECT id, room_id AS "roomId", room_name AS "roomName",
             to_char(starts_at AT TIME ZONE $2::text, 'YYYY-MM-DD') AS date,
             to_char(starts_at AT TIME ZONE $2::text, 'HH24:MI') AS "startTime",
             to_char(ends_at AT TIME ZONE $2::text, 'HH24:MI') AS "endTime",
             (extract(epoch FROM ends_at - starts_at) / 60)::integer AS "durationMinutes",
             title
      FROM public.employee_upcoming_bookings($1::uuid)
      ORDER BY starts_at, id
    `, [employeeId, OFFICE_TIME_ZONE])
    return rows
  }

  async cancel(employeeId: string, bookingId: string): Promise<void> {
    const { rows: [{ outcome }] } = await this.pool.query<{ outcome: string }>(
      'SELECT public.cancel_employee_booking($1::uuid, $2::uuid) AS outcome',
      [employeeId, bookingId],
    )
    if (outcome === 'not_found') throw bookingError('BOOKING_NOT_FOUND')
    if (outcome === 'started') throw bookingError('BOOKING_STARTED')
    if (outcome !== 'canceled') throw new Error('Unexpected cancellation outcome.')
  }

  async onApplicationShutdown() {
    await this.pool.end()
  }
}
