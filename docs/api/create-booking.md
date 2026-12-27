# Create a Booking

**Status:** V2 booking contract

`POST /api/bookings` creates a booking for the signed-in employee. The API determines the owner from the authenticated request. The client supplies the room, date, start time, duration, and optional title.

## Request

Send a JSON body with `Content-Type: application/json` from the signed-in application. The browser sends its session cookie and exact `Origin` automatically. Requests with missing or foreign origins are rejected. Only the listed request fields are accepted.

| Field | Required | Format |
| --- | --- | --- |
| `roomId` | Yes | String identifier returned by the room list |
| `date` | Yes | Calendar date in Bolivia time, formatted as `YYYY-MM-DD` |
| `startTime` | Yes | Time in Bolivia, formatted as `HH:mm`, starting on the hour or half hour |
| `durationMinutes` | Yes | Integer equal to 30, 60, or 90 |
| `title` | No | String to display in the owner's booking list |

```json
{
  "roomId": "room-andes",
  "date": "2027-01-04",
  "startTime": "10:00",
  "durationMinutes": 60,
  "title": "Team planning"
}
```

Use a future opening when trying the example. The selected start time must be in the future. The full interval must fit within one of the room’s [effective opening windows](room-availability.md) in Bolivia. A booking may end exactly at closing time, including `24:00` for midnight.

## Successful response

`201 Created` returns the confirmed booking. The API assigns the booking ID and calculates the end time. When the title is omitted, the response returns `null` for `title`. The transaction records one confirmation in the owner’s inbox and queues eligible email according to [email preferences](notifications.md#email-preferences). The worker delivers email after commit.

```json
{
  "id": "1f67f1fc-77ea-414f-abad-31c0820cfddb",
  "roomId": "room-andes",
  "date": "2027-01-04",
  "startTime": "10:00",
  "endTime": "11:00",
  "durationMinutes": 60,
  "title": "Team planning"
}
```

## Error responses

Errors listed below return a machine-readable `code` and a human-readable `message`.

| Status | Code | When |
| --- | --- | --- |
| `400 Bad Request` | `INVALID_BOOKING` | The body has invalid data or the selected interval falls outside the booking rules. |
| `401 Unauthorized` | `AUTHENTICATION_REQUIRED` | There is no valid signed-in employee. |
| `403 Forbidden` | `INVALID_ORIGIN` | The state-changing request does not come from the configured application origin. |
| `404 Not Found` | `ROOM_NOT_FOUND` | The room identifier does not match a configured room. |
| `409 Conflict` | `ROOM_INACTIVE` | The room was deactivated and cannot accept new reservations. |
| `409 Conflict` | `ROOM_CLOSED` | The interval crosses a gap or closure or falls outside the opening hours. |
| `409 Conflict` | `BOOKING_CONFLICT` | A confirmed booking overlaps the requested time in the same room. |
| 503 Service Unavailable | `IDENTITY_UNAVAILABLE` | The identity provider cannot verify the current session. Retry when available. |

```json
{
  "code": "BOOKING_CONFLICT",
  "message": "This room is already booked for the selected time."
}
```

A temporary database failure returns 503 with `TEMPORARILY_UNAVAILABLE`. Refresh the agenda and your upcoming reservations before retrying an unconfirmed booking. When the client receives `BOOKING_CONFLICT` or `ROOM_CLOSED`, it keeps the form open and refreshes availability so the employee can choose another time. PostgreSQL enforces the existing half-open, active-booking exclusion constraint atomically, including concurrent requests. The API validates that the requested time is still in the future using the database clock before committing.

## Acceptance checks

- A valid request succeeds with or without a title.
- A future weekday booking from 17:30 to 18:00 succeeds when the room is free. A request starting at 17:30 for 60 minutes returns `409 ROOM_CLOSED` under the default schedule.
- A request without a valid signed-in employee returns `401`. A request with a validly formatted room identifier that does not exist returns `404`.
- Two concurrent, otherwise valid requests for overlapping times in the same room yield exactly one `201` and one `409`. Verify this against PostgreSQL.
- A confirmed booking from 10:00 to 11:00 allows a second booking that starts at 11:00 in the same room and one that starts at 10:00 in another room, subject to the usual booking rules.

This contract covers booking creation from AC-01, AC-03, AC-04, and AC-05 in `docs/v1-acceptance-criteria.md`.
