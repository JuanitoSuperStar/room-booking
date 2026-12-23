# Configurable rooms, schedules and booking operations · V2 proposal

Design for [#39](https://github.com/JuanitoSuperStar/room-booking/issues/39), covering implementation tickets [#40](https://github.com/JuanitoSuperStar/room-booking/issues/40) through [#44](https://github.com/JuanitoSuperStar/room-booking/issues/44). Review the [interactive Altiplano prototype](rooms-preview.html) alongside this contract. Open it directly in a browser from the checkout after `npm ci` installs the existing Instrument fonts. The prototype uses fictional records and simulates changes locally. It is intended for product approval before the linked implementations.

## Product decisions

| Area | Proposed behavior |
| --- | --- |
| Rooms | Stable room ID, editable name, location, capacity and structured amenities. Active rooms appear in the employee catalog. Deactivation retains reservations, history and identity. |
| Hours | One or more half-open opening windows per ISO weekday, in `America/La_Paz`. Date-specific closures and maintenance subtract time from those windows. |
| Existing reservations | A room or schedule change never moves or cancels a confirmed booking. Preview and explicitly confirm affected bookings. Their intervals remain occupied and owners may cancel or reschedule within the usual deadline. |
| Booking history | Owner-only upcoming, in progress, completed and canceled views, with snapshots of room and times. |
| Rescheduling | Change the room, date, time or duration of one's own future booking atomically. Keep the original booking ID, title and owner. |
| Administrator interventions | Read operational occupancy and employee identifiers, cancel a future booking on behalf of its owner with a reason, and inspect a redacted administrative audit. Booking titles remain owner-private. |

## 1. Room catalog and lifecycle (#40)

| Field | Validation and semantics |
| --- | --- |
| `id` | Existing text IDs (`room-andes`, `room-sajama`, `room-tunari`) are permanent. New IDs are server-generated `room-<uuid>` strings. No rename or hard delete of IDs. |
| `name` | Trimmed 1–80 characters. Search case-insensitively; duplicate names are allowed and distinguished by location and ID. |
| `location` | Trimmed 1–120 characters or null for legacy rooms. Required upon new room creation; no inferred legacy location. |
| `capacity` | Integer 1–1000, or null for legacy rooms whose capacity is unknown. Required upon new room creation. |
| `amenities` | A set of canonical values: `display`, `whiteboard`, `video_conferencing`, `wifi`, `accessible`. Empty means none recorded. Only explicitly confirmed features are recorded. |
| `active` | Boolean, default true on creation. Changes use a dedicated command and reason. |
| `version` | Positive integer managed by the server; incremented on metadata, status and schedule/closure mutations affecting the room. |

Strings reject control characters, invalid Unicode and blank values. Unknown fields, malformed IDs, duplicate JSON members and conflicting/repeated scalar query keys receive 400. Room IDs are bounded, nonempty, URL-safe strings (preserve existing IDs on upgrade). Existing unknown location/capacity values are displayed as “Not set”; a filter on capacity or location excludes unknown values. Administrator edits may be partial, but supplied location/capacity must be valid. A new room receives the default V1 weekly hours immediately upon creation once #41 ships.

The employee catalog preserves `GET /api/rooms` as an array, ordered by case-folded name and ID. Optional `q` matches name or location, `location` matches a literal case-insensitive substring, `minCapacity` means at least that capacity, and repeated `amenity` keys match all requested amenities. `q`/`location` are at most 100/120 characters. Apply the same semantics in the paginated administrator directory, which also supports `status=active|inactive` (omitted means both). Filter changes reset pagination. The room picker shows capacity, location and amenity labels and availability for the selected date. If the current selection becomes inactive, clear the selection and refresh the catalog.

Deactivating a room requires a reason and an impact preview. Existing future or currently in-progress reservations remain visible to their owners, and remain occupied. The room cannot accept new bookings or be the destination of a reschedule while inactive. Owners can cancel a future booking or move it to an active room. Active room details remain editable. Reactivation requires a reason and restores availability subject to the current schedule and occupancy.

## 2. Schedule policy (#41)

A single office timezone remains `America/La_Paz` for every room. Persist weekly windows as ISO weekday numbers 1 (Monday) through 7 (Sunday), with integer minutes from local midnight. A window starts on a 30-minute boundary, ends on a 30-minute boundary and satisfies `0 <= start < end <= 1440`. `24:00` is permitted only as an end boundary, denoting next midnight. Windows cannot span midnight and cannot overlap. Merge adjacent windows into one canonical window. A missing weekday has no openings. A full weekly replacement accepts days 1–7 exactly once, including empty windows.

The initial schedule is Monday–Friday 08:00–18:00, Saturday/Sunday closed. Preserve the existing durations (30, 60, 90 minutes) and 30-minute start grid. A booking must fit within one continuous effective window. Closing periods never create time. Dates are validated Gregorian `YYYY-MM-DD`, 0001–9999, with an end boundary that remains representable. Every local DTO (availability, history, booking detail, snapshots and notifications) serializes a next-midnight end on the start date as `24:00`, rather than formatting it only as `00:00`. Compute local-to-instant conversion in PostgreSQL using the IANA timezone; use the database clock for deadline checks. Reject any ambiguous/nonexistent local boundary if timezone rules introduce one in the future.

A closure belongs to one room and one local date. Types are `holiday`, `maintenance`, `other`; it has a bounded, non-sensitive reason (5–200 characters), and one half-open interval (`00:00`–`24:00` for all day). Closures may be entered on a normally closed day; they have no effect until a weekly window overlaps them. Reject overlapping closure intervals for the same room and date with `CLOSURE_CONFLICT`. Adjacent closures are allowed. Reopening time requires updating or removing the relevant closure. Date-specific exceptions are closure-only in this release; for weekend opening use the weekly schedule. A multi-day closure can be represented by one record per date. No recurring exception feature is required.

Calculate effective windows by subtracting closures from weekly windows. Both availability and booking validation use the same policy evaluator. V2 availability preserves `roomId`, `date`, `timeZone`, `openingHours` (outer envelope of effective windows, null when none), and adds `openWindows` (actual disjoint bookable windows). `slots` spans the nominal weekly envelope and any uncanceled grandfathered reservations for that date. For a completely closed date with no reservations return `slots: []`; otherwise include slots covering the grandfathered occupancy even when `openingHours` is null. Slot precedence is `past` (start <= DB clock), `occupied` (uncanceled overlap), `closed` (outside effective windows), `available`. A closure never makes a grandfathered future occupied slot appear free. Return generic `closed` without closure reasons or identities. For an inactive or unknown room return `ROOM_NOT_FOUND` to employee availability queries. V2 clients use `openWindows` and slots; they must not derive rules from the old envelope. Under unmodified V1 hours, the legacy slot values and opening envelope are identical.

### Impact and confirmation

Before deactivation, replacing weekly hours or creating/updating/deleting a closure, preview the proposed change. Count uncanceled reservations whose end lies after the database clock and that were eligible under the current policy but would become ineligible under the proposed policy. Show the count, an explicit continuation warning and the affected date/time bounds (no employee identity or title). For deactivation, count all uncanceled reservations ending in the future while active, including bookings already grandfathered under the schedule. Existing reservations will remain in place and no automatic cancellation or notification is emitted for the policy change itself.

The preview returns a short-lived opaque token bound to actor ID, room ID, room version, normalized command (excluding token and idempotency key), and the sorted affected booking IDs and booking revisions. A server-authenticated token signs only a digest of this canonical binding and the expiry, never serializes booking IDs or versions in clear, and uses database time for its five-minute expiry. A write recomputes the impact under the room lock, compares the token and room version and commits only when they match. A new or changed impacted reservation, an intervening policy edit, or expired token returns `IMPACT_CHANGED` or `STALE_ROOM`; the form stays open and requires a new preview and confirmation. No client-provided count can authorize a write. An idempotent replay of a completed command returns the recorded receipt before checking expiry or version.

## 3. Booking history and reschedule (#42–#43)

Booking UUID, owner and title remain immutable throughout rescheduling. Preserve V1 `GET /api/bookings` as the upcoming-only array ordered by start and ID for the dashboard and existing consumers. Preserve its create and cancellation routes and success statuses. `GET /api/bookings/history` adds owner-scoped, paginated history; `GET /api/bookings/{bookingId}` returns the owner's current record and chronological schedule-change history. Unknown and foreign IDs are the same 404. The booking's displayed room name and location are captured when the booking is created or moved, including V1 rows backfilled at migration. A current room name may be shown separately when changed; history always uses captured values. Include current room status for actionable details. Room filters use stable IDs and include inactive rooms from the employee's own history.

Status derives from the same database reference time used for all rows in a response. Cancellation takes precedence, then time boundaries.

| Status | Rule |
| --- | --- |
| `canceled` | `canceled_at IS NOT NULL` |
| `upcoming` | Not canceled and `now < starts_at` |
| `in_progress` | Not canceled and `starts_at <= now < ends_at` |
| `completed` | Not canceled and `ends_at <= now` |

Status reflects reservation time, not verified attendance. History filters: `status`, `roomId`, `from`, `to` (inclusive Bolivia dates of the current reservation start; optional independently; from <= to), `page` >= 1, `pageSize` 1–100 (default 20). Omitted filters show all history; order by `starts_at DESC, id DESC`, count and page read from one snapshot. Use the same status/time filters in admin bookings. For past revisions, the detail history shows original and subsequent intervals independently of the current list date filter.

A future reservation can be rescheduled until its original start instant, including a reservation in an inactive room or a grandfathered interval. A reschedule must change at least one of room, date, start or duration; the destination room must be active and the entire proposed interval future, within effective hours and nonoverlapping. The client supplies its current booking version. Changing an interval in the same room may overlap its own old interval; the database exclusion constraint compares against other rows. For the reschedule picker, subtract only the occupied slots known to belong to the owned booking from its current room/date using its detail DTO. Reoffer those slots only if the current effective windows and future cutoff still allow them; other occupied slots remain blocked. The public availability response never identifies the booking occupying a slot. The final transaction rechecks all conditions. If any check fails, the old booking and its notifications remain exactly as committed. Neither cancellation nor rescheduling of a started or canceled booking is permitted (repeated V1 owner cancellation stays idempotent 204). No edit of title or transfer of owner is included in this command.

Use the authoritative version after reschedule or cancellation. A successful reschedule increments it, emits one persistent change event and refreshes agenda, details, dashboard and inbox. An identical new-key request that would make no change is invalid; retry the original key for a lost response. Acknowledging an unchanged request never creates a second event.

## 4. Administrator booking visibility and audit (#44)

Keep the Keycloak `employee` and `administrator` roles and the existing administrator OTP assurance. Add explicit application permissions incrementally: `rooms:read`, `rooms:manage` in #40; `schedules:read`, `schedules:manage` in #41; `bookings:read`, `bookings:cancel`, `audit:read` in #44. Existing `users:read` / `users:manage` remain. Update the API permission mapping, protected guards, strict frontend session decoder, fixtures and navigation in the same deployment. The actor, role and generation come from the verified session. The admin role still permits ordinary owner-scoped employee journeys. Each admin endpoint checks the specific capability; never reuse the user-management permission as a blanket authorization. Reverify session/role at the database boundary and fail closed on identity-provider unavailability.

Administrator booking lists show booking ID, stable employee ID, room ID and captured room name/location, dates/times, duration and status, version, cancellation timestamp and allowed actions. The UI may resolve display names with the existing authorized directory by employee ID; it falls back to the stable employee ID if current identity data cannot be read. Employee search uses that directory picker; send only the selected employee UUID to the booking query. Do not join or expose employee email, username, password, token, booking title, attendee information or notification contents in the admin booking response. Employee-facing availability continues to expose time/occupancy only.

Administrative intervention is limited to canceling an uncanceled future booking, including one belonging to a disabled employee or an inactive room. Require the current version, explicit target/interval, a non-sensitive reason of 5–200 characters and idempotency key. The same database clock cutoff as owner cancellation applies. Record actor ID, target booking/employee IDs, previous schedule snapshot, reason, result and timestamp. Commit cancellation, one owner inbox event and administrative audit together. Employee inbox displays “Canceled by administration” and the canceled interval; free-text admin reason is restricted to the audit. No administrator booking creation, owner change, rescheduling on behalf, cancellation after start, or hard deletion is proposed. An admin's own booking remains manageable via the ordinary owner endpoints.

The audit screen filters by area (`user`, `room`, `schedule`, `booking`), action, actor stable ID, target kind/ID, outcome and inclusive date range, with stable newest-first order (`created_at DESC, id DESC`) and pagination. Show immutable event ID, time, actor ID (null indicates legacy/system), target kind/ID, action, outcome, sanitized reason and an allowlisted before/after summary. Existing user-management audit events are included via a narrow projection (intent, final outcome, recovery and domain action). Never expose raw management payloads, personal email/username/name changes, Keycloak errors, secrets, session IDs, credential links, booking titles, owner inbox data or arbitrary JSON. Project user audit details into safe flags such as role/status transition or email-changed, without the old/new address. Store reasons as plain bounded text, label the input to avoid private information, escape displayed content and redact historical free text that was not validated to the approved presentation policy. For room/schedule events, before/after metadata/windows and impact counts may be shown. For booking interventions, capture the booking schedule and status and approved reason. Failed authorization, malformed requests and conflicts may be logged as sanitized security events; the domain audit records committed changes atomically. The runtime has no audit update/delete privilege. No audit deletion or broad export endpoint is in scope.

## 5. Proposed database model and concurrency

All migrations are additive or carefully staged against the existing `rooms`, `bookings`, `employees`, `notifications`, and `management_audit` tables. The implementation should use PostgreSQL constraints, explicit SQL migrations and Drizzle schema/journal updates consistent with the existing project.

| Entity | Proposed columns and constraints |
| --- | --- |
| `rooms` | Existing immutable `id`, `name`; add nullable `location`, `capacity`, canonical `amenities` text array, `active` default true, positive `version`, timestamps. Check validated bounds and allowed amenity set; runtime cannot delete. |
| `room_weekly_windows` | `room_id` FK, `weekday` 1–7, `start_minute`, `end_minute`; PK `(room_id,weekday,start_minute)`, half-open range exclusion on room/day, grid and ordered checks. No row means closed. |
| `room_closures` | UUID, room FK, `local_date`, minute bounds, `kind`, reason, timestamps. Half-open range exclusion on room/date; enforce grid and kind. No employee-facing reason. |
| `bookings` | Preserve UUID, immutable employee FK, room FK, instant columns, duration check and nullable cancellation. Add `room_name_snapshot`, `room_location_snapshot`, positive `version`; capture names/location on initial assignment or reschedule. FK and existing `bookings_no_room_overlap` exclusion remain active. |
| `booking_events` | UUID, booking FK, positive resulting `version`, type `BOOKING_CONFIRMED`/`BOOKING_RESCHEDULED`/`BOOKING_CANCELED`, UTC occurrence instant, server actor ID or null for legacy, actor kind, old/new room ID/name/location and UTC interval, admin cancellation flag. Unique `(booking_id, version)` and `(id, booking_id, type)` (for the notification FK); append-only. Capture the immutable snapshot before state changes. No title. |
| `notifications` | Preserve each V1 ID, `booking_id`, type, creation/read timestamps. Add immutable `event_id` NOT NULL and unique, with a composite foreign key `(event_id, booking_id, event_type)` referencing the unique matching event tuple `(id, booking_id, type)`; replace `(booking_id,event_type)` uniqueness (multiple reschedules) with event uniqueness and extend valid event types. Read ownership still derived from immutable booking owner. Project event data instead of joining mutable booking times/room name. |
| `domain_commands` | `(actor_id, operation_id)` unique; command type, normalized request fingerprint, target ID, committed status and minimal result receipt, UTC creation. Same scoped key+fingerprint returns same response; divergent payload returns `IDEMPOTENCY_CONFLICT`. No raw request body, private title or secrets in the command table. |
| `domain_audit` | Immutable UUID, operation ID, actor ID, target kind/ID and optional booking owner ID, action, time, approved reason, before/after JSON limited to typed room/schedule/booking snapshots, impact count. Unique successful mutation event per operation ID within actor scope. Read via allowlisted projections only. |

Use the existing `withActorTransaction` pattern to lock and validate employee/session before private reads or writes and recheck expiration before commit. Design the trusted application DB role around scoped `SECURITY DEFINER` functions, with fixed safe `search_path`, schema-qualified references, explicit revoke from `PUBLIC` and grants only to `room_booking_app`, as in V1. Functions take verified actor/session context supplied by the backend and validate actor role/generation/session where relevant. Keep direct room/schedule updates, booking private column reads/updates, notification writes, command/audit table access unavailable to the runtime except the exact grants needed. Replace V1 direct booking INSERT column grants with the scoped booking-creation function and update `infrastructure/postgres/app-runtime.sql`. Explicitly revoke the old INSERT column privileges and EXECUTE on `cancel_employee_booking(uuid,uuid)` and every superseded actor-less write function on existing volumes before granting the new functions. Remove or disable the obsolete functions so direct runtime calls cannot bypass the lifecycle and locking protocol. Retain minimal occupancy read or scoped availability function. No new Keycloak service principal is required. Verify downgrade/revocation behavior against real accounts and runtime role privileges.

The locking order is **actor employee → actor session → idempotency key reservation → optional target employee shared lock → affected rooms in ascending immutable ID order → booking row(s)**. A transaction obtains exclusive room row locks through the trusted functions, then reads current room status/version, weekly windows, closures and bookings in subsequent statements (`READ COMMITTED`). Every operation that can alter room occupancy or policy, including V1 create/cancel, must participate before room deactivation is introduced in #40. Schedule edits and overlap checks serialize with those writes even across API instances. The idempotency claim is inserted within the same transaction so concurrent same-key requests wait and replay the committed receipt; on actual rollback the claim is rolled back. Compare key, command and fingerprint before stale checks once actor authorization is revalidated.

For an existing booking, discover current room via an owner-/admin-scoped query before locking rooms. Acquire its current and requested destination room locks in sorted order, then lock the booking and reread it. If its room changed during acquisition, roll back and retry discovery (bounded); explicit versioned changes with a stale version instead return `STALE_BOOKING`. V1 owner cancellation retries discovery and cancels the actual current booking only if still eligible. For on-behalf cancellation, discover the immutable owner via the authorized lookup, acquire a shared lock on that employee before any room locks (skip if the actor already holds the lock), and revalidate the owner under the booking lock. The target may be disabled and their session is irrelevant. This serializes changes to their future-booking count with the exclusive target lock used by #37. Avoid implicit employee foreign-key locks after acquiring rooms; scoped commands explicitly lock any referenced employees first. Room/schedule operations never lock other employees. Deadlocks across actor/target lock graphs use the existing bounded full transaction retry. Acquire all locks and recheck original-start and destination-start against the database clock immediately before applying changes; after any potentially blocking exclusion check, recheck again before commit. A clock/cutoff failure rolls back the write. Lock contention/deadlock/serialization failures retry the **entire** transaction with the same key, not partial changes. After bounded retries return 503, allowing replay with the same key. The existing half-open GiST exclusion remains the final nonoverlap guarantee. Canceled bookings are excluded from occupation. No cross-room application-wide mutex is needed.

The availability endpoint uses one consistent SQL snapshot of room status, schedule, exceptions and occupancy. It is advisory; the transactional policy and exclusion check always decide a write. Race examples:

| Race | Required outcome |
| --- | --- |
| Two overlapping creates or reschedules | At most one overlapping live interval commits. The loser gets `BOOKING_CONFLICT`; a failed reschedule keeps its old interval. |
| Create/reschedule vs deactivate/closure | First room lock determines order. If booking commits first, impact token must match the recomputed affected set; otherwise policy change is rejected for reconfirmation. If policy commits first, the booking is refused. |
| Same booking reschedules or reschedule vs cancel | Booking version and owner/deadline rechecked under ordered room and booking locks. Versioned stale request gets 409; V1 cancellation uses its documented semantics. |
| Identity disable/demotion vs write | Existing actor/session locks preserve #37 ordering. A revoked session cannot begin a later successful operation. The target employee lock serializes administrator cancellation with #37’s future-booking count check. |
| Rename or reschedule after a confirmation | Prior event and notification snapshots are unchanged. Cancellation/reschedule capture the current booking snapshot and preserve unread/read history. |

## 6. Migration and rollout

1. #40: migrate rooms while preserving all original IDs and names, default active with version 1, unknown capacity/location null and amenities empty. Seed by immutable ID with `ON CONFLICT DO NOTHING`; never overwrite administrator edits or reactivate an existing room. Before any rename, backfill booking room name/location and immutable notification/event snapshots from existing rows in a single owner migration. Backfill `BOOKING_CONFIRMED` at booking creation and `BOOKING_CANCELED` only for rows with `canceled_at`, mark actor unknown for legacy events, and assign booking versions 1 or 2 accordingly. Preserve every existing notification ID, read timestamp and creation timestamp by linking its original event. Check a one-to-one match on booking ID and event type; abort the migration on orphaned, unmatched, duplicate or crossed links before enforcing the composite FK. Existing bookings without V1 notifications acquire historical events but no retrospective inbox items. Compare pre/post booking/notification counts and values. Legacy snapshots reflect information available at migration. No prior room renames or reschedules can be reconstructed if they were made outside the V1 application.
2. #40: replace the V1 direct booking insertion, cancellation function and notification trigger as a coordinated schema/runtime update. New scoped commands write the booking, immutable event and notification in one transaction; creation emits one event, cancellation only on first transition. Update test fixtures that need actual booking events to use sanctioned commands. Maintain old list/notification response shapes and install the room lock protocol for all occupancy operations at this stage. Validate runtime privileges explicitly, since re-running GRANT alone does not revoke old permissions. Active room gating applies immediately. Ship the shared impact-preview command, opaque token, expiry and affected-set recomputation for deactivation in #40; #41 extends that protocol to schedule mutations.
3. #41: insert default windows for all existing rooms once; newly created rooms get their defaults within creation. Replacement schedules may intentionally have zero windows: seeds or repeated startup must never recreate deleted windows. Add closures, shared evaluator, schedule impact previews and UI in a coordinated release. Keep occupancy and historical snapshots.
4. #42: owner-scoped history/list/detail and status derivation, including inactive room filters. #43: reschedule command and `BOOKING_RESCHEDULED` event; event uniqueness supports repeated changes. #44: admin cancellation, read/audit projections and navigation. Existing notification clients are updated in the same release as the new event type, including existing read/unread behavior. The later email design (#46) can consume committed event IDs without re-reading mutable booking intervals.
5. Quiesce app writers during schema/runtime deployment; run migrations with owner credentials followed by the restricted runtime grants and health/smoke tests. Verify fresh and published V1 volume upgrades, repeating migrations and seeds. Before migration take a consistent database backup and verify restore in a disposable stack. Roll back a failed migration transaction before enabling the new app. After accepting writes under V2, restore compatible V2 code/schema or roll forward. Reverting directly to V1 would ignore active schedules and lose changed semantics; an approved data-aware restore requires stopping writers and preserving the post-migration data. No destructive down migration is proposed.

## 7. HTTP contract proposal

All endpoints require the verified same-origin session cookie (`Cache-Control: no-store`). Requests with a body use JSON, reject extra fields and duplicate JSON keys, and mutations require exact `Origin`. GETs have no body. Date/time input follows the policy above; dates/times in booking DTOs are Bolivia local strings and occurrence/audit timestamps are UTC ISO 8601. For new admin and booking commands use an `Idempotency-Key` UUID header for creates and all mutations (except preview). Commands commit the receipt in the same transaction as the domain write. Identical key from the same verified actor replays original HTTP success/status/body (including 201 `Location`); different payload or target with that key returns 409. Use a canonical keyed digest of the validated command with the route, target and version, with a distinct purpose-specific server secret shared by API instances. Save only a minimal receipt containing the original result fields or immutable event reference. A private owner reschedule response can recover the unchanged owner title via the owner-scoped booking projection after verifying the actor; never place that title in an audit or generic command receipt. A replay describes the original committed result, so refresh current details and action eligibility afterward. A new key is required after changing input or reconfirming an error. A lost reply is retried with the original key and identical payload. Existing V1 POST and DELETE booking contracts remain available without a key.

### Room endpoints

Use these example JSON DTOs in Swagger with required/optional field schemas, enum values, limits, query parameters and method-specific error examples.

`GET /api/rooms?q=and&minCapacity=6&amenity=display` → 200

```json
[{"id":"room-andes","name":"Andes","location":"Floor 2","capacity":8,"amenities":["display","whiteboard"]}]
```

`GET /api/admin/rooms?status=active&q=and&page=1&pageSize=20` → 200

```json
{"items":[{"id":"room-andes","name":"Andes","location":"Floor 2","capacity":8,"amenities":["display","whiteboard"],"active":true,"version":4}],"page":1,"pageSize":20,"total":1}
```

`GET /api/admin/rooms/room-andes` → 200 returns the room DTO above plus `futureBookingCount: 2` (uncanceled reservations whose start lies in the future, consistent with current user administration). The impact preview separately includes in-progress reservations whose end lies in the future.

| Command | Example body | Success |
| --- | --- | --- |
| `POST /api/admin/rooms` | `{"name":"Illimani","location":"Floor 3","capacity":12,"amenities":["display"]}` | 201 room DTO (`active:true`, `version:1`), `Location: /api/admin/rooms/{id}` |
| `PATCH /api/admin/rooms/room-andes` | `{"version":4,"name":"Andes North","capacity":10}` | 200 updated room DTO, version 5 |
| `PUT /api/admin/rooms/room-andes/status` | `{"version":5,"active":false,"reason":"Room renovation","impactToken":"<preview-token>"}` | 200 updated room DTO, version 6 |

Reactivation uses the status command with `active:true`, reason and version, without an impact token. Create and patch accept only the listed room metadata fields (patch version required and at least one effective change; status has exactly its fields). New rooms become active immediately. All lists and DTOs omit administrative reasons from employee surfaces.

### Schedule endpoints

`GET /api/admin/rooms/room-andes/schedule?from=2030-01-07&to=2030-01-13` → 200. Both dates required, inclusive, at most 366 days; weekly hours always returned. Closure rows sorted by date and start.

```json
{
  "roomId":"room-andes","version":4,"timeZone":"America/La_Paz",
  "weekly":[
    {"weekday":1,"windows":[{"startTime":"08:00","endTime":"12:00"},{"startTime":"13:00","endTime":"18:00"}]},
    {"weekday":2,"windows":[{"startTime":"08:00","endTime":"18:00"}]},
    {"weekday":3,"windows":[{"startTime":"08:00","endTime":"18:00"}]},
    {"weekday":4,"windows":[{"startTime":"08:00","endTime":"18:00"}]},
    {"weekday":5,"windows":[{"startTime":"08:00","endTime":"18:00"}]},
    {"weekday":6,"windows":[]},{"weekday":7,"windows":[]}
  ],
  "closures":[{"id":"920763b5-4c40-4f97-a8d7-6a32d72c525a","date":"2030-01-07","startTime":"10:00","endTime":"11:00","kind":"maintenance","reason":"Display installation"}]
}
```

Preview uses `POST /api/admin/rooms/room-andes/impact` with the normalized proposed command (command enum `status`, `weekly`, `closure_create`, `closure_update`, `closure_delete`; `version`, `change` containing the exact mutation fields except `version`/`impactToken`, plus `closureId` in `change` for update/delete). Examples:

```json
{"version":4,"command":"closure_create","change":{"date":"2030-01-07","startTime":"10:00","endTime":"11:00","kind":"maintenance","reason":"Display installation"}}
```

HTTP 200:

```json
{"roomId":"room-andes","version":4,"affectedCount":1,"affectedRanges":[{"date":"2030-01-07","startTime":"10:00","endTime":"10:30"}],"impactToken":"<opaque-signed-token>","expiresAt":"2030-01-06T18:05:00.000Z"}
```

Return the first 20 affected ranges in increasing start order, without booking IDs or employee information; `affectedCount` is the full count. For status deactivation, use `{"version":4,"command":"status","change":{"active":false,"reason":"Room renovation"}}`. All preview kinds validate the same proposed change as the actual mutation; schedule previews require `schedules:manage`, deactivation preview requires `rooms:manage`.

| Command | Example body | Success |
| --- | --- | --- |
| `PUT /api/admin/rooms/room-andes/weekly` | `{"version":4,"weekly":[{"weekday":1,"windows":[{"startTime":"08:00","endTime":"12:00"}]},{"weekday":2,"windows":[]},{"weekday":3,"windows":[]},{"weekday":4,"windows":[]},{"weekday":5,"windows":[]},{"weekday":6,"windows":[]},{"weekday":7,"windows":[]}],"reason":"New room hours","impactToken":"<preview-token>"}` | 200 `{"roomId":"room-andes","version":5,"weekly":[...]}` |
| `POST /api/admin/rooms/room-andes/closures` | `{"version":4,"date":"2030-01-07","startTime":"10:00","endTime":"11:00","kind":"maintenance","reason":"Display installation","impactToken":"<preview-token>"}` | 201 `{"roomId":"room-andes","version":5,"closure":{...}}`, Location of closure |
| `PUT /api/admin/rooms/room-andes/closures/920763b5-4c40-4f97-a8d7-6a32d72c525a` | `{"version":5,"date":"2030-01-07","startTime":"11:00","endTime":"12:00","kind":"maintenance","reason":"Installer time changed","impactToken":"<preview-token>"}` | 200 same receipt shape, version 6 |
| `DELETE /api/admin/rooms/room-andes/closures/920763b5-4c40-4f97-a8d7-6a32d72c525a` | `{"version":6,"reason":"Maintenance complete","impactToken":"<preview-token>"}` | 200 `{"roomId":"room-andes","version":7,"closureId":"920763b5-4c40-4f97-a8d7-6a32d72c525a"}` |

`GET /api/admin/rooms/{roomId}/closures/{closureId}` → 200 closure DTO (same fields as schedule above, plus room version), used for `Location` and reconfirmation. The version on every closure command is the room version. For example, an entirely closed date with no booking and the default weekly hours replaced returns `GET /api/rooms/room-andes/availability?date=2030-01-07` → 200:

```json
{"roomId":"room-andes","date":"2030-01-07","timeZone":"America/La_Paz","openingHours":null,"openWindows":[],"slots":[]}
```

For a partially open interval, `openWindows` contains each effective window with `startTime` and `endTime`; `slots` use the existing DTO plus `closed`. A grandfathered future interval remains `occupied` even when entirely closed.

### Booking endpoints

`GET /api/bookings/history?status=completed&roomId=room-andes&from=2028-01-01&to=2028-12-31&page=1&pageSize=20` → 200.

```json
{
  "items":[{"id":"1f67f1fc-77ea-414f-abad-31c0820cfddb","roomId":"room-andes","roomName":"Andes","roomLocation":"Floor 2","roomActive":true,"date":"2028-08-22","startTime":"10:00","endTime":"11:00","durationMinutes":60,"title":"Team planning","status":"completed","version":1,"canceledAt":null,"allowedActions":[]}],
  "page":1,"pageSize":20,"total":1
}
```

`GET /api/bookings/1f67f1fc-77ea-414f-abad-31c0820cfddb` → 200 same item plus `currentRoomName` and `events` (ordered by version; type, timestamp, previous/current schedule snapshot; actor kind `employee`, `administrator` or `legacy`). Allowed action names are `cancel` and `reschedule`, calculated from authoritative state and time. The owned-room filter options include stable IDs and snapshot labels through `GET /api/bookings/history/rooms` → 200 array `[{"id":"room-andes","name":"Andes"}]` ordered by current name and ID for rooms referenced by this employee only (includes inactive). Use current name for filter labels and captured name in rows.

`PUT /api/bookings/1f67f1fc-77ea-414f-abad-31c0820cfddb/reschedule`

```js
const response = await fetch('/api/bookings/1f67f1fc-77ea-414f-abad-31c0820cfddb/reschedule', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
  body: JSON.stringify({ version: 1, roomId: 'room-sajama', date: '2030-01-09', startTime: '14:00', durationMinutes: 60 })
})
```

HTTP 200 (assume this is a different future reservation with the example UUID):

```json
{"id":"1f67f1fc-77ea-414f-abad-31c0820cfddb","roomId":"room-sajama","roomName":"Sajama","roomLocation":"Floor 1","roomActive":true,"date":"2030-01-09","startTime":"14:00","endTime":"15:00","durationMinutes":60,"title":"Team planning","status":"upcoming","version":2,"canceledAt":null,"allowedActions":["cancel","reschedule"]}
```

`GET /api/admin/bookings?roomId=room-sajama&status=upcoming&employeeId=10000000-0000-4000-8000-000000000002&page=1&pageSize=20` → 200.

```json
{"items":[{"id":"1f67f1fc-77ea-414f-abad-31c0820cfddb","employeeId":"10000000-0000-4000-8000-000000000002","roomId":"room-sajama","roomName":"Sajama","roomLocation":"Floor 1","date":"2030-01-09","startTime":"14:00","endTime":"15:00","durationMinutes":60,"status":"upcoming","version":2,"canceledAt":null,"allowedActions":["cancel"]}],"page":1,"pageSize":20,"total":1}
```

`GET /api/admin/bookings/{bookingId}` → 200 the same item (no title). `POST /api/admin/bookings/{bookingId}/cancel` with `{"version":2,"reason":"Room access temporarily unavailable"}` → 200 same item with `status:"canceled"`, server cancellation timestamp, version 3 and empty allowed actions. An already-canceled booking with a different key returns `ACTION_UNAVAILABLE`; repeating the original key replays the committed receipt.

`GET /api/admin/audit?area=booking&action=cancel&from=2030-01-01&to=2030-01-31&page=1&pageSize=20` → 200.

```json
{"items":[{"id":"b5b27447-c3cb-4f8c-aa21-d814e71dfcce","area":"booking","action":"cancel","actorId":"10000000-0000-4000-8000-000000000001","targetKind":"booking","targetId":"1f67f1fc-77ea-414f-abad-31c0820cfddb","outcome":"completed","reason":"Room access temporarily unavailable","createdAt":"2030-01-08T15:20:00.000Z","summary":{"roomName":"Sajama","date":"2030-01-09","startTime":"14:00","endTime":"15:00","beforeStatus":"upcoming","afterStatus":"canceled"}}],"page":1,"pageSize":20,"total":1}
```

### Personal notification evolution

`GET /api/notifications` keeps the existing envelope `{items, unreadCount}`, ordering, IDs and first-read semantics. `PATCH /api/notifications/{notificationId}/read` and `/read-all` remain unchanged. Subsequent events preserve the existing top-level captured `roomName`, `date`, `startTime`, `endTime`, `createdAt` and `readAt` fields. Include `roomId` and nullable `roomLocation` on newly projected DTOs. In #43 add `BOOKING_RESCHEDULED` and its required `previous` snapshot. In #44 add `canceledByAdministration: boolean` on cancellation items (false for owner/legacy). No actor identifier, audit reason, employee name or private title is exposed through inbox JSON. Existing confirmation/cancellation ID values are preserved.

HTTP 200 example after a reschedule:

```json
{"items":[{"id":"3f451d4f-f79e-42e7-849e-04344128cce9","bookingId":"1f67f1fc-77ea-414f-abad-31c0820cfddb","type":"BOOKING_RESCHEDULED","createdAt":"2030-01-06T18:00:00.000Z","readAt":null,"roomId":"room-sajama","roomName":"Sajama","roomLocation":"Floor 1","date":"2030-01-09","startTime":"14:00","endTime":"15:00","previous":{"roomId":"room-andes","roomName":"Andes","roomLocation":"Floor 2","date":"2030-01-07","startTime":"10:00","endTime":"11:00"}}],"unreadCount":1}
```

A later `BOOKING_CANCELED` item has its own event/notification UUID, the latest reserved room/time snapshot, and `canceledByAdministration:true` when an administrator canceled on behalf. The original confirmation and reschedule entries remain unchanged. Update the V1 UI's two-event discriminator (`notificationTitle`, personal inbox, dashboard activity summaries and bell), API schemas, examples, database grants and tests together when the new event type/flag ships. Display the old and new schedule on reschedule, and “Canceled by administration” on the owner's cancellation item when applicable. Event insertion and the notification reference are committed with the booking; the email system in #46 can consume the immutable event later.

### Errors and recovery

Use canonical `{ "code": "...", "message": "..." }` for new routes. In #40, intentionally migrate the room collection and availability errors from the V1 Nest exception shape to coded errors in the table; update room clients, Swagger and tests together. In #41, remove fixed weekday/hour validation from the booking parser: a syntactically valid but currently closed interval returns `409 ROOM_CLOSED` (V1 returned `400 INVALID_BOOKING` for fixed-hours violations). Keep `400 INVALID_BOOKING` for malformed inputs and past requests. The V1 POST and DELETE booking success status and shapes remain. Extend authorization-first malformed URI, decode/query and duplicate JSON/body-parser handling in `apps/api/src/app.ts` to all new admin and booking routes and the updated room routes, with each route’s specific capability checks and canonical response. Map errors according to endpoint applicability. Use 400 for invalid shape/format/range, 409 for valid requests contradicted by current domain state. Check authorization before exposing record existence. Each Swagger method must document request examples (including the idempotency header), exact status/body schemas and common/route-specific 4xx and 503 examples.

| Status/code | Example message and applicability |
| --- | --- |
| 400 `INVALID_REQUEST` | “The administration request is invalid.” All admin routes, unknown fields, invalid query/version/token shape, bad metadata, invalid schedule/closure format. |
| 400 `INVALID_ROOM_QUERY` | “Room filters are invalid.” Employee room catalog/date query. |
| 400 `INVALID_BOOKING` | “The booking request is invalid.” Owner history/detail/reschedule and existing create/cancel, invalid range/query/UUID/slot/duration or unchanged reschedule. |
| 401 `AUTHENTICATION_REQUIRED` | “Sign in to continue.” All protected routes. |
| 403 `ADMIN_REQUIRED` | “Administrator access is required.” Admin routes. |
| 403 `INVALID_ORIGIN` | “Invalid request origin.” All mutations and impact previews. |
| 404 `ROOM_NOT_FOUND` | “Room not found.” References to missing room; inactive rooms also absent from employee availability. |
| 404 `CLOSURE_NOT_FOUND` | “Closure not found.” Missing or different-room closure. |
| 404 `BOOKING_NOT_FOUND` | “Booking not found.” Owner foreign or missing booking; admin missing booking. |
| 409 `STALE_ROOM` / `STALE_BOOKING` | “The record has changed. Reload and confirm again.” Version mismatch on applicable versioned commands. |
| 409 `IMPACT_CHANGED` | “The affected reservations have changed. Preview the impact again.” Expired/mismatched impact token on previewed write. |
| 409 `CLOSURE_CONFLICT` | “This closure overlaps an existing closure.” Preview/create/update. |
| 409 `ROOM_INACTIVE` | “This room no longer accepts reservations.” Booking create/reschedule with known inactive destination. |
| 409 `ROOM_CLOSED` | “The requested interval is outside the current room schedule.” Booking create/reschedule. |
| 409 `BOOKING_CONFLICT` | “This room is already booked for the selected time.” Create/reschedule. |
| 409 `BOOKING_STARTED` | “This booking has already started.” Owner cancel/reschedule and admin cancel. |
| 409 `ACTION_UNAVAILABLE` | “This action is unavailable for the current record.” Canceled booking or invalid state transition. |
| 409 `IDEMPOTENCY_CONFLICT` | “The operation key was used for a different request.” New keyed commands. |
| 503 `IDENTITY_UNAVAILABLE` | “Identity verification is unavailable.” All protected routes. |
| 503 `TEMPORARILY_UNAVAILABLE` | “The operation could not be confirmed. Retry using the same reference.” Transient database failure or exhausted transaction retries on reads/writes. |

Examples: `409 {"code":"ROOM_CLOSED","message":"The requested interval is outside the current room schedule."}` after a schedule edit; `409 {"code":"IMPACT_CHANGED","message":"The affected reservations have changed. Preview the impact again."}` when a booking commits after the preview; `404 {"code":"BOOKING_NOT_FOUND","message":"Booking not found."}` for a foreign owner request; `403 {"code":"ADMIN_REQUIRED","message":"Administrator access is required."}` for an employee calling an admin route. No error reveals another employee's booking identifiers, origin configuration, SQL, or provider response. Malformed known routes still authenticate and check the relevant role and origin before disclosing validation errors.

A known 4xx preserves form input and provides its appropriate correction. On 409 conflict or stale record refetch availability and details; never silently resubmit with a new version or key. On uncertain transport/5xx after a keyed write, present the immutable action/target and offer retry with the same payload/key or reload for inspection. On session loss, purge sensitive state and prompt sign-in. On permission loss clear administration immediately and recheck session. In-flight submissions use bounded deadlines and duplicate-submit guards from #38.

## 8. Altiplano interaction design

The [prototype](rooms-preview.html) follows the full-viewport workspace with employee navigation, plus administration-only routes for Rooms, Bookings and Audit. Room details contain metadata and a schedules panel; no separate top-level schedules navigation is required. Use the existing Instrument typography, green/amber/red status treatments, shared dialog and toast components, and full-width desktop workspace. In a narrow viewport use labeled stacked records, visible text controls and one-column forms. Use the current V1 room visuals with a generic icon for new room IDs.

| Screen | Main interactions and states |
| --- | --- |
| Admin rooms (`/admin/rooms`) | Search, active/inactive, location, capacity/amenities, paginated directory; add/edit metadata, detail, disable/reactivate with preview; empty, no matches, loading, retry and access denied. |
| Room schedules (`/admin/rooms/{id}/schedule`) | Weekly opening editor with multiple windows, closed weekdays, add/edit/remove closures, date range and affected-bookings preview; stale and overlap recovery. |
| Employee availability (`/availability`) | Search active rooms and filter capacity/location/amenities, view effective hours and occupied/closed/past/free slots. Book only contiguous eligible intervals. |
| My bookings (`/bookings`) | Upcoming and history status/date/room filters, current room name and snapshots, details with chronological changes, cancel or reschedule future bookings only. Reschedule modal holds original and proposed intervals, refreshes available slots and retains input on failure. |
| Admin booking overview (`/admin/bookings`) | Operational details and employee/room/date/status filters. No title. Confirm on-behalf cancellation with immutable target, reason and recipient notification. |
| Audit (`/admin/audit`) | Paginated event list with area/actor/target/action/outcome/date filters and readable redacted detail view. |

All protected deep links are allowlisted and validated in the sign-in return path. Do not preserve private filters in storage or return URLs. Detail routes are guarded and server-hosted with valid path handling; invalid or unauthorized routes show the normal denied/not-found workspace. Modal forms use labeled fields, validation, focus trap, Escape and return focus, disabled duplicate submission, explicit confirmation of impact and current room/booking version, meaningful success/warning/error toasts based on actual replies, and loading/empty/failed states. Audit remains read-only. Keep V1 employee navigation and dashboards usable by both roles.

## 9. Verification required by linked tickets

| Ticket | Acceptance evidence |
| --- | --- |
| #40 | Fresh and V1 upgrade, unknown metadata preserved, rename keeps old booking/inbox snapshots, matching event FK rejects cross-links, repeat seeds respect overrides, employee filters and inactive-room rules, create vs deactivate race across DB connections, exact Swagger examples and role/DB-grant denials. |
| #41 | Default V1 hours, weekend opening, split windows, 00:00/24:00, gap/closure boundary, malformed/repeated values, same-room closure conflict, across-room independence, impacted preview staleness and token expiry, grandfathered occupancy and transactions, mobile/keyboard flow. |
| #42 | All four derived statuses including exact start/end boundaries and cancellation precedence, inclusive local dates, stable pagination and inactive/renamed rooms; anonymous/foreign denials, no other titles, preserved dashboard and old notifications. |
| #43 | Old/new room locks in consistent order, same-room overlap of own old interval, booking conflict keeps original, simultaneous reschedules/cancel/closure and clock crossing, repeat key/different payload, multiple reschedule events, past snapshot/read state immutable, UI form retention and refresh. |
| #44 | Real employee/admin sessions, disabled target cancellation and race with #37 disable/demotion future-count verification, admin title absence in every response/audit, foreign employee history 404, actor demotion and session expiry, committed audit/event/notification atomicity, replay and no public grants, keyboard/responsive filters and confirmations. |

Run the existing V1 and #37/#38 suites at each stage. Validate database invariants against PostgreSQL with distinct transactions and app instances, not solely mocked API tests. Verify policy and actor checks at the normal HTTP entry points, `room_booking_app` grants on fresh and upgraded volumes, and relevant real Keycloak sessions. Record results and unresolved decisions in each linked issue. The final V2 release must validate the published V1 upgrade path and the complete workflow from new admission through booking, rescheduling, cancellation, historical notifications and administrative audit.
