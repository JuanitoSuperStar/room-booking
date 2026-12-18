import { Injectable, type OnApplicationShutdown } from '@nestjs/common'
import { Pool } from 'pg'
import { OFFICE_TIME_ZONE, OPENING_HOURS, type Room, type Slot } from './availability'

@Injectable()
export class RoomsRepository implements OnApplicationShutdown {
  private readonly pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
  })

  async list(): Promise<Room[]> {
    const result = await this.pool.query<Room>('SELECT id, name FROM rooms ORDER BY name, id')
    return result.rows
  }

  async exists(roomId: string): Promise<boolean> {
    const result = await this.pool.query('SELECT id FROM rooms WHERE id = $1', [roomId])
    return result.rowCount === 1
  }

  async availability(roomId: string, date: string): Promise<Slot[]> {
    const result = await this.pool.query<Slot>(`
      SELECT to_char(slot, 'HH24:MI') AS "startTime",
             to_char(slot + interval '30 minutes', 'HH24:MI') AS "endTime",
             CASE
               WHEN (slot AT TIME ZONE $5::text) <= CURRENT_TIMESTAMP THEN 'past'
               WHEN EXISTS (
                 SELECT 1 FROM bookings
                 WHERE room_id = $1 AND canceled_at IS NULL
                   AND starts_at < ((slot + interval '30 minutes') AT TIME ZONE $5::text)
                   AND ends_at > (slot AT TIME ZONE $5::text)
               ) THEN 'occupied'
               ELSE 'available'
             END AS status
      FROM generate_series(
        $2::date + $3::time,
        $2::date + $4::time - interval '30 minutes',
        interval '30 minutes'
      ) AS schedule(slot)
      ORDER BY slot
    `, [roomId, date, OPENING_HOURS.startTime, OPENING_HOURS.endTime, OFFICE_TIME_ZONE])
    return result.rows
  }

  async onApplicationShutdown() {
    await this.pool.end()
  }
}
