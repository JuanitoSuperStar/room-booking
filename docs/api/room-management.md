# Room administration

Administrators use **Administration / Rooms**. The session must have `rooms:read` for reads and `rooms:manage` for changes and previews. The verified application session supplies the actor. All responses use `Cache-Control: no-store`. For writes use JSON, the exact application Origin (supplied by the browser) and one UUID `Idempotency-Key` header. The preview is a read with a JSON body and requires Origin only.

## Directory and detail

`GET /api/admin/rooms?q=and&status=active&page=1&pageSize=20` accepts the [employee catalog filters](room-availability.md) plus `status=active|inactive`. Omit status for both. Page starts at 1 and page size defaults to 20 (maximum 100). The count and items are from one snapshot, sorted by case-insensitive name and ID.

```json
{"items":[{"id":"room-andes","name":"Andes","location":"Floor 2","capacity":8,"amenities":["display","whiteboard"],"active":true,"version":4}],"page":1,"pageSize":20,"total":1}
```

`GET /api/admin/rooms/room-andes` returns the room with `futureBookingCount`, the number of uncanceled bookings starting after the database clock. Location and capacity may be null for legacy rooms. The ID stays fixed through renames and status changes. Duplicate names are distinguished by location and ID.

## Create and edit

```js
const room = { name: 'Illimani', location: 'Floor 3', capacity: 12, amenities: ['display'] }
const key = crypto.randomUUID()
const create = await fetch('/api/admin/rooms', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
  body: JSON.stringify(room)
})
console.log(create.status, create.headers.get('Location'), await create.json())
```

HTTP 201 returns the new active room with version 1 and a `Location` header pointing to its details. All four fields are required. Names and locations are trimmed, 1–80 and 1–120 characters respectively. Capacity is an integer from 1 to 1000. Amenities are a unique set of the catalog values, including an empty set. No control characters, unknown fields or duplicate JSON members are accepted.

`PATCH /api/admin/rooms/room-andes` with a new key and `{"version":4,"name":"Andes North","capacity":10}` returns the updated room with version 5. Send at least one changed metadata field and the current version. Omitted fields retain their values. Active status changes only through the status endpoint.

## Review impact and change status

```js
const path = '/api/admin/rooms/room-andes'
const change = { active: false, reason: 'Room renovation' }
const version = 5
const preview = await fetch(path + '/impact', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ version, command: 'status', change })
})
const impact = await preview.json()
console.log(preview.status, impact.affectedCount, impact.affectedRanges)
```

HTTP 200 includes `roomId`, `version`, `affectedCount`, up to 20 affected date/time ranges in Bolivia time, an opaque `impactToken` and UTC `expiresAt`. The count includes in-progress and future uncanceled reservations. It excludes employee identities and titles.

After explicit confirmation, use the returned token and the same change.

```js
const operationId = crypto.randomUUID()
const options = {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operationId },
  body: JSON.stringify({ version, ...change, impactToken: impact.impactToken })
}
const result = await fetch(path + '/status', options)
console.log(result.status, await result.json())
```

The token expires after five minutes. It binds actor, room, version, reason and the affected booking IDs/revisions through a signed digest. The server recomputes impact under the same room lock used by booking creation and cancellation. An expired token or a changed reservation set requires a fresh preview. HTTP 200 returns the updated room. Reactivate with `{"version":6,"active":true,"reason":"Renovation complete"}` and a new key, omitting the token. Both changes require a non-sensitive reason of 5–200 characters.

Inactive rooms disappear from the employee catalog and availability. Existing bookings retain their times, original names and notification history. Future reservations are still cancellable. Reactivation restores the room's availability subject to occupancy. The [room schedule](room-schedules.md) controls effective hours after reactivation.

## Errors and retries

| HTTP | Codes | Handling |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | Correct invalid fields, query, version, header or token format. |
| 401 | `AUTHENTICATION_REQUIRED` | Sign in again. |
| 403 | `ADMIN_REQUIRED`, `INVALID_ORIGIN` | Administrator permission or request origin is required. |
| 404 | `ROOM_NOT_FOUND` | Check the room ID. |
| 409 | `STALE_ROOM`, `IMPACT_CHANGED`, `ACTION_UNAVAILABLE` | Reload details and confirm again. Obtain a fresh impact preview before another deactivation. |
| 409 | `IDEMPOTENCY_CONFLICT` | The actor reused an operation key with a different request. |
| 503 | `IDENTITY_UNAVAILABLE`, `TEMPORARILY_UNAVAILABLE` | Retry reads when available. For uncertain writes reuse the exact original options. |

```json
{"code":"IMPACT_CHANGED","message":"The affected reservations have changed. Preview the impact again."}
```

Each successful mutation commits a receipt and a single audit entry with the change, actor, target, time and applicable reason and impact count. An identical retry by the same verified actor returns the original receipt, even after the preview expires. Use a fresh key for a changed payload. The command and impact keys are independently derived from the shared application session secret. See [Swagger](http://localhost:3000/api/docs) for all schemas and examples.

## Deployment

Quiesce writers, back up the database, apply migration 0007 and reapply the restricted runtime grants before switching the app. The migration preserves V1 room/booking IDs and links notifications to immutable event snapshots. Repeated seeds leave room edits intact. The old direct booking INSERT and actor-less cancellation path are revoked. Use the [migration and rollback plan](../v2/room-scheduling.md#6-migration-and-rollout) when upgrading an existing volume.
