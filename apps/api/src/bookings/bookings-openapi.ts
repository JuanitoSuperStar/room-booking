import { applyDecorators } from '@nestjs/common'
import {
  ApiBadRequestResponse, ApiBody, ApiConflictResponse, ApiCreatedResponse, ApiForbiddenResponse,
  ApiHeader, ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiParam, ApiUnauthorizedResponse, ApiServiceUnavailableResponse,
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

export function responseError(code: BookingErrorCode, description: string) {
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

export function responseErrors(codes: BookingErrorCode[], description: string) {
  return { description, content: { 'application/json': {
    schema: { type: 'object', required: ['code', 'message'], properties: {
      code: { type: 'string', enum: codes }, message: { type: 'string' },
    } },
    examples: Object.fromEntries(codes.map(code => [code, { value: bookingErrorExample(code) }])),
  } } }
}

export function ApiSeriesConfirmation() {
  const id = { type: 'string', format: 'uuid' }
  const date = requestProperties.date
  const excludedDates = { type: 'array', uniqueItems: true, maxItems: 12, items: date }
  return applyDecorators(
    ApiOperation({ summary: 'Confirm a weekly series atomically', description: 'Requires series writes to be enabled. Retry the identical request with the same key.' }),
    ApiHeader({ name: 'Origin', required: true }),
    ApiHeader({ name: 'Idempotency-Key', required: true, schema: id }),
    ApiBody({ schema: {
      type: 'object', additionalProperties: false, required: ['previewId', 'excludedDates'],
      properties: { previewId: id, excludedDates },
    } }),
    ApiCreatedResponse({ description: 'Original receipt, including on replay.', schema: {
      type: 'object', required: ['seriesId', 'revision', 'excludedDates', 'bookings'], properties: {
        seriesId: id, revision: { type: 'integer' }, excludedDates,
        bookings: { type: 'array', items: { type: 'object', required: ['bookingId', 'originalDate'],
          properties: { bookingId: id, originalDate: date } } },
      },
    } }),
    ApiBadRequestResponse(responseError('INVALID_BOOKING', 'Invalid selection or key.')),
    ApiUnauthorizedResponse(responseError('AUTHENTICATION_REQUIRED', 'Verified session required.')),
    ApiForbiddenResponse(responseError('INVALID_ORIGIN', 'Invalid origin.')),
    ApiNotFoundResponse(responseError('PREVIEW_NOT_FOUND', 'Unknown or foreign preview.')),
    ApiConflictResponse(responseErrors(['PREVIEW_EXPIRED','PREVIEW_CHANGED','IDEMPOTENCY_CONFLICT'],
      'Expired preview, changed dates (changes lists date and reason), or conflicting operation key.')),
    ApiServiceUnavailableResponse(responseErrors(['IDENTITY_UNAVAILABLE','TEMPORARILY_UNAVAILABLE'], 'Series writes are unavailable.')),
  )
}

export function ApiSeriesPreview() {
  const { date, ...fields } = requestProperties
  return applyDecorators(
    ApiOperation({ summary: 'Preview a weekly booking series', description: 'Up to 12 weekly dates in America/La_Paz, inclusive. No inventory is held.' }),
    ApiHeader({ name: 'Origin', required: true }),
    ApiBody({ schema: {
      type: 'object', additionalProperties: false,
      required: ['roomId', 'firstDate', 'endDate', 'startTime', 'durationMinutes'],
      properties: { ...fields, firstDate: date, endDate: date },
    } }),
    ApiOkResponse({ description: 'Private preview valid for five minutes.', schema: {
      type: 'object', required: ['previewId', 'expiresAt', 'dates'], properties: {
        previewId: { type: 'string', format: 'uuid' },
        expiresAt: { type: 'string', format: 'date-time' },
        dates: { type: 'array', minItems: 1, maxItems: 12, items: {
          type: 'object', required: ['date', 'status'], properties: {
            date, status: { type: 'string', enum: ['available', 'closed', 'occupied'] },
          },
        } },
      },
    } }),
    ApiBadRequestResponse(responseError('INVALID_BOOKING', 'Invalid weekly pattern.')),
    ApiUnauthorizedResponse(responseError('AUTHENTICATION_REQUIRED', 'Verified session required.')),
    ApiForbiddenResponse(responseError('INVALID_ORIGIN', 'Invalid origin.')),
    ApiNotFoundResponse(responseError('ROOM_NOT_FOUND', 'Room missing or inactive.')),
    ApiServiceUnavailableResponse(responseErrors(['IDENTITY_UNAVAILABLE', 'TEMPORARILY_UNAVAILABLE'], 'Unable to preview.')),
  )
}

export function ApiCreateBooking() {
  return applyDecorators(
    ApiOperation({
      summary: 'Create a room booking',
      description: [
        'Sign in on the Room Booking page and select a future opening window in Bolivia time. The server associates the booking with the signed-in employee.',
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
              endTime: { type: 'string', pattern: '^(?:(?:[01][0-9]|2[0-3]):(?:00|30)|24:00)$' },
              title: { type: 'string', nullable: true },
            },
          },
          example: { id: '1f67f1fc-77ea-414f-abad-31c0820cfddb', ...requestExample, endTime: '11:00' },
        },
      },
    }),
    ApiBadRequestResponse(responseError('INVALID_BOOKING', 'Invalid JSON, fields, date, start time, duration, or end after midnight.')),
    ApiUnauthorizedResponse(responseError('AUTHENTICATION_REQUIRED', 'The employee session is missing, expired or revoked.')),
    ApiServiceUnavailableResponse(responseErrors(['IDENTITY_UNAVAILABLE', 'TEMPORARILY_UNAVAILABLE'], 'Identity verification or booking transaction temporarily unavailable.')),
    ApiForbiddenResponse(responseError('INVALID_ORIGIN', 'The request origin is missing or different from the application origin.')),
    ApiNotFoundResponse(responseError('ROOM_NOT_FOUND', 'The selected room does not exist.')),
    ApiConflictResponse(responseErrors(['BOOKING_CONFLICT','ROOM_INACTIVE','ROOM_CLOSED'], 'The requested booking overlaps an active booking or the room is inactive or closed.')),
  )
}

const upcomingExample = {
  id: '1f67f1fc-77ea-414f-abad-31c0820cfddb',
  ...requestExample,
  roomName: 'Andes',
  endTime: '11:00',
}

export function ApiListBookings() {
  return applyDecorators(
    ApiOperation({
      summary: 'List the signed-in employee’s upcoming bookings',
      description: [
        'Returns active bookings that have not started, ordered by start time and ID. Date and time are in Bolivia.',
        '',
        '```js',
        "const response = await fetch('/api/bookings')",
        'console.log(response.status, await response.json())',
        '```',
      ].join('\n'),
    }),
    ApiOkResponse({
      description: 'The employee’s own upcoming bookings.',
      content: {
        'application/json': {
          schema: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'roomId', 'roomName', 'date', 'startTime', 'endTime', 'durationMinutes', 'title'],
              properties: {
                ...requestProperties,
                id: { type: 'string', format: 'uuid' },
                seriesId: { type: 'string', format: 'uuid', description: 'Present for a weekly series member.' },
                roomName: { type: 'string' },
                endTime: { type: 'string', pattern: '^(?:(?:[01][0-9]|2[0-3]):(?:00|30)|24:00)$' },
                title: { type: 'string', nullable: true },
              },
            },
          },
          examples: {
            upcoming: { summary: 'Upcoming reservations', value: [upcomingExample] },
            empty: { summary: 'No upcoming reservations', value: [] },
          },
        },
      },
    }),
    ApiBadRequestResponse(responseError('INVALID_BOOKING', 'Unexpected query parameters or request body.')),
    ApiUnauthorizedResponse(responseError('AUTHENTICATION_REQUIRED', 'The employee session is missing, expired or revoked.')),
    ApiServiceUnavailableResponse(responseErrors(['IDENTITY_UNAVAILABLE', 'TEMPORARILY_UNAVAILABLE'], 'Identity verification or booking transaction temporarily unavailable.')),
  )
}

export function ApiCancelBooking() {
  return applyDecorators(
    ApiOperation({
      summary: 'Cancel one of the signed-in employee’s bookings',
      description: [
        'Soft-cancels an owned booking before its start time and releases the reserved interval. Repeating cancellation for an owned canceled booking returns 204.',
        '',
        '```js',
        "const response = await fetch('/api/bookings/1f67f1fc-77ea-414f-abad-31c0820cfddb', { method: 'DELETE' })",
        'console.log(response.status)',
        '```',
      ].join('\n'),
    }),
    ApiParam({ name: 'bookingId', schema: { type: 'string', format: 'uuid' }, example: upcomingExample.id }),
    ApiHeader({ name: 'Origin', required: true, description: 'The exact application origin, provided by the browser.', example: 'http://localhost:3000' }),
    ApiNoContentResponse({ description: 'The booking was canceled or was already canceled by its owner.' }),
    ApiBadRequestResponse(responseError('INVALID_BOOKING', 'Invalid booking identifier, unexpected body or query parameters.')),
    ApiUnauthorizedResponse(responseError('AUTHENTICATION_REQUIRED', 'The employee session is missing, expired or revoked.')),
    ApiServiceUnavailableResponse(responseErrors(['IDENTITY_UNAVAILABLE', 'TEMPORARILY_UNAVAILABLE'], 'Identity verification or booking transaction temporarily unavailable.')),
    ApiForbiddenResponse(responseError('INVALID_ORIGIN', 'The request origin is missing or different from the application origin.')),
    ApiNotFoundResponse(responseError('BOOKING_NOT_FOUND', 'No booking with this identifier belongs to the signed-in employee.')),
    ApiConflictResponse(responseError('BOOKING_STARTED', 'The active booking has reached its start time.')),
  )
}
