import type { SchemaObject } from '@nestjs/swagger'
import { applyDecorators } from '@nestjs/common'
import {
  ApiBadRequestResponse, ApiBody, ApiConflictResponse, ApiForbiddenResponse, ApiHeader, ApiNoContentResponse,
  ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiParam, ApiUnauthorizedResponse, ApiServiceUnavailableResponse,
} from '@nestjs/swagger'
import { reminderOptions } from './preferences'
import { notificationErrorExample, type NotificationErrorCode } from './notification-errors'

const example = {
  id: '3f451d4f-f79e-42e7-849e-04344128cce9',
  bookingId: '1f67f1fc-77ea-414f-abad-31c0820cfddb',
  type: 'BOOKING_CONFIRMED',
  createdAt: '2026-12-20T20:00:00.000Z',
  readAt: null,
  roomId: 'room-andes', roomLocation: null,
  roomName: 'Andes',
  date: '2027-01-04',
  startTime: '10:00',
  endTime: '11:00',
}
const itemProperties = {
  id: { type: 'string', format: 'uuid' },
  bookingId: { type: 'string', format: 'uuid' },
  type: { type: 'string', enum: ['BOOKING_CONFIRMED', 'BOOKING_CANCELED', 'BOOKING_RESCHEDULED'] },
  createdAt: { type: 'string', format: 'date-time' },
  readAt: { type: 'string', format: 'date-time', nullable: true },
  roomId: { type: 'string' }, roomLocation: { type: 'string', nullable: true },
  roomName: { type: 'string' },
  date: { type: 'string', format: 'date' },
  startTime: { type: 'string', pattern: '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' },
  endTime: { type: 'string', pattern: '^(?:(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00)$' },
}

const previous = { roomId: 'room-sajama', roomName: 'Sajama', roomLocation: 'Floor 1', date: '2027-01-04', startTime: '08:00', endTime: '09:00' }
const previousProperties = { roomId: itemProperties.roomId, roomName: itemProperties.roomName, roomLocation: itemProperties.roomLocation,
  date: itemProperties.date, startTime: itemProperties.startTime, endTime: itemProperties.endTime }

function notificationItem(type: string, extra: Record<string, SchemaObject> = {}): SchemaObject {
  const properties = { ...itemProperties, type: { type: 'string', enum: [type] }, ...extra }
  return { type: 'object', required: Object.keys(properties), properties, additionalProperties: false }
}

function errorResponse(code: NotificationErrorCode, description: string) {
  return {
    description,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['code', 'message'],
          properties: { code: { type: 'string', enum: [code] }, message: { type: 'string' } },
        },
        example: notificationErrorExample(code),
      },
    },
  }
}

const badRequest = ApiBadRequestResponse(errorResponse('INVALID_NOTIFICATION', 'Invalid notification ID, unexpected body or query parameters.'))
const unauthorized = ApiUnauthorizedResponse(errorResponse('AUTHENTICATION_REQUIRED', 'The employee session is missing or expired.'))
const unavailable = ApiServiceUnavailableResponse(errorResponse('IDENTITY_UNAVAILABLE', 'The identity provider could not verify the current session.'))
const forbidden = ApiForbiddenResponse(errorResponse('INVALID_ORIGIN', 'The Origin is missing or differs from the application origin.'))
const origin = ApiHeader({ name: 'Origin', required: true, description: 'Exact application origin, provided by the browser.', example: 'http://localhost:3000' })

export function ApiListNotifications() {
  return applyDecorators(
    ApiOperation({
      summary: 'Get the personal notification inbox',
      description: [
        'Returns only the signed-in employee’s durable booking events, newest first. The unread count and list use one snapshot. Booking date/time use Bolivia time.',
        '',
        '```js',
        "const response = await fetch('/api/notifications')",
        'console.log(response.status, await response.json())',
        '```',
      ].join('\n'),
    }),
    ApiOkResponse({
      description: 'The employee’s booking notification history and unread count.',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['items', 'unreadCount'],
            properties: {
              items: {
                type: 'array',
                items: { oneOf: [
                  notificationItem('BOOKING_CONFIRMED'),
                  {
                    type: 'object', additionalProperties: false,
                    required: ['id', 'seriesId', 'type', 'createdAt', 'readAt', 'roomName', 'startTime', 'endTime', 'count', 'dates'],
                    properties: {
                      id: itemProperties.id, seriesId: itemProperties.id,
                      type: { type: 'string', enum: ['SERIES_CONFIRMED'] },
                      createdAt: itemProperties.createdAt, readAt: itemProperties.readAt,
                      roomName: itemProperties.roomName, startTime: itemProperties.startTime, endTime: itemProperties.endTime,
                      count: { type: 'integer', minimum: 1, maximum: 12 },
                      dates: { type: 'array', minItems: 1, maxItems: 12, items: itemProperties.date },
                    },
                  },
                  {
                    type: 'object', additionalProperties: false,
                    required: ['id', 'seriesId', 'type', 'createdAt', 'readAt', 'count', 'occurrences'],
                    properties: {
                      id: itemProperties.id, seriesId: itemProperties.id,
                      type: { type: 'string', enum: ['SERIES_CANCELED'] },
                      createdAt: itemProperties.createdAt, readAt: itemProperties.readAt,
                      count: { type: 'integer', minimum: 1, maximum: 12 },
                      occurrences: { type: 'array', minItems: 1, maxItems: 12, items: {
                        type: 'object', required: ['roomName', 'date', 'startTime', 'endTime'], properties: {
                          roomName: itemProperties.roomName, date: itemProperties.date,
                          startTime: itemProperties.startTime, endTime: itemProperties.endTime,
                        },
                      } },
                    },
                  },
                  notificationItem('BOOKING_CANCELED', { canceledByAdministration: { type: 'boolean' } }),
                  notificationItem('BOOKING_RESCHEDULED', {
                    previous: { type: 'object', required: Object.keys(previousProperties), properties: previousProperties, additionalProperties: false },
                  }),
                ] },
              },
              unreadCount: { type: 'integer', minimum: 0 },
            },
          },
          examples: {
            unread: { summary: 'One unread confirmation', value: { items: [example], unreadCount: 1 } },
            read: { summary: 'Previously read confirmation', value: { items: [{ ...example, readAt: '2026-12-20T20:05:00.000Z' }], unreadCount: 0 } },
            moved: { summary: 'Rescheduled booking', value: { items: [{ ...example, type: 'BOOKING_RESCHEDULED', previous }], unreadCount: 1 } },
            canceled: { summary: 'Canceled booking', value: { items: [{ ...example, type: 'BOOKING_CANCELED', canceledByAdministration: false }], unreadCount: 1 } },
            empty: { summary: 'Empty inbox', value: { items: [], unreadCount: 0 } },
          },
        },
      },
    }),
    badRequest,
    unauthorized,
    unavailable,
  )
}

export function ApiMarkNotification() {
  return applyDecorators(
    ApiOperation({
      summary: 'Mark an owned notification as read',
      description: [
        'Marks an owned notification as read. Repeating the request preserves the original read timestamp. No body or query parameters are accepted.',
        '',
        '```js',
        `const response = await fetch('/api/notifications/${example.id}/read', { method: 'PATCH' })`,
        'console.log(response.status)',
        '```',
      ].join('\n'),
    }),
    ApiParam({ name: 'notificationId', schema: { type: 'string', format: 'uuid' }, example: example.id }),
    origin,
    ApiNoContentResponse({ description: 'Notification is read. The response body is empty.' }),
    badRequest,
    unauthorized,
    unavailable,
    forbidden,
    ApiNotFoundResponse(errorResponse('NOTIFICATION_NOT_FOUND', 'No notification with this ID belongs to the signed-in employee.')),
  )
}

export function ApiMarkAllNotifications() {
  return applyDecorators(
    ApiOperation({
      summary: 'Mark all owned notifications as read',
      description: [
        'Marks the employee’s unread notifications visible to the update statement as read. Empty and repeated requests succeed. No body or query parameters are accepted.',
        '',
        '```js',
        "const response = await fetch('/api/notifications/read-all', { method: 'PATCH' })",
        'console.log(response.status)',
        '```',
      ].join('\n'),
    }),
    origin,
    ApiNoContentResponse({ description: 'The existing unread notifications were marked as read. The response body is empty.' }),
    badRequest,
    unauthorized,
    unavailable,
    forbidden,
  )
}

const preferencesExample = {
  version: 1, confirmation: true, cancellation: true, reschedule: true, reminder: false, reminderMinutes: 30,
}
const preferenceProperties = {
  version: { type: 'integer', minimum: 1, maximum: 2147483647 },
  confirmation: { type: 'boolean' }, cancellation: { type: 'boolean' },
  reschedule: { type: 'boolean' }, reminder: { type: 'boolean' },
  reminderMinutes: { type: 'integer', enum: reminderOptions },
}
const preferenceSchema: SchemaObject = {
  type: 'object', additionalProperties: false, required: Object.keys(preferenceProperties), properties: preferenceProperties,
}

export function ApiPreferences(write: boolean) {
  const body = { ...preferencesExample, confirmation: false, reminder: true }
  return applyDecorators(
    ApiOperation({
      summary: write ? 'Replace personal email preferences' : 'Get personal email preferences',
      description: [
        write ? 'Send all fields and the last version. A stale change requires a fresh read.' : 'Read the signed-in employee’s settings.',
        '', '```js',
        write ? `const response = await fetch('/api/notifications/preferences', {
  method: 'PUT', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(${JSON.stringify(body)})
})` : "const response = await fetch('/api/notifications/preferences')",
        'console.log(response.status, await response.json())', '```',
      ].join('\n'),
    }),
    ApiOkResponse({
      description: 'Current personal email preferences.',
      content: { 'application/json': { schema: preferenceSchema, example: write ? { ...body, version: 2 } : preferencesExample } },
    }),
    ApiBadRequestResponse(errorResponse('INVALID_PREFERENCES', 'Invalid settings, body or query parameters.')),
    unauthorized,
    unavailable,
    ...(write ? [
      origin, forbidden, ApiBody({ required: true, schema: { ...preferenceSchema, example: body } }),
      ApiConflictResponse(errorResponse('STALE_PREFERENCES', 'Reload preferences and review the latest version.')),
    ] : []),
  )
}
