import type { Request } from 'express'
import { HttpException } from '@nestjs/common'
import { calendarDate } from './availability'

export const AMENITIES = ['accessible', 'display', 'video_conferencing', 'whiteboard', 'wifi'] as const
export type Amenity = typeof AMENITIES[number]
export type Room = { id: string; name: string; location: string | null; capacity: number | null; amenities: Amenity[] }
export type AdminRoom = Room & { active: boolean; version: number }
export type RoomDetail = AdminRoom & { futureBookingCount: number }
export type RoomFilters = { q?: string; location?: string; minCapacity?: number; amenities: Amenity[] }
export type AdminRoomQuery = RoomFilters & { status?: 'active' | 'inactive'; page: number; pageSize: number }
export type RoomMetadata = { name: string; location: string; capacity: number; amenities: Amenity[] }
export type RoomChange =
  | { action: 'create'; data: RoomMetadata }
  | { action: 'edit'; roomId: string; data: Partial<RoomMetadata> & { version: number } }
  | { action: 'status'; roomId: string; data: StatusChange }
export type StatusChange = { version: number; active: boolean; reason: string; impactToken?: string }
export type ImpactChange = { version: number; active: false; reason: string }

export const ROOM_ERRORS = {
  INVALID_REQUEST: [400, 'The administration request is invalid.'],
  INVALID_ROOM_QUERY: [400, 'Room filters or date are invalid.'],
  AUTHENTICATION_REQUIRED: [401, 'Sign in to continue.'],
  ADMIN_REQUIRED: [403, 'Administrator access is required.'],
  INVALID_ORIGIN: [403, 'Invalid request origin.'],
  ROOM_NOT_FOUND: [404, 'Room not found.'],
  CLOSURE_NOT_FOUND: [404, 'Closure not found.'],
  CLOSURE_CONFLICT: [409, 'This closure overlaps another closure.'],
  BOOKING_NOT_FOUND: [404, 'Booking not found.'],
  BOOKING_STARTED: [409, 'This booking has already started.'],
  STALE_BOOKING: [409, 'The record has changed. Reload and confirm again.'],
  STALE_ROOM: [409, 'The room has changed. Reload and confirm again.'],
  IMPACT_CHANGED: [409, 'The affected reservations have changed. Preview the impact again.'],
  ACTION_UNAVAILABLE: [409, 'This action is unavailable for the current record.'],
  IDEMPOTENCY_CONFLICT: [409, 'The operation key was used for a different request.'],
  IDENTITY_UNAVAILABLE: [503, 'Identity verification is unavailable.'],
  TEMPORARILY_UNAVAILABLE: [503, 'The operation could not be confirmed. Retry when available.'],
} as const
export type RoomErrorCode = keyof typeof ROOM_ERRORS
export function roomErrorBody(code: RoomErrorCode) { return { code, message: ROOM_ERRORS[code][1] } }
export class RoomError extends HttpException {
  constructor(readonly code: RoomErrorCode) { super(roomErrorBody(code), ROOM_ERRORS[code][0]) }
}

export function invalid(code: RoomErrorCode = 'INVALID_REQUEST'): never { throw new RoomError(code) }
export function object(value: unknown, allowed: readonly string[], code: RoomErrorCode = 'INVALID_REQUEST') {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) invalid(code)
  return value as Record<string, unknown>
}
export function text(value: unknown, min: number, max: number, code: RoomErrorCode = 'INVALID_REQUEST') {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f]/.test(value) || Buffer.from(value).toString() !== value) invalid(code)
  const trimmed = value.trim()
  if (Array.from(trimmed).length < min || Array.from(trimmed).length > max) invalid(code)
  return trimmed
}
export function integer(value: unknown, max: number, code: RoomErrorCode = 'INVALID_REQUEST') {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) invalid(code)
  return value
}
export function queryInt(value: unknown, max: number, code: RoomErrorCode) {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) invalid(code)
  return integer(Number(value), max, code)
}
function amenities(value: unknown, code: RoomErrorCode = 'INVALID_REQUEST') {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !AMENITIES.includes(item as Amenity)) || new Set(value).size !== value.length) invalid(code)
  return (value as Amenity[]).slice().sort()
}
export function roomId(value: unknown, code: RoomErrorCode = 'INVALID_REQUEST') {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9._-]{1,200}$/.test(value) || value === '.' || value === '..') invalid(code)
  return value
}
const filterFields = ['q', 'location', 'minCapacity', 'amenity']
function filters(query: Record<string, unknown>, code: RoomErrorCode): RoomFilters {
  return {
    q: query.q === undefined ? undefined : text(query.q, 1, 100, code),
    location: query.location === undefined ? undefined : text(query.location, 1, 120, code),
    minCapacity: query.minCapacity === undefined ? undefined : queryInt(query.minCapacity, 1000, code),
    amenities: query.amenity === undefined ? [] : amenities(Array.isArray(query.amenity) ? query.amenity : [query.amenity], code),
  }
}
export function parseRoomFilters(value: unknown) {
  return filters(object(value, filterFields, 'INVALID_ROOM_QUERY'), 'INVALID_ROOM_QUERY')
}
export function parseAdminRoomQuery(value: unknown): AdminRoomQuery {
  const q = object(value, [...filterFields, 'status', 'page', 'pageSize'])
  if (q.status !== undefined && q.status !== 'active' && q.status !== 'inactive') invalid()
  return { ...filters(q, 'INVALID_REQUEST'), status: q.status,
    page: q.page === undefined ? 1 : queryInt(q.page, Number.MAX_SAFE_INTEGER, 'INVALID_REQUEST'),
    pageSize: q.pageSize === undefined ? 20 : queryInt(q.pageSize, 100, 'INVALID_REQUEST') }
}
export function parseAvailabilityDate(value: unknown) {
  const q = object(value, ['date'], 'INVALID_ROOM_QUERY')
  if (typeof q.date !== 'string' || !calendarDate(q.date)) invalid('INVALID_ROOM_QUERY')
  return q.date
}
const metadataFields = ['name', 'location', 'capacity', 'amenities']
function metadata(body: Record<string, unknown>, partial: boolean): Partial<RoomMetadata> {
  return {
    ...(!partial || body.name !== undefined ? { name: text(body.name, 1, 80) } : {}),
    ...(!partial || body.location !== undefined ? { location: text(body.location, 1, 120) } : {}),
    ...(!partial || body.capacity !== undefined ? { capacity: integer(body.capacity, 1000) } : {}),
    ...(!partial || body.amenities !== undefined ? { amenities: amenities(body.amenities) } : {}),
  }
}
export function parseRoomChange(action: RoomChange['action'], body: unknown, target?: string): RoomChange {
  if (action === 'create') return { action, data: metadata(object(body, metadataFields), false) as RoomMetadata }
  const id = roomId(target)
  if (action === 'edit') {
    const input = object(body, ['version', ...metadataFields])
    const changed = metadata(input, true)
    if (!Object.keys(changed).length) invalid()
    return { action, roomId: id, data: { version: integer(input.version, 2147483647), ...changed } }
  }
  const input = object(body, ['version', 'active', 'reason', 'impactToken'])
  if (typeof input.active !== 'boolean') invalid()
  const change = { version: integer(input.version, 2147483647), active: input.active, reason: text(input.reason, 5, 200) }
  if (input.active) {
    if (input.impactToken !== undefined) invalid()
    return { action, roomId: id, data: change }
  }
  const impactToken = text(input.impactToken, 1, 300)
  if (!/^\d{1,16}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(impactToken)) invalid()
  return { action, roomId: id, data: { ...change, impactToken } }
}
export function parseImpact(body: unknown): ImpactChange {
  const input = object(body, ['version', 'command', 'change'])
  const change = object(input.change, ['active', 'reason'])
  if (input.command !== 'status' || change.active !== false) invalid()
  return { version: integer(input.version, 2147483647), active: false, reason: text(change.reason, 5, 200) }
}
export function roomRead(req: Request, admin: boolean, queryAllowed = false) {
  if (req.roomBookingInvalidAdminInput || (!queryAllowed && Object.keys(req.query).length) ||
      Number(req.get('Content-Length') ?? 0) > 0 || req.get('Transfer-Encoding')) invalid(admin ? 'INVALID_REQUEST' : 'INVALID_ROOM_QUERY')
}
export function roomWrite(req: Request) {
  if (req.roomBookingInvalidAdminInput || Object.keys(req.query).length || !req.is('application/json')) invalid()
}
