# Personal booking history

The verified session determines ownership for all three reads. Administrators see their own records here. Responses use `Cache-Control: no-store`. Send no request body.

## History

```js
const response = await fetch('/api/bookings/history?status=completed&from=2026-01-01&to=2026-12-31&page=1&pageSize=20')
const { items, page, pageSize, total } = await response.json()
```

All filters are optional. Use a stable `roomId`, an inclusive Bolivia start date `from` or `to` in YYYY-MM-DD format, and one status. The default page is 1 with 20 items. Page size ranges from 1 through 100. Rows sort by start and ID descending. The total and page share a database snapshot.

Cancellation takes priority. At the database reference time, `upcoming` means before the start, `in_progress` means from start until end, and `completed` means at or after the end. Only upcoming reservations offer `cancel`.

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
