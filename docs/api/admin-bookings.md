# Administrative bookings and audit

Use the verified administrator session with the corresponding permission. Responses use `Cache-Control: no-store`. Reads accept no body. Dates use Bolivia local time and timestamps use UTC. Duplicate or unsupported query fields return 400.

## Operational bookings

`bookings:read` permits listing and inspecting bookings. Filter by stable `employeeId` (UUID), `roomId`, status (`upcoming`, `in_progress`, `completed`, `canceled`) and inclusive start dates `from` and `to`. The date limits are independently optional. The default page is 1 with 20 results and the maximum page size is 100. Results sort by start and ID descending.

```js
const response = await fetch('/api/admin/bookings?status=upcoming&roomId=room-sajama&page=1&pageSize=20')
const { items, total } = await response.json()
```

The result includes `items`, `page`, `pageSize` and `total`. Each item and the detail response from `GET /api/admin/bookings/{bookingId}` use the same projection.

```json
{
  "id": "1f67f1fc-77ea-414f-abad-31c0820cfddb",
  "employeeId": "10000000-0000-4000-8000-000000000002",
  "roomId": "room-sajama", "roomName": "Sajama", "roomLocation": "Floor 1",
  "date": "2030-01-09", "startTime": "14:00", "endTime": "15:00", "durationMinutes": 60,
  "status": "upcoming", "version": 2, "canceledAt": null, "allowedActions": ["cancel"]
}
```

Room labels come from the reservation snapshot. Private titles and employee contact details are excluded. Only upcoming records offer cancellation.

## Cancel a future booking

`bookings:cancel` permits cancellation until the start instant, including for an inactive room or disabled employee. Confirm the target and interval first. Send a reason of 5–200 characters without personal information, the current version and one UUID operation key. The browser supplies the exact application Origin.

```js
const key = crypto.randomUUID()
const response = await fetch('/api/admin/bookings/1f67f1fc-77ea-414f-abad-31c0820cfddb/cancel', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
  body: JSON.stringify({ version: 2, reason: 'Room access temporarily unavailable' })
})
```

HTTP 200 returns the updated item with an incremented version, cancellation timestamp and empty actions. The transaction records the audit and one owner notification. The transaction suppresses any pending reminder and queues eligible cancellation email for the owner according to [email preferences](notifications.md#email-preferences). The reason stays in the audit record. Retry an uncertain response with the original key and identical body to recover the receipt.

## Audit

`audit:read` permits `GET /api/admin/audit`. Pagination follows the same limits. Events sort by creation time and ID descending. Filter by `area` (user, room, schedule, booking), `action`, `actorId`, `targetId`, `outcome` (intent, denied, completed, partial, failure, recovery, redacted) and inclusive event dates. Unrecognized historical management actions or outcomes appear as `redacted`.

```js
const response = await fetch('/api/admin/audit?area=booking&action=cancel&outcome=completed')
```

Each record has `id`, `area`, `action`, `actorId`, `targetKind`, `targetId`, `outcome`, `reason`, `createdAt` and `summary`. System events may lack an actor. User creation intents may have a null target ID. Historical free text is redacted. Summaries use approved fields only.

## Errors

- 400 `INVALID_REQUEST` for invalid filters, IDs, body or key.
- 401 `AUTHENTICATION_REQUIRED` for an invalid session.
- 403 `ADMIN_REQUIRED` or `INVALID_ORIGIN` for denied access or a mismatched origin.
- 404 `BOOKING_NOT_FOUND` for an unknown booking.
- 409 `STALE_BOOKING`, `BOOKING_STARTED` or `ACTION_UNAVAILABLE` requires refreshing the record. `IDEMPOTENCY_CONFLICT` indicates key reuse with different input.
- 503 `IDENTITY_UNAVAILABLE` or `TEMPORARILY_UNAVAILABLE` indicates an unavailable dependency or unconfirmed operation.
