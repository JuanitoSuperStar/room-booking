import { applyDecorators } from '@nestjs/common'
import { ApiBody, ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiResponse, type SchemaObject } from '@nestjs/swagger'
import { responseError, responseErrors } from './bookings-openapi'

const string: SchemaObject = { type: 'string' }
const nullable = { ...string, nullable: true }
const number: SchemaObject = { type: 'integer' }
const uuid: SchemaObject = { type: 'string', format: 'uuid' }
const date: SchemaObject = { type: 'string', format: 'date' }
const timestamp: SchemaObject = { type: 'string', format: 'date-time' }
const statuses = ['upcoming', 'in_progress', 'completed', 'canceled']
function dto(properties: Record<string, SchemaObject>): SchemaObject {
  return { type: 'object', required: Object.keys(properties), properties }
}
const snapshot = {
  roomId: string, roomName: string, roomLocation: nullable, date, startTime: string, endTime: string, durationMinutes: number,
}
const item = {
  ...snapshot, id: uuid, roomActive: { type: 'boolean' } as SchemaObject, title: nullable,
  status: { type: 'string', enum: statuses } as SchemaObject, version: number, canceledAt: { ...timestamp, nullable: true },
  allowedActions: { type: 'array', items: { type: 'string', enum: ['cancel', 'reschedule'] } } as SchemaObject,
}
const event = dto({ version: number, type: string, actorKind: string, occurredAt: timestamp,
  previous: { ...dto(snapshot), nullable: true }, current: dto(snapshot) })
const example = { roomId: 'room-andes', roomName: 'Andes', roomLocation: null, date: '2026-01-07',
  startTime: '10:00', endTime: '11:00', durationMinutes: 60 }
const row = { ...example, id: '1f67f1fc-77ea-414f-abad-31c0820cfddb', roomActive: true,
  title: 'Planning', status: 'completed', version: 1, canceledAt: null, allowedActions: [] }
const queries: Record<string, SchemaObject> = {
  status: item.status, roomId: string, from: date, to: date, page: { ...number, minimum: 1, default: 1 },
  pageSize: { ...number, minimum: 1, maximum: 100, default: 20 },
}

export function ApiCalendar(scope: 'booking' | 'series' = 'booking') {
  const series = scope === 'series'
  return applyDecorators(
    ApiOperation({ summary: 'Download a private calendar snapshot of an owned ' + scope }),
    ApiParam({ name: scope + 'Id', schema: uuid, example: row.id }),
    ApiQuery({ name: 'includeTitle', required: false, schema: { type: 'string', enum: ['true'] },
      description: 'Opt in to including the private title. Omit for a generic title.' }),
    ApiResponse({ status: 200, description: 'Private, uncached attachment named room-booking.ics.',
      content: { 'text/calendar': { schema: { type: 'string', format: 'binary' } } } }),
    ApiResponse({ status: 400, ...responseError('INVALID_BOOKING', 'Invalid query, body, booking ID or UTC date outside the iCalendar range.') }),
    ApiResponse({ status: 401, ...responseError('AUTHENTICATION_REQUIRED', 'Sign in to continue.') }),
    ApiResponse({ status: 404, ...responseError(series ? 'SERIES_NOT_FOUND' : 'BOOKING_NOT_FOUND', 'Unknown or foreign ' + scope + '.') }),
    ApiResponse({ status: 409, ...responseError('ACTION_UNAVAILABLE', series ? 'Entire series canceled.' : 'Canceled booking.') }),
    ApiResponse({ status: 503, ...responseErrors(['IDENTITY_UNAVAILABLE', 'TEMPORARILY_UNAVAILABLE'], 'Identity or database unavailable.') }),
  )
}

export function ApiHistory(kind: 'history' | 'rooms' | 'detail') {
  const detail = kind === 'detail', rooms = kind === 'rooms'
  const path = detail ? row.id : rooms ? 'history/rooms' : 'history?status=completed&page=1&pageSize=20'
  const schema: SchemaObject = detail ? {
    ...dto({ ...item, currentRoomName: string, events: { type: 'array', items: event } }),
    properties: { ...item, currentRoomName: string, events: { type: 'array', items: event }, seriesId: uuid, originalStart: timestamp },
  }
    : rooms ? { type: 'array', items: dto({ id: string, name: string }) }
    : dto({ items: { type: 'array', items: { ...dto(item), properties: { ...item, seriesId: uuid } } }, page: number, pageSize: number, total: number })
  const result = detail ? { ...row, currentRoomName: 'Andes North', events: [{ version: 1, type: 'BOOKING_CONFIRMED',
    actorKind: 'employee', occurredAt: '2026-01-06T14:00:00.000Z', previous: null, current: example }] }
    : rooms ? [{ id: 'room-andes', name: 'Andes North' }] : { items: [row], page: 1, pageSize: 20, total: 1 }
  return applyDecorators(
    ApiOperation({ summary: detail ? 'Read a personal booking and its events' : rooms ? 'List rooms in personal history' : 'Filter personal booking history',
      description: "const response = await fetch('/api/bookings/" + path + "')" }),
    ...(detail ? [ApiParam({ name: 'bookingId', schema: uuid, example: row.id })] : rooms ? [] :
      Object.entries(queries).map(([name, schema]) => ApiQuery({ name, required: false, schema }))),
    ApiResponse({ status: 200, description: 'Only reservations owned by the verified session.', content: { 'application/json': { schema, example: result } } }),
    ApiResponse({ status: 400, ...responseError('INVALID_BOOKING', 'Invalid query, body or booking ID.') }),
    ApiResponse({ status: 401, ...responseError('AUTHENTICATION_REQUIRED', 'Sign in to continue.') }),
    ...(detail ? [ApiResponse({ status: 404, ...responseError('BOOKING_NOT_FOUND', 'Unknown or foreign booking.') })] : []),
    ApiResponse({ status: 503, ...responseErrors(['IDENTITY_UNAVAILABLE', 'TEMPORARILY_UNAVAILABLE'], 'Identity or database unavailable.') }),
  )
}

export function ApiReschedule() {
  const change = { version: 1, roomId: 'room-sajama', date: '2030-01-09', startTime: '14:00', durationMinutes: 60 }
  const result = { ...row, ...change, version: 2, roomName: 'Sajama', endTime: '15:00', status: 'upcoming', allowedActions: ['cancel', 'reschedule'] }
  return applyDecorators(
    ApiOperation({ summary: 'Reschedule an owned future booking', description:
      `const response = await fetch('/api/bookings/${row.id}/reschedule', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
  body: JSON.stringify(${JSON.stringify(change)})
})` }),
    ApiParam({ name: 'bookingId', schema: uuid, example: row.id }),
    ApiHeader({ name: 'Origin', required: true, example: 'http://localhost:3000' }),
    ApiHeader({ name: 'Idempotency-Key', required: true, schema: uuid, example: '3f451d4f-f79e-42e7-849e-04344128cce9' }),
    ApiBody({ schema: { ...dto({ version: { ...number, minimum: 1 }, roomId: string, date,
      startTime: { type: 'string', pattern: '^(?:[01][0-9]|2[0-3]):(?:00|30)$' },
      durationMinutes: { ...number, enum: [30, 60, 90] } }), additionalProperties: false },
      examples: { move: { value: change } } }),
    ApiResponse({ status: 200, description: 'Committed reservation or original receipt on replay.',
      content: { 'application/json': { schema: dto(item), example: result } } }),
    ApiResponse({ status: 400, ...responseError('INVALID_BOOKING', 'Invalid request, past destination or unchanged interval.') }),
    ApiResponse({ status: 401, ...responseError('AUTHENTICATION_REQUIRED', 'Sign in to continue.') }),
    ApiResponse({ status: 403, ...responseError('INVALID_ORIGIN', 'Invalid origin.') }),
    ApiResponse({ status: 404, ...responseErrors(['BOOKING_NOT_FOUND', 'ROOM_NOT_FOUND'], 'Unknown or foreign booking or missing destination.') }),
    ApiResponse({ status: 409, ...responseErrors(['STALE_BOOKING', 'ACTION_UNAVAILABLE', 'BOOKING_STARTED', 'ROOM_INACTIVE',
      'ROOM_CLOSED', 'BOOKING_CONFLICT', 'IDEMPOTENCY_CONFLICT'], 'The request conflicts with current state.') }),
    ApiResponse({ status: 503, ...responseErrors(['IDENTITY_UNAVAILABLE', 'TEMPORARILY_UNAVAILABLE'], 'Retry with the original key.') }),
  )
}

export function ApiSeriesOperation(kind: 'detail' | 'cancel-preview' | 'cancel') {
  const detail = kind === 'detail'
  const preview = kind === 'cancel-preview'
  const result = detail ? dto({
    seriesId: uuid, revision: number, roomName: string,
    pattern: dto({ roomId: string, firstDate: date, endDate: date, startTime: string, durationMinutes: number, title: nullable }),
    entries: { type: 'array', items: dto({ originalStart: timestamp, originalDate: date,
      excluded: { type: 'boolean' }, booking: { ...dto({ ...item, seriesId: uuid }), nullable: true } }) },
  }) : preview ? dto({
    previewId: uuid, expiresAt: timestamp, revision: number,
    targets: { type: 'array', items: dto({ bookingId: uuid, version: number, roomId: string, roomName: string,
      startsAt: timestamp, endsAt: timestamp }) },
  }) : dto({ seriesId: uuid, revision: number, canceledIds: { type: 'array', items: uuid } })
  return applyDecorators(
    ApiOperation({ summary: detail ? 'Read an owned series' : preview ? 'Preview future cancellations' : 'Cancel future series members atomically' }),
    ApiParam({ name: 'seriesId', schema: uuid }),
    ...(detail ? [] : [
      ApiHeader({ name: 'Origin', required: true }),
      ApiBody({ schema: { ...dto(preview ? {} : { previewId: uuid }), additionalProperties: false } }),
    ]),
    ...(kind === 'cancel' ? [ApiHeader({ name: 'Idempotency-Key', required: true, schema: uuid })] : []),
    ApiResponse({ status: 200, description: 'Private result.', schema: result }),
    ApiResponse({ status: 400, ...responseError('INVALID_BOOKING', 'Invalid request.') }),
    ApiResponse({ status: 401, ...responseError('AUTHENTICATION_REQUIRED', 'Sign in to continue.') }),
    ApiResponse({ status: 403, ...responseError('INVALID_ORIGIN', 'Invalid origin.') }),
    ApiResponse({ status: 404, ...responseErrors(['SERIES_NOT_FOUND', 'PREVIEW_NOT_FOUND'], 'Unknown or foreign resource.') }),
    ApiResponse({ status: 409, ...responseErrors(['ACTION_UNAVAILABLE', 'PREVIEW_EXPIRED', 'PREVIEW_CHANGED', 'IDEMPOTENCY_CONFLICT'], 'Cancellation conflict.') }),
    ApiResponse({ status: 503, ...responseErrors(['IDENTITY_UNAVAILABLE', 'TEMPORARILY_UNAVAILABLE'], 'Identity or database unavailable.') }),
  )
}
