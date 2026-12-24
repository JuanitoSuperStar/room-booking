# Room schedules

Open **Administration / Rooms / Details / Manage schedule**. A verified administrator needs `schedules:read` for reads and `schedules:manage` for previews and writes. The server uses the session cookie and sends `Cache-Control: no-store`. All requests with a body require JSON and the exact application Origin. Write requests require a UUID `Idempotency-Key`. The preview needs no key.

## Read a schedule

`GET /api/admin/rooms/{roomId}/schedule?from=2030-01-07&to=2030-01-13` returns the current room version, `timeZone`, all seven ISO weekdays in `weekly`, and `closures` sorted by date and start. Both dates are required. The inclusive range may cover at most 366 days.

`GET /api/admin/rooms/{roomId}/closures/{closureId}` returns `{roomId, version, closure}`. A closure contains `id`, `date`, `startTime`, `endTime`, `kind` and `reason`. The ID must belong to the specified room.

Weekly hours use Bolivia local time (`America/La_Paz`). Each day has zero or more half-open windows on the 30-minute grid. A full replacement must include weekdays 1–7 exactly once. Overlapping windows are invalid. Adjacent openings are merged. Midnight is `00:00` at the beginning and `24:00` at the end of a day. Closures subtract time from the weekly openings. Adjacent closures are allowed. An all-day closure runs from `00:00` to `24:00`.

## Preview and confirm

Use `POST /api/admin/rooms/{roomId}/impact` with the current `version`, the `command` and its `change`. Every change requires a reason of 5–200 characters. Use a non-sensitive explanation. Preview changes contain the fields below, including the target closure ID when applicable.

| Command | Preview change fields | Write path relative to room | Receipt |
| --- | --- | --- | --- |
| `weekly` | `weekly, reason` | `PUT /weekly` | 200 with `weekly` |
| `closure_create` | `date, startTime, endTime, kind, reason` | `POST /closures` | 201 with `closure` and Location |
| `closure_update` | Same as creation plus `closureId` | `PUT /closures/{closureId}` | 200 with `closure` |
| `closure_delete` | `closureId, reason` | `DELETE /closures/{closureId}` | 200 with `closureId` |

The write body contains the change fields, the current version and the preview's `impactToken`. Use the URL for the closure ID. Each receipt includes `roomId` and the incremented version. The allowed kinds are `holiday`, `maintenance` and `other`.

```js
const room = '/api/admin/rooms/room-andes'
const schedule = await fetch(room + '/schedule?from=2030-01-07&to=2030-01-13')
if (!schedule.ok) throw new Error('Unable to load the schedule')
const { version } = await schedule.json()
const change = {
  date: '2030-01-07', startTime: '10:00', endTime: '11:00',
  kind: 'maintenance', reason: 'Display installation'
}
const headers = { 'Content-Type': 'application/json' }
const preview = await fetch(room + '/impact', {
  method: 'POST', headers, body: JSON.stringify({ version, command: 'closure_create', change })
})
if (!preview.ok) throw new Error('Unable to preview the closure')
const { affectedCount, affectedRanges, impactToken } = await preview.json()
const key = crypto.randomUUID()
if (confirm(affectedCount + ' affected reservations will remain in place. ' +
    affectedRanges.map(r => [r.date, r.startTime, r.endTime].join(' ')).join(', '))) {
  const response = await fetch(room + '/closures', {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': key },
    body: JSON.stringify({ ...change, version, impactToken })
  })
  console.log(response.status, await response.json())
}
```

For a weekly replacement, the following change opens weekdays in two periods, Saturday mornings and closes Sunday.

```js
const change = {
  reason: 'Weekend support and midday break',
  weekly: Array.from({ length: 7 }, (_, index) => ({
    weekday: index + 1,
    windows: index < 5 ? [
      { startTime: '08:00', endTime: '12:00' }, { startTime: '13:00', endTime: '18:00' }
    ] : index === 5 ? [{ startTime: '09:00', endTime: '12:00' }] : []
  }))
}
```

The preview includes `affectedCount`, up to 20 `affectedRanges`, `expiresAt` and the signed token. It counts uncanceled reservations ending after the database clock that would lose eligibility. Existing reservations retain their intervals and cancellation rights. The token expires after five minutes and binds the actor, room, version, normalized change and affected set. The server recomputes impact under the same room lock used for booking. A successful write records the reason, previous and new policy, actor, and affected count in the audit trail.

## Recovery

- 400 `INVALID_REQUEST` covers invalid dates, windows, fields, duplicate inputs and missing operation keys.
- 401 `AUTHENTICATION_REQUIRED` requests a new sign-in. 403 `ADMIN_REQUIRED` or `INVALID_ORIGIN` indicates insufficient access or an origin mismatch.
- 404 `ROOM_NOT_FOUND` or `CLOSURE_NOT_FOUND` requires a new selection.
- 409 `CLOSURE_CONFLICT` requires a different interval. `STALE_ROOM` requires a fresh schedule. `IMPACT_CHANGED` requires a new preview and confirmation. Use a new key for the revised command.
- 409 `IDEMPOTENCY_CONFLICT` indicates a key used for a different operation.
- 503 `IDENTITY_UNAVAILABLE` or `TEMPORARILY_UNAVAILABLE` may leave the outcome uncertain. Retry the identical request with the original key. A committed operation replays its original receipt even after the token expires.

Migration 0008 backfills existing rooms once. New rooms start with weekday hours of 08:00–18:00. Repeated seeds preserve custom schedules, including an empty week. See [employee availability](room-availability.md) and [booking creation](create-booking.md).
