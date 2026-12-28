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

Two local parallel runs failed in the room deactivation test at `apps/web/test/admin-rooms.test.tsx` lines 172 and 166. The first coincided with a Docker build. The second ran after the build. All 11 room tests passed in isolation, all 79 web tests passed serially, and a subsequent unchanged `npm test` passed. A controlled click on the first interactive checkbox reproduced the failure at line 166. The passive effect cleared the selection after the click, leaving the submit button disabled. [The correction](https://github.com/JuanitoSuperStar/room-booking/commit/8e9430f) resets confirmation before the preview becomes interactive. The regression checks the first click, a fresh preview after a conflict and a changed reason. Two complete runs of `npm test` passed after the change. An earlier parallel run also failed at the file level in `booking.test.tsx`. That failure did not recur in the final runs.

## Mail transport interruption

On the isolated stack, a booking created while Mailpit was stopped returned HTTP 201 and produced one personal inbox event. The first delivery attempt left the job pending. After Mailpit restarted, the second attempt reached the accepted state. Mailpit captured exactly one confirmation for the owner, and the inbox still contained one event.

## Browser walkthrough

Chrome used separate browser contexts for two demo employees and an administrator on the isolated Compose stack. Screenshots show only demo accounts and test reservations. Desktop used 1440 × 960 and mobile used 390 × 844. The room status check used the rebuilt application with the confirmation fix.

| Workflow | Observed result | Evidence |
| --- | --- | --- |
| Employee one | Booked Andes on 7 January 2030 at 10:00, moved it to 11:00 and found the updated reservation in history. | [Reschedule](screenshots/v2-reschedule.jpg) · [History](screenshots/v2-history.jpg) |
| Employee two | Saw the occupied Andes slot but no private reservation in My bookings. Booked and canceled Sajama. Saved a 60-minute reminder, reopened settings and used Escape to return focus to the preferences button. | [Mobile preferences](screenshots/v2-mobile-preferences.jpg) |
| Accounts | Used Keycloak administrator step-up. Promoted and demoted the second employee, then disabled and re-enabled the account. The old session returned 401 after promotion and disablement. A fresh sign-in worked after re-enabling. The directory required a fresh read after a concurrent sign-in changed the account version. | [Directory](screenshots/v2-directory.jpg) |
| Rooms | Added a closure in Andes with impact confirmation. In the rebuilt app, confirmed the first preview for Tunari, deactivated the room and activated it again. | [Schedule](screenshots/v2-schedule.jpg) · [Deactivation](screenshots/v2-deactivation.jpg) |
| Booking operations | Verified that the administrator could see the interval without the employee's title. Canceled the moved booking, checked the audit entry and confirmed the employee inbox showed administrative cancellation. | [Bookings](screenshots/v2-admin-bookings.jpg) · [Audit](screenshots/v2-audit.jpg) · [Inbox](screenshots/v2-inbox.jpg) |

## Release record

[PR #66](https://github.com/JuanitoSuperStar/room-booking/pull/66) includes this validation, the room confirmation fix, startup and API documentation, and version 2.0.0 for the packages and OpenAPI document. The foundation test compares the served version with all workspace manifests and the lockfile. The historical CI evidence above applies to the initial baseline.

[Room Booking v2.0.0](https://github.com/JuanitoSuperStar/room-booking/releases/tag/v2.0.0) was published on 27 December 2026. The tag resolves to `a1e042e842a5a4b5679599e50e6bcb2f0ef12b55`, the merge commit on `main`. [Both CI jobs](https://github.com/JuanitoSuperStar/room-booking/actions/runs/52170642637) passed on that commit. The fresh installation passed the room confirmation regression. The upgrade from `v1.0.0` preserved the original identities, bookings and read state without historical mail. Both runs verified reminder delivery with Keycloak and Mailpit. [#45](https://github.com/JuanitoSuperStar/room-booking/issues/45) records the release and the remaining production SMTP check.
