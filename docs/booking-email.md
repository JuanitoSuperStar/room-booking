# Booking email operations

The separate worker delivers confirmation, reschedule, cancellation and reminder messages from immutable booking snapshots. Each job represents one owner and one event. See the [approved design](v2/email-notifications.md) and [inbox contract](api/notifications.md). Event email defaults are on. Reminders require explicit opt-in and use the selected 15, 30 or 60 minute lead.

## Activate delivery

Pause booking writes and workers during the upgrade. Apply the database migrations and runtime grants, including the separate `room_booking_mail` role. Ensure the queue is empty on a first install or V1 upgrade. Migration 0013 invalidates bindings from 0012 because they lack the verified client UUID. An employee's next verified sign-in creates a new binding. Existing jobs associated with the old binding are suppressed.

Run the worker as a separate process with `node apps/api/dist/mail/main.js`. It needs the same `APP_ORIGIN`, `KEYCLOAK_ISSUER`, `KEYCLOAK_SESSION_READER_SECRET` and `SESSION_SECRET` as the API. Set `KEYCLOAK_BACKCHANNEL_ORIGIN` when needed. Use the restricted session reader and a trusted TLS connection to Keycloak in production. The worker verifies the configured issuer, subject, bound client UUID, direct and effective application roles, verified email and required actions. No browser session is needed.

Use `MAIL_DATABASE_URL` with a dedicated `room_booking_mail` account or set the equivalent PostgreSQL connection settings. Provision `MAIL_DB_PASSWORD` for the database setup job. Use separate deployment secrets and an encrypted database connection. The worker needs permission to execute only the three mail functions. Keep the API and database owner credentials out of the worker.

| Setting | Production |
| --- | --- |
| `BOOKING_MAIL_MODE` | `smtp` to enable, `disabled` to pause. Outside development the default is disabled. |
| `BOOKING_SMTP_HOST`, `BOOKING_SMTP_PORT` | Authenticated SMTP relay host and port |
| `BOOKING_SMTP_TLS` | `implicit` for TLS on connection or `starttls` for mandatory STARTTLS. Verify the relay certificate. |
| `BOOKING_SMTP_FROM` | Fixed verified sender address |
| `BOOKING_SMTP_USER`, `BOOKING_SMTP_PASSWORD` | Dedicated SMTP credentials from the deployment secret store |

Keep transport credentials out of source control and logs. Configure Keycloak's credential transport separately. Local Compose and the host development script use `mailpit` mode for test addresses only. The worker uses a fixed local relay and never falls back to Mailpit on a production connection failure.

## Reminder scheduling

A reminder uses the owner and verified recipient revision captured at booking creation or rescheduling. Migration 0015 preserves the original binding for prior event jobs without queuing mail. An old reservation without a recorded binding can be bound on the first explicit opt-in while still eligible. An address change, disablement or missing binding on a newly created booking prevents a reminder for that revision. Only a new booking or a reschedule can establish a new recipient.

The queue holds at most one reminder per booking revision. A move replaces the old reminder and either cancellation path suppresses it. Changing the lead updates unsent work only when the new due time has not passed. A worker may dispatch late before the start, even if an earlier event email is held. The final check uses the database clock, current preferences, booking revision and live recipient. A reminder expires at its start, including on retries and reconciliation. Changing preferences preserves accepted, failed and uncertain delivery evidence.

## Inspect and reconcile

Use a restricted database operator connection. Inspect aggregate states and attempt history without reading employee profiles or message bodies.

```sql
SELECT state, count(*) FROM booking_email_jobs GROUP BY state;
SELECT job_id, attempt, state, recorded_at FROM booking_email_attempts
WHERE state IN ('failed','uncertain') ORDER BY recorded_at DESC;
```

An accepted job means the relay accepted the message. Explicit temporary refusals and provider outages retry after 1, 5 and 15 minutes, up to four attempts. Event mail expires after 24 hours and reminders expire at booking start. A permanent refusal fails the job. An expired pre-send claim can be reclaimed. A worker that loses its lease after authorization leaves an uncertain delivery for manual review. The queue retains the deduplication record with the event. The worker prunes attempt history after 30 days.

For an uncertain send, stop the previous sender and verify that it cannot resume. Check the relay using the opaque Message-ID `<job-uuid@sender-domain>`. Record the outcome using the database owner function below. For confirmed acceptance use `accepted`. For confirmed non-acceptance use `not_accepted`. The latter allows a new attempt only within the remaining budget and deadline, subject to a new eligibility check. Leave the job uncertain if the evidence is incomplete.

```sql
SELECT public.reconcile_booking_email('00000000-0000-4000-8000-000000000001', 'accepted');
```

## Verify locally

Use a disposable Compose project, private loopback ports and a fresh database. Run `npm test` for the template, provider and SMTP fault checks. Stop the worker with `docker compose stop booking-mail` before running `npm run test:db` with the database owner URL. Restart it with `docker compose start booking-mail`. Run `npm run test:admin:live` against the isolated application for real Keycloak and Mailpit checks. The live suite creates and removes disposable identities, exercises address replacement, verifies delivery after logout and captures a due reminder without changing the inbox.
