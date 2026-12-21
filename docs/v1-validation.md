# Room Booking V1 validation

The release is tracked in [issue #32](https://github.com/JuanitoSuperStar/room-booking/issues/32). The local functional candidate was commit `d6dd398f96dcaf12c1d7c4f38161f1bec7c74a9f` on `codex/32-v1-release` (December 20–21, 2026, Bolivia time). The issue records the final release commit, CI run, and publication.

## Environment and startup

Validation used a clean Linux checkout, Node.js 26.6.0, npm 12.2.3, Docker 29.7.2 and Compose 5.3.1. GitHub Actions uses Node.js 22. The application uses PostgreSQL 17 and Keycloak 26.8.3. Test services used a separate Compose project and volume with the API on port 13032, PostgreSQL on 15432, and Keycloak on 18032. The normal local stack stayed separate.

The first checkout under `/tmp` encountered Docker Desktop's host file-sharing restriction. The validation was repeated in a clean checkout within a shared directory. The host smoke then exposed direct-route HTTP 404 responses from a dot-prefixed checkout path. The release candidate serves the fixed web entry point relative to its static root, and the same checkout passed the smoke regression and the complete build and frontend suite.

Use the [README startup instructions](../README.md) for default ports. From a clean checkout, the following Bash commands run the full-stack automated checks using a separate test project and ports.

```sh
export COMPOSE_PROJECT_NAME=room-booking-v1-check
export APP_PORT=13032 POSTGRES_PORT=15432 KEYCLOAK_PORT=18032
npm ci
npm test
docker compose up --build --wait --wait-timeout 150
node tests/docker-smoke.mjs
(
  export DATABASE_URL=postgresql://room_booking:room_booking_dev@127.0.0.1:15432/room_booking
  npm run db:migrate
  npm run db:migrate
  npm run db:seed
  npm run db:seed
  npm run test:db
)
node tests/keycloak-smoke.mjs
npm run test:auth
docker compose down
```

Use a new test project name for a fresh volume. Both migrations and demo room seeding were run twice successfully on the test database. The Docker smoke served the HTML, referenced JavaScript asset, four workspace routes, health, Swagger and OpenAPI. Swagger reported version 1.0.0.

## Acceptance matrix

| Acceptance check | Verification evidence |
| --- | --- |
| AC-01 — Sign in and sign out | Two real demo accounts, credential rejection, employee role enforcement and session expiry in Keycloak integration and frontend tests. Manual sign-in, account switch and sign-out in the browser. |
| AC-02 — Room availability | Three seeded rooms, weekday opening hours, weekend closure, Bolivia date/time, occupied slots and protected API. Browser agenda and dashboard displayed real availability. |
| AC-03 — Valid time and duration | API rejects invalid dates, weekends, elapsed times, invalid duration and times outside opening hours. A 30-minute 17:30 start succeeds and 60 minutes is rejected. Browser exercised 30-, 60- and 90-minute reservations. |
| AC-04 — Confirm a booking | Integration and UI tests check optional title and confirmation. In the browser, employee-one booked Andes at 10:00–11:00 with the title Team planning and added an untitled 11:00–11:30 reservation. Both appeared in My bookings and on the dashboard. |
| AC-05 — Prevent overlaps | Concurrent requests from both accounts yielded one success and one conflict. Database and application tests verified adjacent and separate-room reservations; employee-two booked Sajama from 10:00–11:30 while Andes was occupied. |
| AC-06 — Private booking details | Both account integrations verified own lists, private titles, unknown/foreign booking IDs and API permissions. In the browser, employee-two saw occupied Andes slots and an empty private list before creating its Sajama booking. |
| AC-07 — Cancel before start | Integration tests rejected foreign and started bookings, checked repeated cancellation and slot reuse, and the DB regression crossed the start time while waiting for a row lock. Employee-one canceled Team planning in the browser; Andes 10:00 and 10:30 became available again. |
| Altiplano notification inbox | Integration tests checked durable owner-only events, rollback, duplicate prevention, read actions and cross-account privacy. Frontend tests checked success, warning/error, retry, loading/empty states, focus and account changes. Manual browser flows verified badges, individual read by Enter, bulk read on mobile and retained history on reload and after service recreation. |

## Results and release evidence

- Clean install and `npm test`: 2 foundation/HTTP smoke tests and 29 frontend tests passed.
- Database migrations and seed twice; `npm run test:db`: 6/6 passed.
- Full Docker web and Keycloak smoke passed. `npm run test:auth`: 6/6 passed with two accounts, including AC-01–AC-07 and notification history.
- Full service recreation with the same volume: before and after snapshots matched exactly (three bookings, two active and one canceled, four notifications, all read). The post-restart Docker smoke and browser reload passed.
- Browser desktop and 390 px mobile verification passed. The [README](../README.md) links to actual screenshots in [docs/screenshots](screenshots/); all booking titles and data shown are from the isolated demo.
- Split development: `npm run infra:up` created only PostgreSQL and Keycloak. Started `npm run dev` in each workspace, using API port 13032 and Vite port 5173. Both health routes, Keycloak smoke, all 6 application integration tests through Vite (`APP_PORT=5173 POSTGRES_PORT=15432 KEYCLOAK_PORT=18032 npm run test:auth`), and browser sign-in and persisted bookings/notifications passed.
- Docker-free preview: stopped the isolated infrastructure and started the root `npm run dev`. Verified the configured PostgreSQL and Keycloak ports were offline, the Vite page and proxied health returned HTTP 200, anonymous profile returned 401, Swagger and OpenAPI 1.0.0 loaded, and the browser displayed the sign-in screen with API connected.
