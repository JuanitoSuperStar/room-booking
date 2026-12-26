import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common'
import { Pool, type PoolClient } from 'pg'
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth-config'
import { withActorTransaction, type SessionActor } from '../auth/session-state'
import type { Availability } from './availability'
import type { ScheduleChange } from './schedule-contract'
import { ROOM_ERRORS, RoomError, type RoomErrorCode, type AdminRoom, type AdminRoomQuery, type ImpactChange,
  type Room, type RoomChange, type RoomDetail, type RoomFilters } from './room-contract'
import { RoomSigning } from './room-crypto'

const roomColumns = 'id, name, location, capacity, amenities'
const filterSql = `($1::text IS NULL OR strpos(lower(name),lower($1)) > 0 OR strpos(lower(location),lower($1)) > 0)
  AND ($2::text IS NULL OR strpos(lower(location),lower($2)) > 0)
  AND ($3::int IS NULL OR capacity >= $3) AND amenities @> $4::text[]`
function filterParams(filters: RoomFilters) {
  return [filters.q ?? null, filters.location ?? null, filters.minCapacity ?? null, filters.amenities]
}
type ImpactData = {
  roomId: string; version: number; affectedCount: number; affectedRanges: { date: string; startTime: string; endTime: string }[]
  digest: string; expiresAtMs: number
}
type CommandReceipt = { status: 200 | 201; body: AdminRoom }

@Injectable()
export class RoomsRepository implements OnApplicationShutdown {
  private readonly pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 })
  private readonly signing: RoomSigning
  constructor(@Inject(AUTH_CONFIG) config: AuthConfig) { this.signing = new RoomSigning(config.sessionSecret) }

  private async transaction<T>(actor: SessionActor, admin: boolean, execute: (client: PoolClient) => Promise<T>) {
    if (admin && actor.role !== 'administrator') throw new RoomError('ADMIN_REQUIRED')
    for (let attempt = 0; ; attempt++) {
      try { return await withActorTransaction(this.pool, actor, () => new RoomError('AUTHENTICATION_REQUIRED'), execute, true) }
      catch (error) {
        if (error instanceof RoomError) throw error
        const sqlState = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
        if (sqlState === 'P0001' && error instanceof Error && Object.hasOwn(ROOM_ERRORS, error.message)) throw new RoomError(error.message as RoomErrorCode)
        if (sqlState === '23P01') throw new RoomError('CLOSURE_CONFLICT')
        if (sqlState === '23514' || sqlState === '23502') throw new RoomError('INVALID_REQUEST')
        if (attempt < 1 && (sqlState === '40P01' || sqlState === '40001' || sqlState === '55P03')) continue
        throw new RoomError('TEMPORARILY_UNAVAILABLE')
      }
    }
  }

  list(actor: SessionActor, filters: RoomFilters) {
    return this.transaction(actor, false, async client => {
      const { rows } = await client.query<Room>(`SELECT ${roomColumns} FROM public.rooms WHERE active AND ${filterSql} ORDER BY lower(name),id`, filterParams(filters))
      return rows
    })
  }

  adminList(actor: SessionActor, filters: AdminRoomQuery) {
    return this.transaction(actor, true, async client => {
      const offset = (BigInt(filters.page) - 1n) * BigInt(filters.pageSize)
      const { rows: [result] } = await client.query<{ items: AdminRoom[]; total: number }>(`
        WITH filtered AS MATERIALIZED (SELECT ${roomColumns},active,version FROM public.rooms
          WHERE ${filterSql} AND ($5::boolean IS NULL OR active=$5)),
        page AS (SELECT * FROM filtered ORDER BY lower(name),id LIMIT $6 OFFSET $7::bigint)
        SELECT (SELECT count(*)::int FROM filtered) AS total,
          coalesce((SELECT jsonb_agg(to_jsonb(page) ORDER BY lower(name),id) FROM page),'[]'::jsonb) AS items
      `, [...filterParams(filters), filters.status === undefined ? null : filters.status === 'active', filters.pageSize, offset.toString()])
      return { ...result, page: filters.page, pageSize: filters.pageSize }
    })
  }

  detail(actor: SessionActor, roomId: string) {
    return this.transaction(actor, true, async client => {
      const { rows: [room] } = await client.query<RoomDetail>(`
        SELECT ${roomColumns},active,version,
          (SELECT count(*)::int FROM public.bookings WHERE room_id=r.id AND canceled_at IS NULL AND starts_at > statement_timestamp()) AS "futureBookingCount"
        FROM public.rooms r WHERE id=$1
      `, [roomId])
      if (!room) throw new RoomError('ROOM_NOT_FOUND')
      return room
    })
  }

  availability(actor: SessionActor, roomId: string, date: string): Promise<Availability> {
    return this.transaction(actor, false, async client => {
      const { rows } = await client.query('SELECT public.room_availability($1,$2,$3) AS data', [actor, roomId, date])
      return rows[0].data
    })
  }

  schedule(actor: SessionActor, roomId: string, range?: { from: string; to: string }, closureId?: string) {
    return this.transaction(actor, true, async client => {
      const { rows } = await client.query('SELECT public.read_room_schedule($1,$2,$3,$4,$5) AS data',
        [actor, roomId, range?.from, range?.to, closureId])
      return rows[0].data
    })
  }

  scheduleCommand(actor: SessionActor, key: string, roomId: string, change: ScheduleChange, token: string) {
    const impact = this.signing.verify(actor.employeeId, roomId, change, token)
    return this.transaction(actor, true, async client => {
      const { rows } = await client.query<{ receipt: { status: number; body: { closure?: { id: string } } } }>(
        'SELECT public.apply_room_schedule($1,$2,$3,$4,$5,$6,$7) AS receipt',
        [actor, key, this.signing.fingerprint({ roomId, change, token }), roomId, change, impact?.digest, impact?.expiry])
      return rows[0].receipt
    })
  }

  preview(actor: SessionActor, roomId: string, change: ImpactChange | ScheduleChange) {
    return this.transaction(actor, true, async client => {
      const { rows: [{ preview }] } = await client.query<{ preview: ImpactData }>(
        'action' in change ? 'SELECT public.preview_room_schedule($1,$2,$3) AS preview' :
          'SELECT public.preview_room_deactivation($1,$2,$3) AS preview', [actor, roomId, 'action' in change ? change : change.version])
      const { digest, expiresAtMs, ...details } = preview
      return { ...details, expiresAt: new Date(expiresAtMs).toISOString(), impactToken: this.signing.sign(actor.employeeId, roomId, change, digest, expiresAtMs) }
    })
  }

  command(actor: SessionActor, key: string, change: RoomChange) {
    const target = change.action === 'create' ? null : change.roomId
    const impact = change.action === 'status' && !change.data.active ? this.signing.verify(actor.employeeId, change.roomId, change.data) : null
    return this.transaction(actor, true, async client => {
      const { rows: [{ receipt }] } = await client.query<{ receipt: CommandReceipt }>(`
        SELECT public.apply_room_command($1::jsonb,$2::uuid,$3,$4,$5,$6::jsonb,$7,$8::bigint) AS receipt
      `, [JSON.stringify(actor), key, this.signing.fingerprint(change), change.action, target,
        JSON.stringify(change.data), impact?.digest ?? null, impact?.expiry ?? null])
      return receipt
    })
  }

  adminRecords(actor: SessionActor, query: string, params: unknown[]) {
    return this.transaction(actor, true, async client => {
      const { rows } = await client.query(query, [actor, ...params])
      return rows[0].data
    })
  }

  adminCancel(actor: SessionActor, key: string, id: string, version: number, reason: string) {
    const fingerprint = this.signing.fingerprint({ action: 'booking.cancel', id, version, reason })
    return this.adminRecords(actor, 'SELECT public.admin_cancel_booking($1,$2,$3,$4,$5,$6) AS data',
      [key, fingerprint, id, version, reason])
  }

  async onApplicationShutdown() { await this.pool.end() }
}
