# Manage My Bookings

Both operations require the existing employee session cookie. They use the employee ID from the server-side session. Responses use `Cache-Control: no-store`.

## List upcoming bookings

`GET /api/bookings`

This request accepts no body or query parameters. A signed-in browser includes the session cookie automatically.

```js
const response = await fetch('/api/bookings')
console.log(response.status, await response.json())
```

HTTP 200 returns the employee's active bookings whose start is strictly in the future, ordered by start time and booking ID. The dates and times are expressed in Bolivia time (`America/La_Paz`).

```json
[
  {
    "id": "1f67f1fc-77ea-414f-abad-31c0820cfddb",
    "roomId": "room-andes",
    "roomName": "Andes",
    "date": "2027-01-04",
    "startTime": "10:00",
    "endTime": "11:00",
    "durationMinutes": 60,
    "title": "Team planning"
  }
]
```

An omitted booking title is represented by `null`. The response is `[]` when the employee has no upcoming reservations. The frontend filters this list by room and date and uses the first booking for the dashboard summary.

## Cancel a booking

`DELETE /api/bookings/{bookingId}`

Use a booking UUID from the employee's list. The request accepts no body or query parameters. The browser sends the exact application Origin.

```js
const response = await fetch('/api/bookings/1f67f1fc-77ea-414f-abad-31c0820cfddb', {
  method: 'DELETE'
})
console.log(response.status)
```

HTTP 204 has an empty response body. The server records the cancellation time and releases the room's interval. The booking disappears from the upcoming list. The transaction adds one inbox event, suppresses any pending reminder and queues eligible cancellation email according to [email preferences](notifications.md#email-preferences). Repeating a cancellation for an owned, already canceled booking returns 204, making retries safe.

An active booking can be canceled until its start time. PostgreSQL checks the database clock after locking the owned booking row and records the cancellation in the same transaction. At the start time or afterward, the booking is unchanged and the API returns 409.

## Error responses

All listed errors use the existing booking error shape `{code, message}`.

| Status | Code | When |
| --- | --- | --- |
| 400 Bad Request | `INVALID_BOOKING` | Invalid UUID or unexpected request data. |
| 401 Unauthorized | `AUTHENTICATION_REQUIRED` | The employee session is missing, expired or revoked. |
| 403 Forbidden | `INVALID_ORIGIN` | The cancellation request has a missing or foreign Origin. |
| 404 Not Found | `BOOKING_NOT_FOUND` | The booking does not exist or belongs to another employee. |
| 409 Conflict | `BOOKING_STARTED` | The employee's active booking has reached its start time. |
| 503 Service Unavailable | `IDENTITY_UNAVAILABLE` | The identity provider cannot verify the current session. Retry when available. |

```json
{
  "code": "BOOKING_STARTED",
  "message": "This booking has already started and cannot be canceled."
}
```

A temporary database failure returns 503 with `TEMPORARILY_UNAVAILABLE`. The room name is captured when the reservation is created. Owners can still cancel future reservations in inactive rooms. The list uses 400, 401 and 503. Cancellation uses all listed error statuses. Requests for another employee's booking and unknown booking IDs produce identical 404 responses, regardless of the reservation's status.

The database exposes an owner-scoped list function and cancellation function to the trusted application runtime. Direct reads of booking titles/employee IDs and direct updates/deletes remain forbidden for that role. The application derives the employee ID from the authenticated session for each call.

Covers AC-06 and AC-07 in [V1 acceptance criteria](../v1-acceptance-criteria.md).
