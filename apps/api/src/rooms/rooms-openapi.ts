import { applyDecorators } from '@nestjs/common'
import { ApiBody, ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger'
import type { SchemaObject } from '@nestjs/swagger'
import type { ScheduleAction } from './schedule-contract'
import { OFFICE_TIME_ZONE, OPENING_HOURS } from './availability'
import { AMENITIES, ROOM_ERRORS, roomErrorBody, type RoomErrorCode, type RoomChange } from './room-contract'

const id: SchemaObject = { type: 'string', example: 'room-andes' }
const name: SchemaObject = { type: 'string', minLength: 1, maxLength: 80 }
const location: SchemaObject = { type: 'string', minLength: 1, maxLength: 120 }
const capacity: SchemaObject = { type: 'integer', minimum: 1, maximum: 1000 }
const amenities: SchemaObject = { type: 'array', uniqueItems: true, maxItems: 5, items: { type: 'string', enum: [...AMENITIES] } }
const version: SchemaObject = { type: 'integer', minimum: 1 }
const reason: SchemaObject = { type: 'string', minLength: 5, maxLength: 200 }
const impactToken: SchemaObject = { type: 'string', maxLength: 300, description: 'Opaque signed confirmation returned by the impact endpoint.' }
const metadata = { name, location, capacity, amenities }
const roomProperties = { id, name, location: { ...location, nullable: true }, capacity: { ...capacity, nullable: true }, amenities }
const adminProperties = { ...roomProperties, active: { type: 'boolean' }, version }
export function dto(properties: Record<string, SchemaObject>): SchemaObject { return { type: 'object', additionalProperties: false, required: Object.keys(properties), properties } }
const room = dto(roomProperties), adminRoom = dto(adminProperties)
const detail = dto({ ...adminProperties, futureBookingCount: { type: 'integer', minimum: 0 } })
const page = dto({ items: { type: 'array', items: adminRoom }, page: version, pageSize: { ...version, maximum: 100 }, total: { type: 'integer', minimum: 0 } })
const sample = { id: 'room-andes', name: 'Andes', location: 'Floor 2', capacity: 8, amenities: ['display', 'whiteboard'] }
const sampleAdmin = { ...sample, active: true, version: 4 }
const versionKey = '98d1f87b-606a-4fa0-8beb-dcdbc3ac767e'
const sampleToken = '1894010700000.' + 'a'.repeat(64) + '.' + 'b'.repeat(64)
const range = dto({ date: { type: 'string', format: 'date' }, startTime: { type: 'string' }, endTime: { type: 'string' } })
const sampleImpact = { roomId: sample.id, version: 4, affectedCount: 1, affectedRanges: [{ date: '2030-01-07', startTime: '10:00', endTime: '11:00' }], impactToken: sampleToken, expiresAt: '2030-01-06T18:05:00.000Z' }

export function response(status: number, schema: SchemaObject, example: unknown, description: string, headers?: Record<string, { schema: SchemaObject; example: string }>) {
  return ApiResponse({ status, description, content: { 'application/json': { schema, example } }, ...(headers ? { headers } : {}) })
}
export function errors(...codes: RoomErrorCode[]) {
  const byStatus = new Map<number, RoomErrorCode[]>()
  for (const code of codes) {
    const status = ROOM_ERRORS[code][0]
    byStatus.set(status, [...(byStatus.get(status) ?? []), code])
  }
  return [...byStatus].map(([status, group]) => {
    const schema = dto({ code: { type: 'string', enum: group }, message: { type: 'string' } })
    return ApiResponse({ status, description: group.map(code => ROOM_ERRORS[code][1]).join(' '), content: { 'application/json': {
      schema, ...(group.length === 1 ? { example: roomErrorBody(group[0]) } :
        { examples: Object.fromEntries(group.map(code => [code, { value: roomErrorBody(code) }])) })
    } } })
  })
}
const employeeErrors = ['INVALID_ROOM_QUERY', 'AUTHENTICATION_REQUIRED', 'IDENTITY_UNAVAILABLE', 'TEMPORARILY_UNAVAILABLE'] as const
export const adminErrors = ['INVALID_REQUEST', 'AUTHENTICATION_REQUIRED', 'ADMIN_REQUIRED', 'IDENTITY_UNAVAILABLE', 'TEMPORARILY_UNAVAILABLE'] as const
const roomParameter = () => ApiParam({ name: 'roomId', schema: id, required: true })
export const originHeader = () => ApiHeader({ name: 'Origin', required: true, example: 'http://localhost:3000' })
export const keyHeader = () => ApiHeader({ name: 'Idempotency-Key', required: true, schema: { type: 'string', format: 'uuid' }, example: versionKey })
const filterDecorators = () => [
  ApiQuery({ name: 'q', required: false, schema: { type: 'string', maxLength: 100 }, description: 'Literal substring of room name or location.', example: 'and' }),
  ApiQuery({ name: 'location', required: false, schema: location, example: 'Floor 2' }),
  ApiQuery({ name: 'minCapacity', required: false, schema: capacity, example: 6 }),
  ApiQuery({ name: 'amenity', required: false, schema: amenities, style: 'form', explode: true, description: 'Repeat the key to require every amenity.', example: ['display', 'whiteboard'] }),
]
export function operation(summary: string, request: string) { return ApiOperation({ summary, description: 'Requires the verified same-origin session cookie.\n\n```js\n' + request + '\nconsole.log(response.status, await response.json())\n```' }) }
export function mutationExample(path: string, method: string, body: unknown, keyed = true) {
  return `const response = await fetch('${path}', {\n  method: '${method}',\n  headers: { 'Content-Type': 'application/json'${keyed ? ", 'Idempotency-Key': crypto.randomUUID()" : ''} },\n  body: JSON.stringify(${JSON.stringify(body)})\n})`
}
export function ApiRoomsList() {
  return applyDecorators(operation('Search active meeting rooms', "const response = await fetch('/api/rooms?q=and&minCapacity=6&amenity=display')"),
    ...filterDecorators(), response(200, { type: 'array', items: room }, [sample], 'Active rooms sorted by name and ID.'), ...errors(...employeeErrors))
}
export function ApiAdminRoomList() {
  return applyDecorators(operation('Search the administrator room directory', "const response = await fetch('/api/admin/rooms?status=active&page=1&pageSize=20')"),
    ...filterDecorators(), ApiQuery({ name: 'status', required: false, schema: { type: 'string', enum: ['active','inactive'] } }),
    ApiQuery({ name: 'page', required: false, schema: { ...version, default: 1 } }), ApiQuery({ name: 'pageSize', required: false, schema: { ...version, maximum: 100, default: 20 } }),
    response(200, page, { items: [sampleAdmin], page: 1, pageSize: 20, total: 1 }, 'Paginated room directory.'), ...errors(...adminErrors))
}
export function ApiAdminRoomDetail() {
  return applyDecorators(operation('Read room configuration and future booking count', "const response = await fetch('/api/admin/rooms/room-andes')"), roomParameter(),
    response(200, detail, { ...sampleAdmin, futureBookingCount: 2 }, 'Current room metadata and version.'), ...errors(...adminErrors, 'ROOM_NOT_FOUND'))
}
export function ApiRoomImpact() {
  const body = { version: 4, command: 'status', change: { active: false, reason: 'Room renovation' } }
  return applyDecorators(operation('Preview reservations affected by a status or schedule change', mutationExample('/api/admin/rooms/room-andes/impact','POST',body,false)),
    roomParameter(), originHeader(), ApiBody({ schema: { oneOf: [dto({ version, command: { type: 'string', enum: ['status'] }, change: dto({ active: { type: 'boolean', enum: [false] }, reason }) }),
      ...Object.entries(scheduleSpecs).map(([command, spec]) => dto({ version, command: { type: 'string', enum: [command] },
        change: dto({ ...spec.fields, ...(spec.target ? { closureId } : {}) }) }))] },
      examples: { deactivation: { value: body }, ...Object.fromEntries(Object.entries(scheduleSpecs).map(([command, spec]) =>
        [command, { value: { version: 4, command, change: { ...spec.example, ...(spec.target ? { closureId: versionKey } : {}) } } }])) } }),
    response(200, dto({ roomId: id, version, affectedCount: { type: 'integer', minimum: 0 }, affectedRanges: { type: 'array', maxItems: 20, items: range }, impactToken, expiresAt: { type: 'string', format: 'date-time' } }), sampleImpact, 'Affected ranges and expiring confirmation without booking identities.'),
    ...errors(...adminErrors, 'INVALID_ORIGIN', 'ROOM_NOT_FOUND', 'STALE_ROOM', 'ACTION_UNAVAILABLE', 'CLOSURE_CONFLICT', 'CLOSURE_NOT_FOUND'))
}
export function ApiRoomCommand(action: RoomChange['action']) {
  const create = action === 'create', edit = action === 'edit'
  const path = create ? '/api/admin/rooms' : '/api/admin/rooms/room-andes' + (edit ? '' : '/status')
  const body = create ? { name: 'Illimani', location: 'Floor 3', capacity: 12, amenities: ['display'] }
    : edit ? { version: 4, name: 'Andes North', capacity: 10 }
    : { version: 4, active: false, reason: 'Room renovation', impactToken: sampleToken }
  const schema = create ? dto(metadata) : edit ? { ...dto({ version, ...metadata }), required: ['version'], minProperties: 2 }
    : { oneOf: [dto({version,active:{type:'boolean',enum:[true]},reason}),dto({version,active:{type:'boolean',enum:[false]},reason,impactToken})] }
  const result = create ? { ...body, id: 'room-98d1f87b-606a-4fa0-8beb-dcdbc3ac767e', active: true, version: 1 }
    : edit ? { ...sampleAdmin, name: 'Andes North', capacity: 10, version: 5 } : { ...sampleAdmin, active: false, version: 5 }
  return applyDecorators(operation(create ? 'Create an active meeting room' : edit ? 'Edit room metadata' : 'Activate or deactivate a room', mutationExample(path,create?'POST':edit?'PATCH':'PUT',body)),
    ...(!create ? [roomParameter()] : []), originHeader(), keyHeader(), ApiBody({ schema, examples: {
      default: { value: body }, ...(!create && !edit ? { reactivate: { value: { version: 5, active: true, reason: 'Renovation complete' } } } : {})
    } }), response(create ? 201 : 200, adminRoom, result, 'Committed room receipt. Replay an uncertain operation with the same key and payload.',
      create ? { Location: { schema: { type: 'string', format: 'uri-reference' }, example: '/api/admin/rooms/room-98d1f87b-606a-4fa0-8beb-dcdbc3ac767e' } } : undefined),
    ...errors(...adminErrors, 'INVALID_ORIGIN', 'IDEMPOTENCY_CONFLICT', ...(!create ? ['ROOM_NOT_FOUND','STALE_ROOM'] as const : []), ...(action === 'status' ? ['ACTION_UNAVAILABLE','IMPACT_CHANGED'] as const : [])))
}
const weekday = { roomId: sample.id, date: '2030-01-07', timeZone: OFFICE_TIME_ZONE, openingHours: OPENING_HOURS, openWindows: [OPENING_HOURS],
  slots: Array.from({length:20},(_,i)=>({startTime: `${String(8+Math.floor(i/2)).padStart(2,'0')}:${i%2?'30':'00'}`,endTime: `${String(8+Math.floor((i+1)/2)).padStart(2,'0')}:${(i+1)%2?'30':'00'}`,status:i===4||i===5?'occupied':'available'})) }
export function ApiRoomAvailability() {
  return applyDecorators(operation('Get daily availability of an active room', "const response = await fetch('/api/rooms/room-andes/availability?date=2030-01-07')"), roomParameter(),
    ApiQuery({ name:'date', required:true, schema:{type:'string', format:'date'}, example:weekday.date }),
    ApiResponse({status:200,description:'Room-specific 30-minute slots in Bolivia time. Open windows exclude closures. Occupied slots never include identities or titles.',content:{'application/json':{
      schema:dto({roomId:id,date:{type:'string',format:'date'},timeZone:{type:'string',enum:[OFFICE_TIME_ZONE]},openingHours:{...windowSchema,nullable:true},openWindows:{type:'array',items:windowSchema},slots:{type:'array',items:dto({...windowFields,status:{type:'string',enum:['available','occupied','past','closed']}})}}),
      examples:{weekday:{value:weekday},weekend:{value:{...weekday,date:'2030-01-12',openingHours:null,openWindows:[],slots:[]}}}
    }}}), ...errors(...employeeErrors,'ROOM_NOT_FOUND'))
}

const windowFields: Record<string, SchemaObject> = {
  startTime: { type: 'string', pattern: '^(?:[01][0-9]|2[0-3]):(?:00|30)$' },
  endTime: { type: 'string', pattern: '^(?:(?:[01][0-9]|2[0-3]):(?:00|30)|24:00)$' },
}
const windowSchema = dto(windowFields)
const closureId: SchemaObject = { type: 'string', format: 'uuid', example: versionKey }
const date: SchemaObject = { type: 'string', format: 'date' }
const closureFields: Record<string, SchemaObject> = {
  date, ...windowFields, kind: { type: 'string', enum: ['holiday', 'maintenance', 'other'] }, reason,
}
const closure = dto({ id: closureId, ...closureFields })
const weekly: SchemaObject = { type: 'array', minItems: 7, maxItems: 7, items: dto({
  weekday: { type: 'integer', minimum: 1, maximum: 7 }, windows: { type: 'array', maxItems: 48, items: windowSchema },
}) }
const sampleWeekly = Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, windows: i < 5 ? [OPENING_HOURS] : [] }))
const sampleClosure = { date: '2030-01-07', startTime: '10:00', endTime: '11:00', kind: 'maintenance', reason: 'Display installation' }
const sampleDetail = { roomId: sample.id, version: 4, closure: { id: versionKey, ...sampleClosure } }
const scheduleSpecs = {
  weekly: { fields: { weekly, reason }, example: { weekly: sampleWeekly, reason: 'New opening hours' }, target: false, method: 'PUT' },
  closure_create: { fields: closureFields, example: sampleClosure, target: false, method: 'POST' },
  closure_update: { fields: closureFields, example: sampleClosure, target: true, method: 'PUT' },
  closure_delete: { fields: { reason }, example: { reason: 'Maintenance finished' }, target: true, method: 'DELETE' },
}
const closureParameter = () => ApiParam({ name: 'closureId', required: true, schema: closureId })
const schedulePath = '/api/admin/rooms/room-andes'
export function ApiSchedule() {
  return applyDecorators(operation('Read weekly openings and closures for up to 366 inclusive days',
    "const response = await fetch('/api/admin/rooms/room-andes/schedule?from=2030-01-07&to=2030-01-13')"),
    roomParameter(), ApiQuery({ name: 'from', required: true, schema: date, example: '2030-01-07' }),
    ApiQuery({ name: 'to', required: true, schema: date, example: '2030-01-13' }),
    response(200, dto({ roomId: id, version, timeZone: { type: 'string', enum: [OFFICE_TIME_ZONE] }, weekly, closures: { type: 'array', items: closure } }),
      { roomId: sample.id, version: 4, timeZone: OFFICE_TIME_ZONE, weekly: sampleWeekly, closures: [sampleDetail.closure] }, 'ISO weekdays and ordered closures.'),
    ...errors(...adminErrors, 'ROOM_NOT_FOUND'))
}
export function ApiClosureDetail() {
  return applyDecorators(operation('Read a room closure', "const response = await fetch('" + schedulePath + "/closures/" + versionKey + "')"),
    roomParameter(), closureParameter(), response(200, dto({ roomId: id, version, closure }), sampleDetail, 'Closure and current room version.'),
    ...errors(...adminErrors, 'ROOM_NOT_FOUND', 'CLOSURE_NOT_FOUND'))
}
export function ApiScheduleCommand(action: ScheduleAction) {
  const spec = scheduleSpecs[action]
  const path = schedulePath + (action === 'weekly' ? '/weekly' : '/closures' + (spec.target ? '/' + versionKey : ''))
  const body = { version: 4, ...spec.example, impactToken: sampleToken }
  const result = action === 'weekly' ? { weekly: sampleWeekly } : action === 'closure_delete' ? { closureId: versionKey } : { closure: sampleDetail.closure }
  const fields: Record<string, SchemaObject> = action === 'weekly' ? { weekly } : action === 'closure_delete' ? { closureId } : { closure }
  const create = action === 'closure_create'
  return applyDecorators(operation(action.replace('_', ' ') + ' with confirmed impact', mutationExample(path, spec.method, body)),
    roomParameter(), ...(spec.target ? [closureParameter()] : []), originHeader(), keyHeader(),
    ApiBody({ schema: dto({ version, ...spec.fields, impactToken }), examples: { confirmed: { value: body } } }),
    response(create ? 201 : 200, dto({ roomId: id, version, ...fields }), { roomId: sample.id, version: 5, ...result },
      'Committed schedule receipt. Confirmed reservations remain in place.',
      create ? { Location: { schema: { type: 'string' }, example: path + '/' + versionKey } } : undefined),
    ...errors(...adminErrors, 'INVALID_ORIGIN', 'ROOM_NOT_FOUND', 'STALE_ROOM', 'IMPACT_CHANGED', 'IDEMPOTENCY_CONFLICT',
      ...(spec.target ? ['CLOSURE_NOT_FOUND'] as const : []),
      ...(action === 'closure_create' || action === 'closure_update' ? ['CLOSURE_CONFLICT'] as const : [])))
}
