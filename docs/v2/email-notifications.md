# Booking email and reminder preferences

Proposal for [#46](https://github.com/JuanitoSuperStar/room-booking/issues/46). Review the defaults, delivery policy and examples before implementing [#47](https://github.com/JuanitoSuperStar/room-booking/issues/47) and [#48](https://github.com/JuanitoSuperStar/room-booking/issues/48).

## Employee experience

The booking owner is the sole recipient, including when an administrator cancels a reservation. The [personal inbox](../api/notifications.md) remains the record of committed changes. Opening an email leaves unread counts and first-read times intact. A failed reservation, a replay or a repeated cancellation creates no additional mail.

Proposed defaults for new and existing employees are confirmation, cancellation and reschedule emails on, with reminders off and 30 minutes selected. Each switch is independent. This keeps changes visible without introducing unsolicited reminders. Employees can choose 15, 30 or 60 minutes before the start. All dates and intervals use `America/La_Paz`. Store instants in UTC and calculate deadlines from the database clock.

Use plain text, a fixed subject and a link to the configured public application origin followed by `/notifications`. The existing sign-in flow returns to the personal inbox. Include no booking identifiers, access tokens, tracking links, titles, locations, cancellation reasons, employee names or actor details. Keep room names and times out of the subject. Render the immutable event snapshots, including both dates on a move. Use a full date and the 24-hour clock, including 24:00 for a midnight end.

| Subject | Example message before the inbox link |
| --- | --- |
| Booking confirmed | Andes, 4 January 2027, 10:00–10:30 (Bolivia time). |
| Booking canceled | Andes, 4 January 2027, 10:00–10:30 (Bolivia time). Canceled by administration. |
| Booking rescheduled | Previous booking in Andes, 4 January 2027, 10:00–10:30. New booking in Altiplano, 5 January 2027, 11:00–11:30 (Bolivia time). |
| Upcoming booking | Altiplano, 5 January 2027, 11:00–11:30 (Bolivia time). |

For an employee cancellation omit the administration sentence. Reminders use the current confirmed revision. Each message ends with “Open your notifications” and the authenticated link.

## Eligibility and address changes

Follow the [approved identity rules](administrator-access.md#user-lifecycle). Use the stable employee ID and its configured issuer and subject. Each successful verified sign-in establishes a binding to the normalized address using a keyed digest and a monotonically increasing recipient revision. Keep the digest server-side. Never use the session token, a username or a stored destination as the delivery address.

Capture the current recipient revision with each job. A missing binding suppresses the job. Invalidate the revision when an address changes, an account is disabled or an unresolved management operation blocks the employee. A pending change pauses dispatch. A confirmed invalidation supersedes all older jobs even if the original address is restored. Re-enabling or verifying a replacement requires a successful sign-in before new mail is eligible. Retain preferences and the inbox. Never redirect queued messages to a replacement address.

Before every attempt, use a read-only Keycloak lookup by issuer and subject with the session reader's restricted profile and role permissions. No active browser session is required. Require an enabled human with direct employee membership, supported roles, completed setup, no outstanding required actions, a verified address and no local block or pending reverification. Match the live address digest and the job's recipient revision. Reject missing, malformed, unverified and changed addresses. Defer unavailable or incomplete provider reads within the retry budget. Keep the address only in memory for the attempt.

External identity edits can race delivery. Require operator reconciliation of out-of-band changes before restoring access. A live mismatch invalidates the binding. The final authorization check defines the dispatch boundary. An already authorized SMTP attempt may finish after a preference or identity change. Explain this limit in the settings screen.

## Delivery and recovery

In the booking transaction, create a durable delivery record for each eligible event and channel. Use a unique event and channel pair. Record the owner, event reference, recipient revision, due time and delivery state. Skip disabled categories at creation. Keep the booking, event, inbox and delivery record atomic so a rollback leaves no mail. Mail transport and identity calls happen outside the booking transaction. A database failure writing the delivery record rolls back the transaction. An SMTP outage leaves the booking committed.

Use a separate worker and short PostgreSQL transactions. Claim due records with exclusive row locks, a lease and a unique claim token. Process event messages in commit order per booking using the booking revision. An earlier pending event delays later event mail for that booking only. An unresolved send pauses later mail for that booking until reconciliation or expiry. Reminders use their own deadline.

After the provider read, lock and recheck the owner, current preferences, job token and, for reminders, the booking revision. Use the same lock order as booking and management writes. Recheck the current due time and expiry at this transition. If the due time moved into the future, release the claim and wait for the new time. Suppress stale or disabled work. Commit a transition to sending before contacting SMTP. An expired pre-send claim can be reclaimed. A worker that lost its token must stop. Never reclaim a sending record for automatic retransmission.

| Outcome | Action |
| --- | --- |
| Relay accepts the message | Record acceptance once. Acceptance confirms handoff to the relay. |
| Temporary provider failure or definite rejection before acceptance | Retry after 1, 5 and 15 minutes, up to four attempts including the first. Check eligibility again each time. |
| Permanent rejection or exhausted budget | Record failure and stop. |
| Connection lost after submission, uncertain response or crash during sending | Hold for operator review. Reconcile with the relay using a stable opaque message ID. Retry only with evidence of non-acceptance, a stopped prior sender and a fresh eligibility check. |

Expire event mail 24 hours after the event and reminders at booking start. Never begin a retry after expiry. A message ID helps reconciliation but cannot guarantee exactly-once delivery through SMTP. Retain the deduplication record with the event and keep sanitized attempt evidence for 30 days. Record only opaque job ID, category, timestamps, attempt number, state and safe outcome code. Operators can inspect these records and aggregate counts. Exclude addresses, names, titles, booking details, credentials, message bodies and raw provider responses from logs and audit. Administrators receive no individual delivery or preference view.

## Reminder scheduling

In #48, create at most one reminder per booking revision when reminders are enabled. A move supersedes the old reminder and schedules the replacement in the same transaction. Cancellation by either actor suppresses pending reminders. At dispatch verify the reservation is still confirmed, the revision matches and the start is in the future. Turning a category off suppresses its queued work in the same transaction as the preference update. Turning it back on only affects new events and eligible future reminders.

When an employee enables reminders or changes the lead time, reconcile only their future confirmed reservations. Bind each new booking revision to the recipient revision current at confirmation or rescheduling. A preference change cannot rebind it. If an address changes, only a new booking or a new reschedule after verification and sign-in can generate a reminder for that address. For pre-upgrade reservations, allow a first binding only on explicit reminder opt-in after activation. Use the new due time for unsent reminders. If the due time has already passed, skip that occurrence. If a reminder was already sent, changing preferences cannot produce a second one for the same revision. A newly moved reservation may receive a reminder for its new revision. A late worker may send a scheduled reminder before the start, using the actual interval in the message. Never authorize dispatch at or after the start.

For a booking at 11:00 with a 30-minute lead, the due time is 10:30. Moving it to 13:00 at 10:29 replaces that job with one due at 12:30. Canceling it at 12:29 suppresses the replacement. A booking made at 10:45 for 11:00 has no reminder at this setting. If a worker claims an 11:00 booking at 10:00 with a 60-minute lead and the employee changes it to 15 minutes during the identity lookup, the worker must wait until 10:45.

## Preferences contract and Altiplano screen

In #47, read defaults and enforce eligibility for event email. In #48, expose `GET /api/notifications/preferences` and `PUT /api/notifications/preferences` with Swagger examples. The protected session determines ownership for both. Require a verified application session, exact Origin for writes, JSON and private no-store responses. Reject employee IDs, recipient fields, unknown keys, queries and partial updates. Keep the preferences route distinct from notification ID routes.

A successful read returns HTTP 200 with the complete settings and a version. The same shape is the full replacement body for a save.

```json
{
  "version": 1,
  "confirmation": true,
  "cancellation": true,
  "reschedule": true,
  "reminder": false,
  "reminderMinutes": 30
}
```

Require booleans, a positive integer version and a lead time from the supported choices even when reminders are off. Return HTTP 200 with the saved settings and incremented version on change. A no-op returns the current version. An identical retry with the previous version and the current values returns the current version without scheduling again. A conflicting stale version returns 409 `STALE_PREFERENCES`. Return 400 `INVALID_PREFERENCES` for invalid input, 401 for an invalid session, 403 for an invalid origin and 503 `IDENTITY_UNAVAILABLE` for temporary identity verification failures. Reuse the [notification error envelope](../api/notifications.md#error-responses).

Add “Email preferences” to the Altiplano inbox. Open an accessible dialog on desktop and a full-height panel on small screens. Group the three event switches and the reminder switch with a labeled lead-time selector. Explain the verified-address requirement, office time and pending-send limit. Keep inbox controls separate. Support keyboard navigation, visible focus, Escape, return focus and announced save results. Disable saving while loading or submitting. Preserve edits on failure. On conflict show the latest settings and require review before saving. After a lost response, reload and compare before retrying. Never display another account's preferences or retain a draft across sign-out.

## Transport and rollout

Use a dedicated application SMTP sender with authenticated TLS, certificate verification, bounded timeouts and a fixed sender address. Configure host, port, TLS mode, sender and credentials server-side through deployment secrets. Keep these separate from Keycloak setup and reset email. Use a disabled delivery mode until configuration and migration checks pass. Avoid a production fallback to a development relay.

Use the existing Mailpit service in full Compose at `mailpit:1025`. For infrastructure-only development, publish SMTP on loopback for the host worker and keep the inbox on loopback port 8025. Use a separate sender for booking tests, disposable accounts and an isolated stack. Never use production addresses or credentials in local capture. Verify that disabling booking mail leaves Keycloak credential delivery available.

Apply additive migrations with workers paused. Preserve the [existing inbox and read state](../api/notifications.md#persistence-and-retention). Establish the activation boundary while booking writes are paused and initialize defaults without creating jobs for historical events or existing reservations. Only new committed events and explicit future reminder opt-ins can schedule mail after activation. Verify an empty queue before enabling delivery. A later cancellation or reschedule of an older reservation is a new event. Repeat migration and startup without moving the boundary or duplicating jobs.

## Acceptance evidence

- On fresh and upgraded V1 stacks, verify zero retroactive mail, unchanged read timestamps, one message per new event and no mail on rollback or replay. Verify the resulting inbox even when SMTP is unavailable.
- With two employees and an administrator, verify owner isolation, exact snapshot content, direct links after sign-in, private settings and administrative cancellation without reason disclosure.
- Exercise missing and unverified addresses, pending setup, disablement, address replacement and restoration, provider outages and successful reverification. Verify old jobs never reach a replacement mailbox, even after a lead-time change following reverification. Verify that a subsequent reschedule uses the new binding.
- Race two workers, lease expiry, stale claims, restart before submission and a lost relay acknowledgment. Verify bounded retries, hold and reconciliation, no blind resend and sanitized evidence.
- Test both sides of each reminder boundary with a controlled clock. Race preference saves, moves and cancellations with dispatch. Verify one reminder per revision and no dispatch after start.
- Exercise keyboard and narrow-screen settings, failed reads, stale saves and lost responses. Verify both Compose modes with Mailpit and confirm that credential mail remains independent.
