# Room Booking V2 validation

Initial verification for [#45](https://github.com/JuanitoSuperStar/room-booking/issues/45) on [main at cdfd40e](https://github.com/JuanitoSuperStar/room-booking/commit/cdfd40e80871a67340984d997746f9d17a314f7f), after [#65](https://github.com/JuanitoSuperStar/room-booking/pull/65). The [CI run](https://github.com/JuanitoSuperStar/room-booking/actions/runs/52134341837) passed both jobs on this exact commit. Repeat release checks on the accepted release commit.

## Installation and upgrade

Local verification used Linux, Node.js 26.6.0, npm 12.2.3, Docker 29.7.2 and Compose 5.3.1. The isolated project used API port 30445, PostgreSQL 55445, Keycloak 18445 and Mailpit 18446 (inbox) and 18447 (SMTP). CI used Node.js 22. See [startup and test instructions](../README.md) and the [CI workflow](../.github/workflows/ci.yml).

| Scenario | Evidence |
| --- | --- |
| Clean installation | A fresh Compose volume passed web, health, Swagger, OpenAPI and Keycloak session-reader smoke checks. Repeated migrations and seeds passed twice. |
| V1 upgrade | CI prepared the published `v1.0.0` realm and database. The upgraded realm preserved both subjects. The booking, room snapshot and first-read timestamp survived. The historical mail queue was empty. The authentication, directory and mail tests passed after upgrade. |
| Host development | After stopping Compose and keeping the volume, `npm run infra:up` started PostgreSQL, Keycloak and Mailpit. `npm run dev` served the API, mail worker and Vite. Both health endpoints passed. Keycloak smoke through port 5173 returned the same two subjects as full Compose. All 14 authentication and 4 live integration tests passed again through Vite, including reminder delivery by the host worker. |

## Automated checks

| Suite | Result |
| --- | --- |
| Build, foundation and SMTP | Passed, 10 tests including transient refusal and ambiguous delivery after DATA. |
| Web | Passed, 79 tests. See the local rerun note below. |
| PostgreSQL | Passed, 35 tests including concurrent writes, reminder deadlines, stale claims, retry suppression and recovery. |
| Authentication and application workflows | Passed, 14 tests covering V1 regression, access revocation, rooms, schedules, booking history, rescheduling, audit and preferences. |
| Administration and live directory | Passed, 2 administration tests and 4 live tests. Keycloak and Mailpit verified credential and booking mail, address changes, delivery after logout and a reminder without changing the inbox. |

Two local parallel runs failed in the room deactivation test at `apps/web/test/admin-rooms.test.tsx` lines 172 and 166. The first coincided with a Docker build. The second ran after the build. All 11 room tests passed in isolation, all 79 web tests passed serially, and a subsequent unchanged `npm test` passed. The cause remains unconfirmed. Repeat the parallel suite before release.

## Remaining validation

Complete the integrated browser walkthrough with an administrator and two employees on desktop and mobile. Capture keyboard behavior and sanitized screenshots. Check the [V1 acceptance criteria](v1-acceptance-criteria.md) alongside the V2 flows. Review startup, API docs and the handoff, agree on release metadata and record the final verification run and release URL in #45.
