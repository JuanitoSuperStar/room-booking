# Recurring bookings and private calendar exports

**Proposed for review** · [V2.1 roadmap #70](https://github.com/JuanitoSuperStar/room-booking/issues/70) · [Design #71](https://github.com/JuanitoSuperStar/room-booking/issues/71)

The employee chooses which dates to reserve. Room Booking remains authoritative for every occurrence. A download is a snapshot for manual import. Provider accounts, automatic synchronization and editing an entire pattern are outside this proposal.

## A weekly series

Use the [booking rules](../api/create-booking.md) for a single room, one local start on the half-hour grid and a duration of 30, 60 or 90 minutes. Generate dates by adding seven calendar days in America/La_Paz from the first date through the inclusive end date. Require a future first start and an end date on or after the first date. Reject more than 12 candidates before exclusions. A single selected occurrence is valid.

Store a series with an opaque ID, owner, original room and room label, first date, end date, local start, duration, optional private title and revision. Keep the original candidate starts and explicit omissions. Each accepted start links to one ordinary booking. Enforce unique original starts within the series, unique booking membership and matching ownership. Keep the original start immutable even when the booking moves. Excluded dates have no booking, history entry or reminder.

The ordinary booking remains authoritative for current room, interval, status and version. Existing [history and rescheduling](../api/booking-history.md) continue to work. Add optional series ID and original start to owner details. Keep [administrative projections](../api/admin-bookings.md) free of private titles and contact data.

## Preview and confirmation

All proposed routes require a verified session. Derive the owner from that session. Require exact application Origin and JSON for writes. Return private, uncached responses. Unknown and foreign resources return the same 404, even for administrators. Reject unexpected fields and invalid dates or durations with 400. Use 401 for expired sessions, 403 for invalid origins and 503 for unavailable identity or storage.

**Preview** · Send a pattern to `POST /api/booking-series/preview`.

```json
{
  "roomId": "room-andes",
  "firstDate": "2030-01-07",
  "endDate": "2030-02-11",
  "startTime": "10:00",
  "durationMinutes": 60,
  "title": "Team planning"
}
```

Return 200 with every date, its status and an opaque reference valid for five minutes. The example assumes a holiday on January 14 and a conflicting booking on January 28.

```json
{
  "previewId": "3c0ef6bf-72c4-46b3-8dc3-0a90f9a33601",
  "expiresAt": "2030-01-02T14:05:00Z",
  "dates": [
    {"date": "2030-01-07", "status": "available"},
    {"date": "2030-01-14", "status": "closed"},
    {"date": "2030-01-21", "status": "available"},
    {"date": "2030-01-28", "status": "occupied"},
    {"date": "2030-02-04", "status": "available"},
    {"date": "2030-02-11", "status": "available"}
  ]
}
```

Bind the reference to the owner, normalized pattern, room version, candidate set and preview results. Store the private pattern server-side with a short retention period. A preview holds no inventory. Describe closures and conflicts without exposing another employee or meeting. An inactive room prevents confirmation.

**Confirm** · Send `POST /api/booking-series` with an `Idempotency-Key` UUID and explicit exclusions.

```json
{
  "previewId": "3c0ef6bf-72c4-46b3-8dc3-0a90f9a33601",
  "excludedDates": ["2030-01-14", "2030-01-28"]
}
```

Reject duplicate or out-of-range dates and empty selections. Require explicit exclusion of each unavailable date. Return 201 with the series ID, revision, excluded dates and each created booking ID and original date. The example creates four bookings.

Authenticate and check the operation receipt before evaluating preview expiry. Scope keys to the owner and bind them to the operation and canonical payload. Serialize concurrent uses of the same key. Replay the original success for an identical retry, even after expiry. Return 409 `IDEMPOTENCY_CONFLICT` for a changed request. For an uncertain result, retry the exact request with its original key. Use a new key for a revised choice.

Under the same room lock as [schedule changes](../api/room-schedules.md), check expiry, room version, active status, database time, effective windows and overlaps for every chosen interval. Retain the database overlap constraint. Commit the series, all bookings, history events, notification intent and receipt together. A failed check or constraint rolls back everything. Return 409 `PREVIEW_CHANGED` with affected dates and current reasons, or `PREVIEW_EXPIRED` for expiry. If another employee takes February 4, the request creates zero bookings. Require a fresh preview and explicit confirmation.

### Confirmation rollout

The confirmation endpoint defaults to 503. Use `BOOKING_SERIES_ENABLED=true` only in isolated verification until series lifecycle operations and deployment checks are complete. Preview remains available. Apply migrations through 0022 and refresh runtime grants before verification. The group record stores the original confirmation time, dates, count, linked event versions and eligible recipient revision. Individual reminders still use the existing delivery queue.

Expired and consumed previews retain only an opaque ID, owner and expiration for up to 24 hours after expiry. During that window the owner receives `PREVIEW_EXPIRED` for a new operation. Unknown, foreign and older references return the same 404. Scheduled cleanup removes obsolete markers. Successful receipts remain replayable independently of preview retention.

### Preview to delivery

```mermaid
flowchart TD
  A[Verify session, origin and weekly pattern] --> B[Lock room for shared read]
  B --> C[Check calendar windows and overlaps]
  C --> D[Return five-minute preview without holding inventory]
  D --> E[Choose exclusions and submit operation key]
  E --> Auth{Verified session and origin?}
  Auth -->|No| Denied[Reject before reading receipts]
  Auth -->|Yes| F{Owner operation receipt}
  F -->|Identical retry| G[Return original receipt]
  F -->|Changed request| H[409 idempotency conflict]
  F -->|New operation| I[Lock preview and room for confirmation]
  I --> J{Preview valid and every selected interval available?}
  J -->|Expired or changed| K[Rollback and request fresh preview]
  J -->|Yes| L[Write series, omissions, bookings and member events]
  L --> M[Store one inbox summary and link every member]
  M --> N[Queue eligible group email and independent reminders]
  N --> O{Commit all changes and receipt}
  O -->|Failure| P[Rollback all writes]
  O -->|Success| G
  G -->|Response lost| E
  O -->|Success| Q[Owner inbox and individual read actions]
  O -->|Success| R[Claim eligible email with original deadline]
  O -->|Success| S[Check each reminder against its current booking]
  S -->|Changed or late| T[Suppress changed or late reminders]
  S -->|Still eligible| U[Verify recipient and preferences]
  R --> U
  U -->|Ineligible| V[Suppress delivery]
  U -->|Eligible| W[Send through SMTP]
  W -->|Accepted| X[Record acceptance]
  W -->|Definite transient failure| Y[Retry with fresh eligibility within budget]
  Y -->|Within budget and deadline| R
  W -->|Ambiguous| Z[Quarantine and reconcile relay evidence]
  Z -->|Confirmed accepted| X
  Z -->|Confirmed non-acceptance| Y
  Y -->|Deadline or budget reached| AA[End delivery without another send]
```

Session failures return 401, invalid input returns 400 and a foreign preview returns 404. A lost response requires the identical key and payload. A changed preview requires fresh choices and a new key. No SMTP call occurs inside the booking transaction.

### Grouped confirmation in 0021

The owner receives one `SERIES_CONFIRMED` inbox entry with the original room label, office time, count and selected dates. Reading one summary or marking all read changes only the owner's inbox. The summary excludes titles, recipient data and omissions. Each selected occurrence retains its own history and reminder binding.

The earliest original booking event anchors one email job. Links to the other member events block later changes on every affected booking until the confirmation reaches a terminal state or its original deadline. Reminders bypass that dependency. The worker validates the current recipient revision and preferences before delivery. An ambiguous send remains quarantined until relay evidence permits operator reconciliation.

Migration 0021 preserves group records and links from 0020. It queues only stored eligible intents, using the original creation time. Old intents outside their 24-hour window expire. Changed recipient bindings and disabled confirmations suppress delivery. For 0020 groups, any explicit preference row also suppresses delivery because that release kept no consent history. This prevents an opt-out followed by an opt-in from reviving an old intent. The inbox remains available. Default preferences without a row retain eligible intents. New 0021 groups use current preferences at confirmation and dispatch. The unique anchor prevents a second job for the same group. Existing standalone jobs and their history are preserved.

Keep confirmation disabled during rollout. Pause writers and workers, upgrade the database, refresh grants and deploy compatible API, web and mail readers together. Run the PostgreSQL delivery suite with the worker stopped, then restart the worker and verify the isolated Keycloak and Mailpit flow with `BOOKING_SERIES_ENABLED=true` in the API and test environment. The live test verifies one owner message after replay and no omitted dates or private title. Migration 0022 adds individual exceptions and grouped cancellation. Verify the ordering and recovery cases below before release. Calendar export and the employee series workspace remain separate work.

## Exceptions and cancellation

Use the existing individual move and [cancellation](../api/manage-bookings.md) endpoints. Keep the booking ID, original start and series membership. A move can change room, time or duration. An administrator can cancel an individual upcoming booking under existing permissions. Each successful mutation increments the series revision once. A schedule change retains confirmed bookings under V2 rules.

`GET /api/booking-series/{id}` returns the owner’s pattern, revision and dated entries with original starts, current booking details or exclusion status. Read the series and members from one consistent snapshot.

`POST /api/booking-series/{id}/cancel-preview` accepts an empty JSON object. Return 200 with a five-minute preview reference, expiry, revision and the exact future targets, including IDs, current intervals and versions. Include moved bookings by their current start. Exclude canceled, started and historical entries. If none qualify, return 409 `ACTION_UNAVAILABLE`.

`POST /api/booking-series/{id}/cancel` accepts the preview reference and an idempotency key under the same replay rules as creation.

```json
{"previewId": "4aebe1c0-a049-43c8-8199-d8ee7dabc305"}
```

Recheck owner, revision, versions and the complete target set against the database clock. Return 409 `PREVIEW_CHANGED` if a member moved, started or was canceled since preview. Require another review. On success return 200 with the new revision and canceled IDs. Apply every cancellation and its effects in one transaction.

Use a common lock order for ordinary, bulk and administrative writes. After any operation-key lock, lock affected rooms in stable ID order, then the series and member bookings in stable ID order. Recheck the discovered room set after locking. If membership or destination changed, restart with the correct set or return a conflict. Never acquire a newly discovered room out of order. Preserve schedule impact checks and retry transient transaction failures without duplicating effects.

### Cancellation in 0022

The owner detail response contains the original pattern, original room label, revision and entries ordered by original start. Each entry includes the original instant and date, an exclusion flag and the current booking or null for an omission. A move or individual cancellation updates the series revision once. A retry does not increment it again.

Cancellation previews are private to the series. The preview target list includes each current booking ID, version, room and UTC interval. The five-minute clock starts when the preview is stored. Expired or consumed previews retain their series scope but discard target details. Cleanup removes the remaining marker after 24 hours. A cancellation preview cannot confirm a new series or cancel another one. Foreign and unknown resources return 404. A stale target or revision returns `PREVIEW_CHANGED`. A matching successful receipt remains replayable after cleanup.

The grouped cancellation summary contains the affected current intervals, not the original dates of moved bookings. It suppresses each individual cancellation email and inbox entry while retaining member history. The worker checks preceding email jobs across every member, including the original confirmation and individual changes. The cancellation's 24-hour deadline starts at the original operation, independent of other jobs.

```mermaid
flowchart TD
  A[Read owned series] --> B[Preview uncanceled future bookings]
  B --> C[Submit preview and operation key]
  C --> D{Owner receipt}
  D -->|Exact retry| E[Return saved canceled IDs and revision]
  D -->|Different payload| F[Reject key conflict]
  D -->|New operation| G[Lock preview, ordered rooms, series and members]
  G --> H{Expiry, revision and targets still valid?}
  H -->|No| I[Rollback and request fresh preview]
  H -->|Yes| J[Cancel all targets and append member events]
  J --> K[Suppress reminders and group inbox and eligible email]
  K --> L[Advance revision once and commit receipt]
  L --> E
  L --> M{Earlier member email within its deadline?}
  M -->|Yes| N[Wait without extending cancellation deadline]
  N --> M
  M -->|No| O[Recheck eligibility and send in order]
  N -->|Cancellation expired| P[Expire unsent group]
```

For isolated validation, enable series writes only in the test API and runner. Run the database tests with delivery stopped. Restart delivery in Mailpit mode and run the grouped cancellation live test. It holds the moved member's job, confirms cancellation while that job is pending and verifies delivery order after release. Separately verify a real SMTP outage, uncertain delivery and recovery before enabling production writes.

## Notifications and delivery

Keep an immutable history event for every affected booking. For creation and bulk cancellation, record one owner inbox summary and at most one eligible email intent per operation. Link member events to the summary and suppress their individual confirmation or cancellation deliveries. Show the affected dates and count. Keep individual changes and reminders per occurrence.

Apply [email preferences](../api/notifications.md#email-preferences) and [worker safeguards](../booking-email.md) to grouped messages. Check the current eligible recipient at delivery. Preserve existing retry, opt-out and uncertain-delivery handling. Never wait for SMTP to commit a booking.

Link each grouped job to every affected booking and its event version. Before claiming an event email, check all earlier versions for each linked booking, including earlier grouped jobs. A group confirmation therefore precedes changes to any member. A grouped cancellation waits if even one affected booking has an earlier pending, claimed, sending or uncertain event email within its 24-hour delivery window. Unaffected bookings do not block it.

Accepted, failed, suppressed and expired jobs release the dependency. An unresolved uncertain job blocks only until its original deadline. Preserve its state for operator reconciliation and never retry it automatically. A confirmed non-acceptance permits retry only within the remaining budget and deadline after a fresh eligibility check. Waiting never extends the cancellation’s own 24-hour window. Expire it without sending if that window closes. Reminders bypass event ordering and still expire at the individual booking start.

Schedule opted-in reminders separately at the existing 15, 30 or 60 minute lead. A move replaces the previous reminder and cancellation suppresses it. Keep reminder eligibility independent from the grouped confirmation. Deduplicate by operation for summaries and by booking and event for individual deliveries.

## Private iCalendar download

Use `GET /api/bookings/{id}/calendar.ics` for one occurrence and `GET /api/booking-series/{id}/calendar.ics` for a series. Accept only an optional `includeTitle=true` flag, defaulting to false. Verify ownership before reading the snapshot. Return 200 with `Content-Type: text/calendar; charset=utf-8`, `Cache-Control: private, no-store` and an attachment with a fixed filename. Return 409 `ACTION_UNAVAILABLE` for a canceled single booking or an entirely canceled series.

Use “Room booking” as the default summary. Include the room label and interval. Include the private title only after explicit opt-in for this download. Exclude employee identifiers, contact data, internal notes and attendee invitations. Avoid logging calendar contents. Use [RFC 5545](https://www.rfc-editor.org/rfc/rfc5545.html) text escaping, CRLF endings and line folding at 75 octets without splitting UTF-8 characters.

Use stable opaque UIDs in separate namespaces for standalone bookings and series. Derive them from persistent identifiers without exposing employee or booking IDs. Keep the same UID across moves and title choices. Use booking version for standalone sequence and series revision for all components of a series. Emit UTC timestamps, exclusive ends and a UTC generation timestamp. Convert from Bolivia local time using the applicable time zone rules.

For a series, use the original first start and the full weekly count before exclusions, subject to the Google Calendar exception below. Mark excluded and canceled original starts with EXDATE, including the first when applicable. For an active move, use a separate event with the same UID and the original start as RECURRENCE-ID. Use the actual destination interval and room. A later cancellation removes the override and excludes the original start.

Google Calendar can restore a canceled final occurrence when a series contains a moved occurrence. For a series with an active move, end the weekly count at the last original position with a noncanceled booking, including any earlier gaps. Keep every exclusion and cancellation in EXDATE, even beyond that count. A move beyond the original range still uses its original position for the count. Series without moves retain the full count.

The example below moves January 21 to January 22 at 14:00 in Sajama. A fresh import should show four events, with no January 21 entry.

```ics
BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Room Booking//V2.1//EN
BEGIN:VEVENT
UID:7e0406ba-5226-4753-a73f-1c2921c2ca48
SEQUENCE:2
DTSTAMP:20300102T150000Z
DTSTART:20300107T140000Z
DTEND:20300107T150000Z
RRULE:FREQ=WEEKLY;COUNT=6
EXDATE:20300114T140000Z,20300128T140000Z
SUMMARY:Room booking
LOCATION:Andes
END:VEVENT
BEGIN:VEVENT
UID:7e0406ba-5226-4753-a73f-1c2921c2ca48
SEQUENCE:2
DTSTAMP:20300102T150000Z
RECURRENCE-ID:20300121T140000Z
DTSTART:20300122T180000Z
DTEND:20300122T190000Z
SUMMARY:Room booking
LOCATION:Sajama
END:VEVENT
END:VCALENDAR
```

## Workspace and recovery

Offer weekly repetition in the booking dialog. On desktop show a dated list beside the pattern. On mobile use a single column with a visible selected count and a review action. Label every exclusion by date and reason. Disable confirmation until all conflicts have been explicitly excluded and at least one date remains. Announce changes to the count and return keyboard focus to the first changed date after a conflict.

Keep the draft and exclusions while refreshing an expired preview. Require renewed consent for changed dates. During an uncertain write, offer retry with the original request and a link to personal bookings. Keep the pending request in the authenticated workspace and clear it on identity change. After a reload, check personal bookings before starting another series.

Show series membership in upcoming bookings and history. Distinguish “Cancel this booking” from “Cancel remaining bookings” and show the exact target dates before the latter. In details, offer single or series download with the title option unchecked. Place this warning beside the option. “If you import a booking with its private title, that title may remain visible in your calendar even after you import a version with a generic title. Remove the earlier entry from your calendar to hide it.” Explain that imports may require manual removal after a change and that importing both scopes can create duplicates.

## Migration and acceptance

Pause writes and delivery workers for migration. Add series, membership, preview and receipt storage plus grouped notification support. Preserve existing bookings, read state and pending delivery jobs. Leave legacy bookings standalone. Generate no retroactive notifications. Verify restricted runtime grants before resuming workers. Deploy compatible readers before enabling writes.

Before enabling series, rollback can disable the new routes and retain additive storage. After series writes, keep compatible readers and workers, disable new series creation and use a forward fix. Preserve committed bookings and delivery state. Never drop membership or replay a restored queue without reconciling delivery evidence.

| Check | Expected result |
| --- | --- |
| Weekly bounds | An inclusive final Monday appears once. A 13th candidate fails even if excluded. Invalid grid times and durations fail. |
| Concurrent booking and closure | Race confirmation against a competing booking and against a closure in PostgreSQL. Only a valid serial outcome commits. A failed series leaves zero members, events or jobs. |
| Retry and stale preview | Lose the response after commit, then retry after expiry. Receive the same receipt. A changed payload fails. A stale bulk preview after an administrator cancels one member leaves all others intact. |
| Ownership | An unrelated employee or administrator cannot read, cancel or export another owner’s series. Administrative individual cancellation still works. |
| Delivery | With Keycloak and Mailpit, verify grouped messages, individual reminders, opt-outs, address changes, retry and cancellation during an outage. Check per-booking history and a single summary per bulk action. |
| Calendar | Import into fresh Google Calendar and Outlook calendars. Verify the example, a canceled first date, a moved exception crossing UTC midnight and a canceled move. Check both local and remote time zones, Unicode and escaped punctuation. For both single bookings and series, import the private title first and then the generic version into the same calendar. Repeat in reverse order in a separate fresh calendar. Test both orders in each client with unchanged UID and sequence. Record visible titles and duplicate entries after each import. |
| Delivery order | Hold a reschedule email for one member during an SMTP outage, then cancel all remaining bookings. Verify the cancellation commits immediately and its grouped email waits. Restore SMTP before expiry and verify one reschedule followed by one cancellation. Repeat with an uncertain send. Verify no automatic replay, release after confirmed acceptance or the earlier deadline, and no cancellation email after its own expiry. Check that an unrelated reminder retains its original deadline. |
| Upgrade and browser | Upgrade a V2.0 fixture with existing bookings and queued mail. Verify standalone exports, unchanged history and no new deliveries. Exercise keyboard and touch flows, error recovery and title opt-in on desktop and mobile. |

The design requires independent review of authorization, concurrent writes and calendar exceptions, followed by product approval. Implementation and live import evidence belong to #72, #74, #75 and #76.
