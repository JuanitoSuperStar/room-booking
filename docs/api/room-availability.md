# Room availability API

Both endpoints require an employee session obtained through the [authentication flow](authentication.md). The browser sends the HttpOnly session cookie automatically on same-origin requests. All responses use `Cache-Control: no-store` to prevent caching the schedule.

## List rooms

`GET /api/rooms`

Request from the signed-in application:

```js
const response = await fetch('/api/rooms')
console.log(response.status, await response.json())
```

The catalog returns active rooms ordered by case-insensitive name and stable ID. The unfiltered request returns an array. Optional filters combine with AND. Use a literal case-insensitive substring for `q` (name or location, up to 100 characters) and `location` (up to 120). The integer `minCapacity` (1–1000) excludes rooms with unknown capacity. Repeat `amenity` to require every selected feature. Values are `display`, `whiteboard`, `video_conferencing`, `wifi` and `accessible`. Repeated scalar parameters, duplicate amenities and unsupported keys return 400.

```js
const response = await fetch('/api/rooms?q=and&minCapacity=6&amenity=display&amenity=wifi')
console.log(response.status, await response.json())
```

HTTP 200 — the default installation has unknown location and capacity until configured:

```json
[
  { "id": "room-andes", "name": "Andes", "location": null, "capacity": null, "amenities": [] },
  { "id": "room-sajama", "name": "Sajama", "location": null, "capacity": null, "amenities": [] },
  { "id": "room-tunari", "name": "Tunari", "location": null, "capacity": null, "amenities": [] }
]
```

HTTP 401 — missing, expired or revoked session.

```json
{ "code": "AUTHENTICATION_REQUIRED", "message": "Sign in to continue." }
```

## Read availability for one day

`GET /api/rooms/{roomId}/availability?date=YYYY-MM-DD`

Pass a room ID from the room list and a valid calendar date in Bolivia, in four-digit year, two-digit month and two-digit day format. The server uses `America/La_Paz` regardless of the browser or database connection's time zone.

```js
const response = await fetch('/api/rooms/room-andes/availability?date=2030-01-07')
console.log(response.status, await response.json())
```

HTTP 200 — a weekday schedule (first four slots shown; the actual response includes twenty):

```json
{
  "roomId": "room-andes",
  "date": "2030-01-07",
  "timeZone": "America/La_Paz",
  "openingHours": { "startTime": "08:00", "endTime": "18:00" },
  "openWindows": [{ "startTime": "08:00", "endTime": "18:00" }],
  "slots": [
    { "startTime": "08:00", "endTime": "08:30", "status": "available" },
    { "startTime": "08:30", "endTime": "09:00", "status": "occupied" },
    { "startTime": "09:00", "endTime": "09:30", "status": "occupied" },
    { "startTime": "09:30", "endTime": "10:00", "status": "available" }
  ]
}
```

Each slot is a half-open interval: a booking ending at the slot start leaves that slot available. The default week runs Monday–Friday from 08:00 to 18:00. Each room can have custom [opening hours and closures](room-schedules.md). The list of effective intervals is in `openWindows`. The outer bounds in `openingHours` may include gaps. A fully closed day has a null envelope and an empty list of openings. Slots cover the weekly envelope and retained bookings, including a closed day with an occupied interval. The ordered slots have one of the following statuses.

- `past` — the slot has started at or before the server's current time.
- `occupied` — a future slot overlaps an active booking in the selected room.
- `closed` — a future unoccupied slot falls outside the effective windows.
- `available` — a future slot is open and has no overlapping active booking.

Canceled bookings have no effect. A booking in another room has no effect. Occupied slots contain the time and status only. The API does not return booking titles or employee identities.

HTTP 200 — a closed weekend:

```json
{
  "roomId": "room-andes",
  "date": "2030-01-12",
  "timeZone": "America/La_Paz",
  "openingHours": null,
  "openWindows": [],
  "slots": []
}
```

HTTP 400 — missing, malformed or impossible calendar date.

```json
{ "code": "INVALID_ROOM_QUERY", "message": "Room filters or date are invalid." }
```

HTTP 401 — missing, expired or revoked session.

```json
{ "code": "AUTHENTICATION_REQUIRED", "message": "Sign in to continue." }
```

HTTP 404 — unknown or inactive room.

```json
{ "code": "ROOM_NOT_FOUND", "message": "Room not found." }
```

Both room endpoints return HTTP 503 when identity verification is unavailable.

```json
{ "code": "IDENTITY_UNAVAILABLE", "message": "Identity verification is unavailable." }
```

A temporary database outage returns 503 with `TEMPORARILY_UNAVAILABLE`. The session is checked before the date and room. The frontend requests the selected day for each room, shows the next available start in the room selector, and displays the daily agenda of the selected room. Booking creation is tracked separately in the [create booking contract](create-booking.md).

See [room administration](room-management.md) for configuration, status changes and the effect on existing reservations.
