# Personal booking history

The verified session determines ownership for all three reads. Administrators see their own records here. Responses use `Cache-Control: no-store`. Send no request body.

## History

```js
const response = await fetch('/api/bookings/history?status=completed&from=2026-01-01&to=2026-12-31&page=1&pageSize=20')
const { items, page, pageSize, total } = await response.json()
```

All filters are optional. Use a stable `roomId`, an inclusive Bolivia start date `from` or `to` in YYYY-MM-DD format, and one status. The default page is 1 with 20 items. Page size ranges from 1 through 100. Rows sort by start and ID descending. The total and page share a database snapshot.

Cancellation takes priority. At the database reference time, `upcoming` means before the start, `in_progress` means from start until end, and `completed` means at or after the end. Only upcoming reservations offer `cancel` and `reschedule`.

```json
{
  "items": [{
    "id": "1f67f1fc-77ea-414f-abad-31c0820cfddb",
    "roomId": "room-andes", "roomName": "Andes", "roomLocation": null, "roomActive": true,
    "date": "2026-01-07", "startTime": "10:00", "endTime": "11:00", "durationMinutes": 60,
    "title": "Planning", "status": "completed", "version": 1, "canceledAt": null, "allowedActions": []
  }],
  "page": 1, "pageSize": 20, "total": 1
}
```

## Room options and detail

`GET /api/bookings/history/rooms` returns the owner's rooms including inactive ones, ordered by current name and ID. Example response `[{"id":"room-andes","name":"Andes North"}]`.

`GET /api/bookings/1f67f1fc-77ea-414f-abad-31c0820cfddb` returns the same item with `currentRoomName` and chronological `events`. The displayed room name and location are captured snapshots. Event times and cancellation timestamps use UTC. A midnight end is `24:00`.

```json
{
  "version": 1, "type": "BOOKING_CONFIRMED", "actorKind": "employee",
  "occurredAt": "2026-01-06T14:00:00.000Z", "previous": null,
  "current": {
    "roomId": "room-andes", "roomName": "Andes", "roomLocation": null,
    "date": "2026-01-07", "startTime": "10:00", "endTime": "11:00", "durationMinutes": 60
  }
}
```

## Failures

- 400 `INVALID_BOOKING` for duplicate, unknown or malformed filters, inverted dates, malformed UUIDs or request bodies.
- 401 `AUTHENTICATION_REQUIRED` for invalid sessions.
- 404 `BOOKING_NOT_FOUND` for both foreign and unknown UUIDs.
- 503 `IDENTITY_UNAVAILABLE` or `TEMPORARILY_UNAVAILABLE` for identity or database failures.

The existing `GET /api/bookings` remains the upcoming-only list.

## Download a private calendar snapshot

`GET /api/bookings/{bookingId}/calendar.ics` downloads one owned reservation, including completed bookings. The response is a UTF-8 `text/calendar` attachment named `room-booking.ics` with `Cache-Control: private, no-store`. A missing or foreign booking returns 404 even for administrators. Canceled reservations return 409 `ACTION_UNAVAILABLE`.

The event uses the reservation's room snapshot, UTC start and exclusive end, an opaque stable UID and the current booking version as sequence. The summary is “Room booking” unless the owner requests `?includeTitle=true` for this download. Other query parameters, repeated flags and request bodies return 400. If the UTC end falls beyond year 9999, the API returns 400 `INVALID_BOOKING` because iCalendar requires a four-digit year.

Import the file into your calendar manually. After a move, download a fresh file and check the destination calendar for duplicate or stale entries. Remove canceled events manually. A later generic import may leave an earlier private title visible. Remove the earlier entry to hide it.

## Reschedule an owned reservation

```js
const key = crypto.randomUUID()
const response = await fetch('/api/bookings/1f67f1fc-77ea-414f-abad-31c0820cfddb/reschedule', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
  body: JSON.stringify({ version: 1, roomId: 'room-sajama', date: '2030-01-09', startTime: '14:00', durationMinutes: 60 })
})
```

Send all five fields with the current version and exact application Origin. The destination must be active, future and open throughout the proposed interval. An inactive original room is eligible for a move. The original interval may overlap the proposal. A successful response is HTTP 200 with the updated history item, including the same ID and title and an incremented version. One change event and one inbox notification commit atomically. The move supersedes the previous reminder and schedules an eligible replacement. The transaction queues one change email when the owner qualifies under [email preferences](notifications.md#email-preferences).

Retry an uncertain response with the identical key and payload. A successful replay returns the original receipt. For a changed request use a new key. A rejected change leaves the original intact.

- 400 `INVALID_BOOKING` covers malformed inputs, unchanged intervals and past destinations.
- 401 `AUTHENTICATION_REQUIRED` and 403 `INVALID_ORIGIN` enforce session and origin.
- 404 `BOOKING_NOT_FOUND` covers missing or foreign reservations. `ROOM_NOT_FOUND` covers missing destinations.
- 409 `STALE_BOOKING`, `BOOKING_STARTED`, `ACTION_UNAVAILABLE`, `ROOM_INACTIVE`, `ROOM_CLOSED`, `BOOKING_CONFLICT` or `IDEMPOTENCY_CONFLICT` requires a fresh review of the reservation or destination.
- 503 `IDENTITY_UNAVAILABLE` or `TEMPORARILY_UNAVAILABLE` allows retry with the original reference.
