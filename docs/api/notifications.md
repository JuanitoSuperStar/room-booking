# Personal notifications

The in-app inbox contains successful booking confirmation, reschedule and cancellation events for the signed-in employee. It is available at `/notifications` and through the workspace bell. All operations require the established employee session cookie. The server uses the authenticated employee ID, and responses use `Cache-Control: no-store`.

## Persistence and retention

Each notification is persisted in PostgreSQL in the same transaction that inserts, reschedules or cancels a booking. Each immutable event can generate one notification. A booking can have several reschedule events. Failed booking transactions and repeated cancellations do not generate additional events. A canceled or past booking's notifications remain in the inbox.

History begins when the notification migration is applied. Existing bookings are preserved without retroactive confirmation events. A subsequent cancellation of an older booking generates a cancellation notification. Inbox entries have no automatic expiry. Hard deletion of a booking cascades to its notifications. An employee's existing booking references continue to restrict employee deletion.

The notification record stores the booking reference, event type, creation timestamp and optional first-read timestamp. The API derives ownership from the booking and reads the room name and interval from the immutable event linked to the notification. Room edits preserve earlier inbox entries and first-read times. Booking titles and employee IDs stay private. The application runtime can execute owner-scoped listing and read functions, while direct notification table access is denied.

## List the inbox

`GET /api/notifications`

No query parameters or request body are accepted. The response contains all retained events in newest-first order and the number of unread items from the same snapshot. Booking dates and times use Bolivia time (`America/La_Paz`). The event and read timestamps are UTC ISO 8601 instants.

```js
const response = await fetch('/api/notifications')
console.log(response.status, await response.json())
```

HTTP 200 example:

```json
{
  "items": [
    {
      "id": "3f451d4f-f79e-42e7-849e-04344128cce9",
      "bookingId": "1f67f1fc-77ea-414f-abad-31c0820cfddb",
      "type": "BOOKING_CONFIRMED",
      "createdAt": "2026-12-20T20:00:00.000Z",
      "readAt": null,
      "roomId": "room-andes",
      "roomLocation": null,
      "roomName": "Andes",
      "date": "2027-01-04",
      "startTime": "10:00",
      "endTime": "11:00"
    }
  ],
  "unreadCount": 1
}
```

Types are `BOOKING_CONFIRMED`, `BOOKING_RESCHEDULED` and `BOOKING_CANCELED`. A null `readAt` indicates unread. An empty inbox returns `{"items":[],"unreadCount":0}`. The frontend refreshes the list on entering the inbox, successful booking operations and read actions, and when returning to a tab or window after session validation.

A `BOOKING_RESCHEDULED` notification contains the new room and interval plus a required `previous` object with the old room ID, name, location, date, start and end. Only cancellations carry `canceledByAdministration`. Earlier notifications retain their original snapshots and read state.

## Mark one notification as read

`PATCH /api/notifications/{notificationId}/read`

Use the UUID returned in the inbox. The browser sends the exact app Origin. Do not send a request body or query parameters.

```js
const response = await fetch('/api/notifications/3f451d4f-f79e-42e7-849e-04344128cce9/read', {
  method: 'PATCH'
})
console.log(response.status)
```

HTTP 204 has an empty body. Repeating the action preserves the original first-read timestamp. Unknown and foreign notification IDs return the same 404 response.

## Mark all as read

`PATCH /api/notifications/read-all`

```js
const response = await fetch('/api/notifications/read-all', { method: 'PATCH' })
console.log(response.status)
```

HTTP 204 has an empty body. It marks the employee's unread records visible to the update statement. Already-read records keep their first-read timestamp. Events committed after that statement's snapshot remain unread. Empty or repeated requests succeed. The browser refreshes the inbox after a successful mutation.

## Email preferences

The signed-in employee owns these settings. `GET /api/notifications/preferences` returns the complete representation. New and existing employees start with booking event email enabled, reminders disabled and a 30-minute lead. Both routes return `Cache-Control: private, no-store`.

```json
{
  "version": 1,
  "confirmation": true,
  "cancellation": true,
  "reschedule": true,
  "reminder": false,
  "reminderMinutes": 30
}
```

Use `PUT /api/notifications/preferences` with the exact application Origin and a complete JSON body. Omit query parameters, recipient details and employee IDs. Each switch is a boolean. The lead must be 15, 30 or 60 minutes even when reminders are off.

```js
const path = '/api/notifications/preferences'
const settings = await (await fetch(path)).json()
const response = await fetch(path, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ ...settings, confirmation: false }),
})
console.log(response.status, await response.json())
```

HTTP 200 returns the saved values. A change increments the version. An unchanged save or a retry of the immediately preceding version with matching values returns the current version. On HTTP 409 reload the latest settings and review the changes before saving.

Turning off an event category suppresses pending and claimed email jobs in the same transaction. Re-enabling it applies to new events. An authorized SMTP attempt may finish. An opt-out prevents retries of that event even if the employee opts in again. Uncertain delivery still requires operator review. The inbox and read timestamps remain independent of email settings.

A reminder is due the selected number of minutes before the booking starts in Bolivia time. A new reservation with a due time already past receives no reminder. Enabling reminders or changing the lead recalculates future unsent reminders. A move replaces the previous reminder, and cancellation suppresses it. The worker stops retrying when the booking starts. An address change requires a new reservation or reschedule for the new address to receive a reminder. See [booking email operations](../booking-email.md#reminder-scheduling).

## Error responses

All listed errors have the JSON shape `{code, message}`.

| Status | Code | When |
| --- | --- | --- |
| 400 Bad Request | `INVALID_PREFERENCES` | Invalid preference body, content type or query. |
| 409 Conflict | `STALE_PREFERENCES` | A preference update conflicts with the current version. |
| 400 Bad Request | `INVALID_NOTIFICATION` | Invalid notification UUID, unexpected request body or query parameters. |
| 401 Unauthorized | `AUTHENTICATION_REQUIRED` | Missing, expired or revoked employee session. |
| 403 Forbidden | `INVALID_ORIGIN` | Missing or different Origin for a PATCH or PUT request. |
| 404 Not Found | `NOTIFICATION_NOT_FOUND` | Notification is unknown or belongs to another employee. |
| 503 Service Unavailable | `IDENTITY_UNAVAILABLE` | The identity provider cannot verify the current session. Retry when available. |

The list has 400, 401 and 503 errors. Both read operations have 400, 401, 403 and 503 errors. The single-notification read operation also has 404.

```json
{
  "code": "NOTIFICATION_NOT_FOUND",
  "message": "Notification not found."
}
```

Successful booking actions continue to show immediate feedback. The durable inbox stores booking events. Read-action feedback follows the API response; an uncertain read result triggers a refresh and retry option.
