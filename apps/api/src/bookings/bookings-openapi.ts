import { applyDecorators } from '@nestjs/common'
import {
  ApiBadRequestResponse, ApiBody, ApiConflictResponse, ApiCreatedResponse, ApiForbiddenResponse,
  ApiHeader, ApiNotFoundResponse, ApiOperation, ApiUnauthorizedResponse,
} from '@nestjs/swagger'
import { bookingErrorExample, type BookingErrorCode } from './booking-errors'

const requestExample = {
  roomId: 'room-andes',
  date: '2027-01-04',
  startTime: '10:00',
  durationMinutes: 60,
  title: 'Team planning',
}

const requestProperties = {
  roomId: { type: 'string' },
  date: { type: 'string', format: 'date' },
  startTime: { type: 'string', pattern: '^(?:[01][0-9]|2[0-3]):(?:00|30)$' },
  durationMinutes: { type: 'integer', enum: [30, 60, 90] },
  title: { type: 'string' },
}

function responseError(code: BookingErrorCode, description: string) {
  return {
    description,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['code', 'message'],
          properties: { code: { type: 'string', enum: [code] }, message: { type: 'string' } },
        },
        example: bookingErrorExample(code),
      },
    },
  }
}

export function ApiCreateBooking() {
  return applyDecorators(
    ApiOperation({
      summary: 'Create a room booking',
      description: [
        'Sign in on the Room Booking page and select a future weekday in Bolivia time. The server associates the booking with the signed-in employee.',
        '',
        '```js',
        "const response = await fetch('/api/bookings', {",
        "  method: 'POST',",
        "  headers: { 'Content-Type': 'application/json' },",
        '  body: JSON.stringify({',
        "    roomId: 'room-andes', date: '2027-01-04',",
        "    startTime: '10:00', durationMinutes: 60, title: 'Team planning'",
        '  })',
        '})',
        'console.log(response.status, await response.json())',
        '```',
      ].join('\n'),
    }),
    ApiHeader({ name: 'Origin', required: true, description: 'The exact application origin, provided by the browser.', example: 'http://localhost:3000' }),
    ApiBody({
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['roomId', 'date', 'startTime', 'durationMinutes'],
        properties: requestProperties,
      },
      examples: {
        withTitle: { summary: 'Booking with a title', value: requestExample },
        withoutTitle: { summary: 'Booking without a title', value: { roomId: 'room-andes', date: '2027-01-04', startTime: '17:30', durationMinutes: 30 } },
      },
    }),
    ApiCreatedResponse({
      description: 'The confirmed booking and calculated end time.',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['id', 'roomId', 'date', 'startTime', 'endTime', 'durationMinutes', 'title'],
            properties: {
              ...requestProperties,
              id: { type: 'string', format: 'uuid' },
              endTime: requestProperties.startTime,
              title: { type: 'string', nullable: true },
            },
          },
          example: { id: '1f67f1fc-77ea-414f-abad-31c0820cfddb', ...requestExample, endTime: '11:00' },
        },
      },
    }),
    ApiBadRequestResponse(responseError('INVALID_BOOKING', 'Invalid JSON, fields, date, start time, duration, or opening hours.')),
    ApiUnauthorizedResponse(responseError('AUTHENTICATION_REQUIRED', 'The employee session is missing or expired.')),
    ApiForbiddenResponse(responseError('INVALID_ORIGIN', 'The request origin is missing or different from the application origin.')),
    ApiNotFoundResponse(responseError('ROOM_NOT_FOUND', 'The selected room does not exist.')),
    ApiConflictResponse(responseError('BOOKING_CONFLICT', 'The requested booking overlaps an active booking in the same room.')),
  )
}
