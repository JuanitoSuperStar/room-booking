# Room availability history and utilization

**Proposed for review** · [History #73](https://github.com/JuanitoSuperStar/room-booking/issues/73) · [Reports #77](https://github.com/JuanitoSuperStar/room-booking/issues/77)

A report should answer how much of a room's opening time was reserved under the policy in effect at the time. The [schedule API](../api/room-schedules.md) returns today's weekly policy, so applying it to earlier dates would change past results. The application measures reservations. Physical attendance is unknown.

## Capture the policy on each change

Append an immutable snapshot keyed by stable room ID and room version. Store the effective instant, room label, active flag, normalized weekly windows and dated closure intervals. Exclude reasons, actor identities and booking data. A full snapshot repeats unchanged closures but lets a reader reconstruct any covered interval without replaying audit entries. Measure storage growth with a room that has many closures before choosing a retention policy.

Use the existing room lock and write transaction. Capture the final state after default hours are initialized on creation, including seeded rooms. For edits and activation changes, capture the new room version. For weekly replacements and closure creation, updates or deletion, capture after the schedule changes and version increment. Capture once per successful version, including renames. A room row update alone can precede default-hour initialization, so verify that the creation path reads the completed schedule.

Take the effective instant from the database clock after acquiring the lock and applying the change. This is the policy decision time. The snapshot becomes visible at commit. Keep timestamp precision, order ties by version and reject a clock regression that would place a new version before its predecessor. Each version applies from its effective instant up to the next one. A closure added today for an earlier date cannot change elapsed availability.

Preserve the [room lifecycle](../api/room-management.md), impact checks and booking overlap rules. Failed history writes roll back the policy, audit and operation receipt together. Previews, rejected commands and receipt replays add no snapshots. Restrict writes to the trusted database routines and deny application roles direct access to the history.

## Establish coverage

Pause writers and back up the V2.0 database. In one migration transaction, record a single database cutoff and baseline every existing room at that instant, including inactive rooms and empty weeks. Verify the captured policies against the live tables and check grants before resuming writes. Repeated migrations and seeds must preserve the cutoff and existing history. New rooms begin at creation. Time before a known creation is outside the room's lifetime.

Treat earlier periods without reliable history as unknown. A service outage alone does not close a physical room. If recovery bypasses capture, record the affected interval as unknown and establish a fresh baseline before accepting writes. Preserve earlier snapshots and gap boundaries, even when the room version is unchanged at recovery. Use a separate coverage record for these boundaries. Never infer past hours from today's schedule.

## Capture a consistent report

A policy writer can set its effective time and pause before commit. A report that reads the old policy during that pause could later give a different answer for the same elapsed period. Use the following lock order for reports and writes.

1. For an all-room report, take a shared catalog guard before enumerating room IDs. Room creation, including seeding, takes the exclusive guard before assigning an effective time. A report for explicitly selected existing IDs needs only those rooms. Reject unknown IDs. Acquire any operation-key lock before the catalog guard.
2. Lock the selected rooms in stable ID order, shared for reports and exclusive for writers. Include both source and destination for moves and every affected room for future series commands. Take these locks before checking booking times or assigning policy timestamps. Apply this rule to creation, employee and administrator cancellations, rescheduling and room policy changes. Lock series and booking records only after room locks. If the discovered room set changes, restart the transaction with the correct set. Never upgrade a shared lock or acquire an earlier room out of order.
3. After all waits, use a **fresh Read Committed statement** to capture the bounded input and a single database observation instant. Read the clock once at full precision after locking. A snapshot taken by the waiting statement could omit the transaction that released the lock. Capture only the applicable policies, coverage and booking intervals. Release locks at transaction end immediately after capture. Aggregate and encode outside the transaction.

A report that waits sees the committed change or the previous state after rollback. A writer that waits must recheck the database clock and eligibility. A later cancellation or move cannot change a booking that has already started. For a fixed elapsed cutoff, a policy effective exactly at that cutoff contributes no earlier time. Future demand remains a forecast and may change.

Limit requests to 366 inclusive days, with a bounded room and input budget. Reject oversized requests and ask for a narrower selection. Bound lock waits and retry transient transaction conflicts at most once with a fresh capture. On timeout, exhausted retries or detected clock regression, fail the operation without returning partial data. Monitor the database clock against a trusted time source and suspend reporting and writes on regression until the clock is safe. A per-version check alone cannot detect a clock that moved behind a prior report observation.

## Calculate utilization

Use inclusive Bolivia dates in America/La_Paz, from local midnight on the first date up to the midnight after the last date. Split intervals at local midnight, policy boundaries, coverage gaps and that instant. Use half-open intervals throughout. Preserve fractional minutes until presentation.

- **Open minutes** come from active weekly windows minus the union of closures. Occupied slots remain in the denominator. A known inactive room or empty week contributes zero.
- **Reserved minutes** intersect those windows with uncanceled booking intervals. Use the current interval of each booking once, including each series occurrence. An individual move counts only at its destination. Count cancellations separately by final scheduled start and room, regardless of the cancellation timestamp.
- **Retained minutes** count the part of an uncanceled reservation outside known openings. A schedule change can leave a valid booking in place. Show these minutes separately from utilization.
- **Past utilization** divides elapsed reserved minutes by elapsed open minutes. Split an ongoing reservation at the observation instant. Show future demand separately under the policy known at observation. Do not count future minutes as past use.

Sum minutes before dividing across rooms or time buckets. Round only the final display. If open minutes are zero, show an unavailable percentage and explain that the room was closed. If coverage is incomplete, label known totals, identify missing intervals and withhold the affected percentage, including combined rates. A complete open period with no reservations has zero utilization.

## Access and export

For #77, require a dedicated reporting permission for office administrators on the server for both the view and CSV. Check the current session and permission on every request, including export. Ordinary employees and administrators without the permission receive no report data. Keep raw snapshots and booking rows internal.

Group by stable room ID across renames. Include inactive rooms and display the latest label as of observation. Provide room and period filters, weekday and time breakdowns, and aggregate totals. Exclude names of employees, IDs of employees and bookings, titles, contact information and reasons. Encode CSV fields safely, including room labels that could be interpreted as spreadsheet formulas.

Generate screen and CSV from the same authorized aggregate result, with matching filters, observation instant, coverage and rounding. Export the displayed result rather than recomputing against newer data. If that result expires, refresh both views together.

## Acceptance examples

| Scenario | Expected result |
| --- | --- |
| Maintenance | Ten opening hours less two hours of maintenance leave 480 open minutes. Six reserved hours within those windows give 360 minutes and 75% utilization. A retained half-hour outside them adds 30 separate minutes. |
| Midday edit | A room opens at 08:00 and closes at 18:00. At noon an edit replaces the day's hours with 14:00–18:00. The elapsed four hours survive. The day totals eight open hours. |
| Coverage | A noon migration leaves the morning unknown. Show known afternoon totals and withhold the daily percentage. An entirely closed covered day has zero open minutes and an unavailable rate. |
| Aggregation | A room with 60 of 60 minutes reserved and another with 60 of 180 yield 120 of 240, or 50%. A rename preserves one room group. |
| Changes | Move a reservation, cancel another, deactivate and reactivate the room. Verify the destination, cancellation count and retained minutes against the [booking history rules](../api/booking-history.md). |
| Concurrent writes | Race two edits at the same version and a booking against a closure. Verify one snapshot per committed policy version, fresh impact checks and a valid serial outcome. Inject a history failure and retry a lost response. Verify complete rollback and no duplicates. |
| Pending policy | Pause a closure after assigning its effective time but before commit. A report for that room waits. Verify the new policy after commit and the old one after rollback. Repeat with the same elapsed cutoff and compare exact totals. |
| Booking boundary | Pause a cancellation or move just before the start. A report waits and sees the final outcome. Reverse the order and verify a writer delayed past the start rejects the change. Check both rooms for a move. |
| Catalog and scope | Pause creation or seeding before commit. An all-room report waits and includes the committed room once or excludes a rolled-back room. A report for another existing room proceeds independently. Verify disjoint room writes can proceed during a selected-room capture. |
| Precision and recovery | Test changes at the cutoff and one microsecond on either side. Verify no double counting, bounded retries and no partial output on timeout or clock regression. Compare repeated elapsed totals separately from future demand. |
| Upgrade and access | Upgrade an existing V2.0 volume, repeat migration and seed, and verify the original cutoff. Check a recovery gap, restricted grants, denied report and CSV requests, and matching authorized totals with no personal data. |

Before implementation, agree on full snapshots, the effective-time boundary, withholding incomplete rates, cancellation attribution and the reporting permission. #73 owns capture and coverage. #77 owns the report and export.
