import { applyDecorators } from '@nestjs/common'
import { ApiBadRequestResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiParam, ApiQuery, ApiUnauthorizedResponse, ApiServiceUnavailableResponse } from '@nestjs/swagger'
import { jsonError, unauthorizedSession, identityUnavailableResponse } from '../auth/auth-openapi'
import { INVALID_DATE, OFFICE_TIME_ZONE, OPENING_HOURS, ROOM_NOT_FOUND } from './availability'

const time = { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }
const roomList = [
  { id: 'room-andes', name: 'Andes' },
  { id: 'room-sajama', name: 'Sajama' },
  { id: 'room-tunari', name: 'Tunari' },
]

export function ApiRoomsList() {
  return applyDecorators(
    ApiOperation({
      summary: 'List meeting rooms',
      description: 'The signed-in browser sends its session cookie automatically.\n\n```js\nconst response = await fetch(\'/api/rooms\')\nconsole.log(response.status, await response.json())\n```',
    }),
    ApiOkResponse({
      description: 'Rooms in alphabetical order.',
      content: {
        'application/json': {
          schema: {
            type: 'array',
            items: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } },
          },
          example: roomList,
        },
      },
    }),
    ApiUnauthorizedResponse(unauthorizedSession),
    ApiServiceUnavailableResponse(identityUnavailableResponse),
  )
}

const weekday = {
  roomId: 'room-andes',
  date: '2030-01-07',
  timeZone: OFFICE_TIME_ZONE,
  openingHours: OPENING_HOURS,
  slots: Array.from({ length: 20 }, (_, index) => {
    const clock = (offset: number) => {
      const minutes = 480 + (index + offset) * 30
      return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
    }
    return { startTime: clock(0), endTime: clock(1), status: index === 4 || index === 5 ? 'occupied' : 'available' }
  }),
}

export function ApiRoomAvailability() {
  return applyDecorators(
    ApiOperation({
      summary: 'Get daily room availability',
      description: [
        'Returns 30-minute slots in Bolivia time. A slot that has started is past; future slots overlapping an active reservation are occupied. Weekends are closed.',
        '',
        '```js',
        "const response = await fetch('/api/rooms/room-andes/availability?date=2030-01-07')",
        'console.log(response.status, await response.json())',
        '```',
      ].join('\n'),
    }),
    ApiParam({ name: 'roomId', type: String, example: 'room-andes' }),
    ApiQuery({ name: 'date', required: true, schema: { type: 'string', format: 'date' }, example: weekday.date }),
    ApiOkResponse({
      description: 'Daily opening hours and chronological slots. Booking details are private.',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['roomId', 'date', 'timeZone', 'openingHours', 'slots'],
            properties: {
              roomId: { type: 'string' },
              date: { type: 'string', format: 'date' },
              timeZone: { type: 'string', enum: [OFFICE_TIME_ZONE] },
              openingHours: {
                type: 'object', nullable: true, required: ['startTime', 'endTime'],
                properties: { startTime: time, endTime: time },
              },
              slots: {
                type: 'array',
                items: {
                  type: 'object', required: ['startTime', 'endTime', 'status'],
                  properties: { startTime: time, endTime: time, status: { type: 'string', enum: ['available', 'occupied', 'past'] } },
                },
              },
            },
          },
          examples: {
            weekday: { summary: 'Weekday with an occupied hour', value: weekday },
            weekend: { summary: 'Closed weekend', value: { ...weekday, date: '2030-01-12', openingHours: null, slots: [] } },
          },
        },
      },
    }),
    ApiBadRequestResponse({ description: 'Missing or invalid date.', ...jsonError(400, INVALID_DATE, 'Bad Request') }),
    ApiUnauthorizedResponse(unauthorizedSession),
    ApiServiceUnavailableResponse(identityUnavailableResponse),
    ApiNotFoundResponse({ description: 'The room does not exist.', ...jsonError(404, ROOM_NOT_FOUND, 'Not Found') }),
  )
}
