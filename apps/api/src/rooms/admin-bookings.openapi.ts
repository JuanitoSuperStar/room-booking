import { applyDecorators } from '@nestjs/common'
import { ApiBody, ApiParam, ApiQuery, type SchemaObject } from '@nestjs/swagger'
import { adminErrors, dto, errors, keyHeader, mutationExample, operation, originHeader, response } from './rooms-openapi'

const string: SchemaObject = { type: 'string' }
const uuid: SchemaObject = { type: 'string', format: 'uuid' }
const date: SchemaObject = { type: 'string', format: 'date' }
const timestamp: SchemaObject = { type: 'string', format: 'date-time' }
const positive: SchemaObject = { type: 'integer', minimum: 1 }
const reason: SchemaObject = { type: 'string', minLength: 5, maxLength: 200 }
const page = { from: date, to: date, page: { ...positive, default: 1 }, pageSize: { ...positive, default: 20, maximum: 100 } }
export const bookingFields = {
  status: { type: 'string', enum: ['upcoming', 'in_progress', 'completed', 'canceled'] } as SchemaObject,
  roomId: string, employeeId: uuid,
}
export const auditFields = {
  area: { type: 'string', enum: ['user', 'room', 'schedule', 'booking'] } as SchemaObject,
  action: string, actorId: uuid, targetId: string,
  outcome: { type: 'string', enum: ['intent', 'denied', 'completed', 'partial', 'failure', 'recovery', 'redacted'] } as SchemaObject,
}
const booking = dto({
  id: uuid, ...bookingFields, roomName: string, roomLocation: { ...string, nullable: true },
  date, startTime: string, endTime: string, durationMinutes: positive, version: positive,
  canceledAt: { ...timestamp, nullable: true }, allowedActions: { type: 'array', items: { type: 'string', enum: ['cancel'] } },
})
const audit = dto({
  id: uuid, ...auditFields, actorId: { ...uuid, nullable: true }, targetKind: string,
  targetId: { ...string, nullable: true }, reason: { ...string, nullable: true }, createdAt: timestamp,
  summary: { type: 'object', description: 'Allowlisted fields for the event area.' },
})
const id = '1f67f1fc-77ea-414f-abad-31c0820cfddb'
const sample = {
  id, employeeId: '10000000-0000-4000-8000-000000000002', roomId: 'room-sajama', roomName: 'Sajama',
  roomLocation: 'Floor 1', date: '2030-01-09', startTime: '14:00', endTime: '15:00', durationMinutes: 60,
  version: 2, status: 'upcoming', canceledAt: null, allowedActions: ['cancel'],
}
const command = { version: 2, reason: 'Room access temporarily unavailable' }
const canceledAt = '2030-01-08T15:20:00.000Z'
const event = {
  id: 'b5b27447-c3cb-4f8c-aa21-d814e71dfcce', area: 'booking', action: 'cancel',
  actorId: '10000000-0000-4000-8000-000000000001', targetKind: 'booking', targetId: id,
  outcome: 'completed', reason: command.reason, createdAt: canceledAt,
  summary: { roomName: 'Sajama', date: sample.date, startTime: sample.startTime, endTime: sample.endTime,
    beforeStatus: 'upcoming', afterStatus: 'canceled' },
}

export function ApiAdminRecords(kind: 'list' | 'detail' | 'cancel' | 'audit') {
  const feed = kind === 'audit', cancel = kind === 'cancel', single = kind === 'detail' || cancel
  const path = '/api/admin/' + (feed ? 'audit?area=booking&action=cancel' :
    single ? 'bookings/' + id + (cancel ? '/cancel' : '') : 'bookings?status=upcoming&roomId=room-sajama')
  const fields = { ...(feed ? auditFields : bookingFields), ...page }
  const schema = single ? booking : dto({ items: { type: 'array', items: feed ? audit : booking },
    page: positive, pageSize: positive, total: { type: 'integer', minimum: 0 } })
  const result = cancel ? { ...sample, version: 3, status: 'canceled', canceledAt, allowedActions: [] }
    : single ? sample : { items: [feed ? event : sample], page: 1, pageSize: 20, total: 1 }
  return applyDecorators(
    operation(feed ? 'Read the redacted administrative audit' : cancel ? 'Cancel a future reservation on behalf of its owner'
      : single ? 'Read operational booking details' : 'Filter operational bookings',
      cancel ? mutationExample(path, 'POST', command) : "const response = await fetch('" + path + "')"),
    ...(single ? [ApiParam({ name: 'bookingId', schema: uuid, example: id })]
      : Object.entries(fields).map(([name, schema]) => ApiQuery({ name, schema, required: false }))),
    ...(cancel ? [originHeader(), keyHeader(), ApiBody({ schema: dto({ version: positive, reason }), examples: { default: { value: command } } })] : []),
    response(200, schema, result, feed ? 'Redacted events, newest first.' : 'Operational booking data without private titles.'),
    ...errors(...adminErrors, ...(single ? ['BOOKING_NOT_FOUND'] as const : []),
      ...(cancel ? ['INVALID_ORIGIN', 'STALE_BOOKING', 'BOOKING_STARTED', 'ACTION_UNAVAILABLE', 'IDEMPOTENCY_CONFLICT'] as const : [])),
  )
}
