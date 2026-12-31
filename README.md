# Room Booking

Room Booking V2 lets employees reserve meeting rooms in Bolivia time, review booking history, reschedule and cancel reservations, and choose email updates and reminders. The personal inbox keeps a record of each booking change. Administrators manage users, room schedules, bookings and audit history. The local stack includes three rooms, two demo employees and a Keycloak administrator account.

![Altiplano dashboard with availability and upcoming reservations](docs/screenshots/dashboard.jpg)

| Availability | My bookings |
| --- | --- |
| ![Room availability with a selected date and occupied times](docs/screenshots/availability.jpg) | ![Employee's upcoming reservations](docs/screenshots/my-bookings.jpg) |

| Notifications | Mobile workspace |
| --- | --- |
| ![Personal notifications and unread count](docs/screenshots/notifications.jpg) | <img src="docs/screenshots/mobile.jpg" alt="Notification inbox on a mobile viewport" width="280"> |

See the [V2 validation record and browser screenshots](docs/v2-validation.md) for the administrator workspace, rescheduling, audit and mobile preferences.

[Room Booking v2.0.0](https://github.com/JuanitoSuperStar/room-booking/releases/tag/v2.0.0) was published from `main` at `a1e042e`. See [#45](https://github.com/JuanitoSuperStar/room-booking/issues/45) for the release checks. The upgrade starts from the [V1 release](https://github.com/JuanitoSuperStar/room-booking/releases/tag/v1.0.0) and [validation criteria](docs/v1-acceptance-criteria.md).

## Run everything in Docker

With Docker and Docker Compose installed, run:

```sh
docker compose up --build
```

- [Web app](http://localhost:3000)
- [Swagger UI](http://localhost:3000/api/docs)
- [OpenAPI JSON](http://localhost:3000/api/openapi.json)
- [Keycloak demo account console](http://localhost:8080/realms/room-booking/account/)

Compose starts the application, the booking mail worker, PostgreSQL, Keycloak and Mailpit, applies the application database migrations and seeds the three meeting rooms. Copy `.env.example` to `.env` to override ports or local credentials. Run `docker compose down` to stop the services.

### Upgrade from V1

Back up the application and Keycloak databases together. Pause booking writes and mail workers during the upgrade. Keep the existing Compose project name, database volume, issuer and credentials. Run `docker compose down` without deleting volumes, then run `BOOKING_MAIL_MODE=disabled docker compose up --build` or follow the [split development setup](#run-the-api-and-frontend-separately) with `BOOKING_MAIL_MODE=disabled` in the API terminal. Both workflows apply migrations, refresh database grants and reconcile Keycloak. Sign in again after the upgrade. Check the original booking history and read timestamps and verify that the queue contains no historical email jobs. Restore the intended mail mode and recreate the worker with `docker compose up -d booking-mail` or restart the host API development command before resuming live traffic. See the [V2 validation record](docs/v2-validation.md) and [mail rollout](docs/booking-email.md#activate-delivery).

### Try sign-in and sign-out

Use the [web app](http://localhost:3000) with a preconfigured development account. If you changed the passwords in `.env`, use the configured values.

| Employee | Development password |
| --- | --- |
| `employee-one` | `employee_one_dev` |
| `employee-two` | `employee_two_dev` |
| `office-admin` | `office_admin_dev` |

1. Select **Continue with Keycloak** and sign in as `employee-one`. The [Dashboard](http://localhost:3000/dashboard) shows today's room availability and your upcoming reservations in Bolivia time.
2. Open [Availability](http://localhost:3000/availability). Select Andes and a future weekday, then choose an available time such as 10:00, a supported duration (30, 60 or 90 minutes), and an optional meeting title. Confirm the reservation to update the agenda and see the success notification.
3. Open [My bookings](http://localhost:3000/bookings) to view the reservation and its details. Use **History** to filter past, canceled and upcoming bookings by date, room or status. Open a future booking to reschedule it. Review the original and proposed intervals before confirming. The [Notifications](http://localhost:3000/notifications) bell opens your personal inbox, where you can mark individual or all notifications as read. Open **Email preferences** to choose booking updates and enable reminders 15, 30 or 60 minutes before the start.
4. Open **Employee account** and select **Sign out**. [The protected profile endpoint](http://localhost:3000/api/auth/me) now returns HTTP 401. Sign in as `employee-two` and return to the same room and date. The reserved time shows as occupied and its booking details remain private.
5. Sign out and return as `employee-one`. In My bookings, open your reservation, select **Cancel booking**, and confirm before the start time. Follow **View released time** to the available slot, then open Notifications to see the cancellation event. [See the cancellation confirmation dialog](docs/screenshots/cancellation.jpg).

For administrator access, sign out and sign in as `office-admin`. Complete the Keycloak OTP authenticator enrollment on first use and use the generated code at sign-in. Open **Administration / Users & roles** in the sidebar to search or filter the user directory. Open **Details** to review account status, current permitted actions and future reservations. Use **Add user** to create an employee and request their Keycloak setup email, or use the profile and access controls to manage an existing account. Role and status changes require confirmation and a reason. Pending setup, unverified email, protected accounts and unresolved operations display their applicable safeguards.

Password setup and reset use time-limited Keycloak action emails. In development, view the messages in [Mailpit](http://localhost:8025). The interface reports whether the email was requested, failed or has an uncertain outcome. For an unconfirmed mutation, use **Check status** and, when offered, **Retry same request** with the original operation reference. The [administrator access endpoint](http://localhost:3000/api/admin/access) returns the verified role and permissions. An employee receives HTTP 403. See the [user directory API contract](docs/api/user-management.md) for endpoints, response schemas and recovery behavior.

Open **Administration / Rooms** as an administrator to add a room, update its location, capacity and amenities, or activate it. To deactivate a room, enter a reason, preview affected reservations and confirm the change. Existing reservations retain their original room name and time. Employees can search active rooms by name or location and filter by minimum capacity and amenities in **Availability**. The three demo rooms start with unknown metadata. See the [room administration contract](docs/api/room-management.md).

Administrators can open **Administration / Rooms / Details / Manage schedule** to set weekly opening windows and date-specific holidays or maintenance. The default week is Monday–Friday, 08:00–18:00 in Bolivia. Preview the affected reservations and confirm each change. Existing bookings remain occupied and cancellable until their start.

Use **Administration / Bookings** to filter reservations by room, date, employee or status. Open an upcoming booking to cancel it with a reason. The employee receives an inbox event and the reason stays in **Audit**. The overview omits private titles and contact details. See the [administrative booking and audit contract](docs/api/admin-bookings.md).

The agenda retains the selected room and date in the URL when you refresh or share its link. Bookings belong to the authenticated employee and cannot overlap in the same room.

### Local Keycloak

Keycloak uses its own database and role within the Compose PostgreSQL service. The bootstrap service can run again on an existing volume and keeps application records. Start just the identity infrastructure with `docker compose up --build --wait keycloak`.
Custom PostgreSQL roles that connect to the application database need an explicit `CONNECT` grant on `room_booking`.

The Compose image runs in development mode with loopback-only HTTP. The Keycloak configuration service reconciles the app client, roles, direct role mapper, user profile, administrator MFA flow, read-only session reader and directory extension writer on both new and existing realms. It provisions the development administrator on the first run. The setup validates the existing administrator binding without overwriting account changes. Use `KEYCLOAK_DEV_ADMIN_ENABLED=false` for environments provisioned by an identity operator. The NestJS runtime uses the separate non-superuser `room_booking_app` database role.

Choose credentials before the first start. Use separate values for `APP_DB_PASSWORD` and `MAIL_DB_PASSWORD` for the application and mail worker roles. Set `KEYCLOAK_SESSION_READER_SECRET`, `KEYCLOAK_DIRECTORY_WRITER_SECRET`, `KEYCLOAK_OPERATION_KEY` and `KEYCLOAK_OFFICE_ADMIN_PASSWORD` using the local environment or deployment secret store. The application runtime receives the reader and writer secrets and the operation key, while bootstrap credentials stay in the configuration job. After upgrading V1, run the infrastructure startup or full Compose workflow to apply the migration and Keycloak reconciliation, then sign in again. Existing employee identities, bookings and notifications are preserved. Existing database role passwords, Keycloak user passwords and the interactive client secret persist across restarts. Update those values in PostgreSQL or Keycloak before changing the corresponding local setting on an initialized volume. The configuration job reconciles the service client secrets from the configured environment on each run.

## Preview the frontend without Docker

Use Node.js 22.12 or later and npm. With ports `3000` (API) and `5173` (frontend) free, run these commands from the repository root:

```sh
npm ci
BOOKING_MAIL_MODE=disabled npm run dev
```

This starts NestJS and Vite with live reload. Open [the frontend](http://localhost:5173/) in a private browser window to see the signed-out screen and the **API connected** status. Open [the proxied health endpoint](http://localhost:5173/api/health) to verify that it returns `{"status":"ok"}`. [Swagger UI](http://localhost:3000/api/docs) and the [OpenAPI document](http://localhost:3000/api/openapi.json) are also available.

PostgreSQL and Keycloak are required to sign in, view availability, book and cancel rooms, and use the personal inbox. For the complete application and integration checks, use [full Docker Compose](#run-everything-in-docker) or [the split development workflow](#run-the-api-and-frontend-separately).

Stop the preview with Ctrl+C. If port `3000` is in use, set `APP_PORT` to a free port in a root `.env` file using the configuration described below, and use that port for the direct API and Swagger URLs.

## Run the API and frontend separately

Use Node.js 22.12 or later, npm, and Docker Compose. If the full stack is running, stop it with `docker compose down` before switching to host development.

From the repository root:

```sh
npm ci
npm run infra:up
```

The command starts PostgreSQL, Keycloak and Mailpit, applies the migrations, seeds the rooms and configures the application and worker database roles and Keycloak clients.

In one terminal, from the repository root:

```sh
cd apps/api
npm run dev
```

In a second terminal, from the repository root:

```sh
cd apps/web
npm run dev
```

Open [the Vite app](http://localhost:5173) and try a development account from [Try sign-in and sign-out](#try-sign-in-and-sign-out). The API reloads on TypeScript changes and Vite reloads on frontend changes. Vite proxies `/api` to NestJS on port `3000`, so the browser uses the frontend origin for authentication and API requests. You can also start both development processes from the root with `npm run dev` once the infrastructure is ready.

The split setup works with the defaults in `.env.example`. To override ports or local credentials, copy it to `.env` in the repository root. `APP_PORT` sets the development API port and the Vite proxy target, and Compose uses it as its published app port in the full stack. `POSTGRES_PORT` and `KEYCLOAK_PORT` set the published infrastructure ports. The frontend stays on port `5173`, which is registered as a Keycloak callback origin. Restart the development commands after changing the environment.

An explicit `PORT` overrides the host API port for development. Set it in the root `.env` or export it in both terminals. The API defaults to `APP_ORIGIN=http://localhost:5173`. For an HTTPS deployment behind a reverse proxy, configure `TRUST_PROXY` with the proxy's trusted address or subnet and use a deployment-specific session secret.

Stop the host processes with Ctrl+C and run `docker compose down` from the root to stop the infrastructure.

### Booking email delivery

Full Compose runs a separate booking mail worker. In split development, `npm run infra:up` starts Mailpit and the API development command also starts the host worker. The worker uses `mailpit:1025` in Compose and `127.0.0.1:1025` on the host. Set `MAILPIT_SMTP_PORT` for a different host port. Use only disposable `example.test` identities. Open [Mailpit](http://localhost:8025) to inspect messages. Booking mail uses `bookings@example.test` and separate settings from Keycloak credential messages.

A verified sign-in binds the current address and application client. Confirmations, changes and cancellations enqueue one email per eligible event when the corresponding switch is on. Reminders start off. The worker sends at most one reminder per booking revision. The worker rechecks eligibility before sending. Existing inbox records and read timestamps survive upgrades without historical sends. Set `BOOKING_MAIL_MODE=disabled` to pause delivery. Outstanding event emails can resume within 24 hours. Reminders expire at the booking start. The personal inbox remains available.

See the [booking email operations guide](docs/booking-email.md) for deployment, SMTP configuration, operator recovery and isolated tests.

### User management development

Mailpit captures local Keycloak action emails and is accessible at [localhost:8025](http://localhost:8025). Set `MAILPIT_PORT` to change the inbox port. Outside local development, set `KEYCLOAK_DEV_MAILPIT_ENABLED=false` and configure the intended SMTP service in Keycloak.

Full Compose and `npm run infra:up` build the pinned Keycloak 26.8.3 image with the Room Booking directory extension. The configuration job provisions a dedicated extension-only writer and checks its access boundary. The directory is enabled by default. Set `KEYCLOAK_DIRECTORY_ENABLED=false`, rerun the infrastructure configuration and restart the API to suspend directory access and disable the writer client. The writer secret and base64-encoded 32-byte operation encryption key are separate from the session reader and application OIDC client credentials. Use distinct deployment secrets and retain the operation key until every outstanding operation has been reconciled.

Run `npm run build --workspace @room-booking/api` and `npm run test:admin` against a disposable migrated database using its owner `DATABASE_URL`, with the `room_booking_app` runtime grants applied. This suite uses a simulated provider and verifies the actual PostgreSQL transaction, audit and recovery boundaries. With a disposable full Compose stack, `npm run test:admin:live` also verifies the real extension, authorization, lifecycle and Mailpit credential flows against the pinned Keycloak version.

## Database migrations

With the default Compose settings, start PostgreSQL with `docker compose up -d --wait db`. Set `DATABASE_URL` to the application database and run the commands from the repo root.

```powershell
$env:DATABASE_URL = 'postgresql://room_booking:room_booking_dev@127.0.0.1:5432/room_booking'
npm run db:migrate
npm run db:seed
```

In Bash, set the same variable with `export DATABASE_URL='postgresql://room_booking:room_booking_dev@127.0.0.1:5432/room_booking'`. Adjust the URL if you changed the Compose database port or password.

Drizzle migration files live in `apps/api/migrations`. After editing the schema, generate and review the SQL with `npm run db:generate -- --name add_bookings`, replacing `add_bookings` with the name of your change. In PowerShell, use `npm.cmd run db:generate -- --name add_bookings` to forward the migration name. The demo seed can run repeatedly and preserves existing rooms.

## Architecture

| Path | Responsibility |
| --- | --- |
| `apps/api` | NestJS REST API, HTTP adapters, and OpenAPI configuration |
| `apps/web` | React, TypeScript, and Vite |
| `infrastructure` | Local Keycloak realm and PostgreSQL provisioning |
| `docs` | Acceptance criteria and API contracts |

The backend is a modular monolith. NestJS modules group HTTP controllers, session guards, booking validation, and PostgreSQL repositories by feature. The frontend groups UI, interaction state, and API calls by feature.

## Testing

```sh
npm test
```

The test command builds both workspaces, checks the served web page and workspace routes, health endpoint, Swagger UI and OpenAPI document, includes regression cases for missing web assets, and runs the availability, navigation, session, booking, dialog and notification UI tests.

With Compose running, the following check exercises the app in the actual Docker image, including the JavaScript asset referenced by the built page.

```sh
node --env-file-if-exists=.env tests/docker-smoke.mjs
```

CI runs the smoke check, database tests, and the Keycloak application integration tests on fresh and existing application volumes.

To check the migration and seed locally, set `DATABASE_URL` to a fresh test database with the migrations and seed applied, with both runtime roles provisioned. Stop the worker with `docker compose stop booking-mail`, run `npm run test:db`, then restart the worker with `docker compose start booking-mail`. The queue tests require an empty queue. CI performs these checks with PostgreSQL 17.

With the Compose stack running and npm dependencies installed, run `node --env-file-if-exists=.env tests/keycloak-smoke.mjs --session-reader` after configuration to check realm discovery, demo employee sign-in, database isolation, and the least-privilege identity reader. CI runs the check against a fresh volume and against an existing application volume with a booking. Run `npm run test:auth` against the running development stack to exercise the application's full authentication flow, including a temporary Keycloak account without application access, administrator MFA, employee authorization denial, role changes, account disable, remote logout, and a concurrent revocation/booking test, and the authenticated room availability and booking endpoints, including concurrent reservations, private upcoming lists, ownership checks, cancellation, and the persistent personal notification inbox. Use an isolated test stack for the full unread and bulk-read checks.

## Project documentation

- [Continue work from another chat or computer](docs/PROJECT_STATUS.md)
- [V2.1 validation and screenshots](docs/v2.1-validation.md)
- [V2 validation and release evidence](docs/v2-validation.md)
- [Booking email operations and recovery](docs/booking-email.md)
- [V1 acceptance criteria](docs/v1-acceptance-criteria.md)
- [V1 validation record](docs/v1-validation.md)
- [Authentication API](docs/api/authentication.md)
- [User management API](docs/api/user-management.md)
- [Room management API](docs/api/room-management.md)
- [Room schedules API](docs/api/room-schedules.md)
- [Room availability API](docs/api/room-availability.md)
- [Administrative bookings and audit](docs/api/admin-bookings.md)
- [Personal booking history](docs/api/booking-history.md)
- [Create booking contract](docs/api/create-booking.md)
- [My bookings and cancellation API](docs/api/manage-bookings.md)
- [Personal notifications API and retention rules](docs/api/notifications.md)
