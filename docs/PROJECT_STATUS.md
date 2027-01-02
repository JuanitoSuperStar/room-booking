# Continue Work on Room Booking

Start here when switching Codex chats or moving to another computer.

## Development paused at v2.1.0

The [V2.2 roadmap #98](https://github.com/JuanitoSuperStar/room-booking/issues/98) is deferred. Reassess scope before resuming from `main`. The designs for [series editing #99](https://github.com/JuanitoSuperStar/room-booking/issues/99) and [private calendar subscriptions #100](https://github.com/JuanitoSuperStar/room-booking/issues/100) await approval. [Series implementation #101](https://github.com/JuanitoSuperStar/room-booking/issues/101) requires approval of #99.

The [v2.1.0 tag](https://github.com/JuanitoSuperStar/room-booking/releases/tag/v2.1.0) identifies the released code. To retain bookings and identities, keep the Compose volumes. On another machine, restore compatible backups of the application and Keycloak databases together before following the [Docker startup guide](../README.md#run-everything-in-docker).

## What to review first

1. Open the [Room Booking board](https://github.com/users/JuanitoSuperStar/projects/2/views/1). Look in **In Progress** and **In Review** for work already under way, then in **Todo** for the next agreed ticket.
2. Open the relevant issue. Read its description and latest updates for the acceptance checks, decisions, blockers, and the next action. Follow its pull request for the branch, file changes, and CI results.
3. Check the local checkout with `git status --short --branch`. Compare it with the issue or pull request before editing. On a new computer, clone the private repository with your GitHub account and open that clone as the local project in Codex.
4. Start with the [V2.1 release](#v21-release) and its [validation record](v2.1-validation.md). For earlier behavior, read the [V2 validation record](v2-validation.md) and the [V1 acceptance criteria](v1-acceptance-criteria.md) for the agreed product behavior. For booking creation, also read the [create-booking contract](api/create-booking.md).

## V1 handoff

The employee-facing V1 implements the [seven acceptance criteria](v1-acceptance-criteria.md) and the approved Altiplano workspace. It includes Keycloak sessions, room availability, booking creation and concurrency protection, private upcoming reservations and cancellation, and persistent personal notifications.

- [V1 validation and release ticket #32](https://github.com/JuanitoSuperStar/room-booking/issues/32) tracks the final acceptance evidence and release commit.
- [GitHub releases](https://github.com/JuanitoSuperStar/room-booking/releases) records the published version and release notes.
- [V1 validation record](v1-validation.md) describes the tested environment and reproducible checks.
- [README](../README.md) contains complete Docker Compose, split development, and Docker-free preview instructions and the employee walkthrough.

The two original infrastructure follow-ups are complete: [Docker web smoke #8](https://github.com/JuanitoSuperStar/room-booking/issues/8) and [Docker-free preview #9](https://github.com/JuanitoSuperStar/room-booking/issues/9). CI runs the build and frontend suite, database verification, the post-Compose web smoke, and the Keycloak integration checks.

For development, start from the current `main` branch and follow the README. The release tag recorded in #32 identifies the V1 upgrade baseline. Track further enhancements and regressions in GitHub issues with their own acceptance checks.

## V2 roadmap

The [V2 roadmap (#34)](https://github.com/JuanitoSuperStar/room-booking/issues/34) and [V2.0 milestone](https://github.com/JuanitoSuperStar/room-booking/milestone/1) track user administration, rooms and schedules, booking operations, email notifications and release validation.

The [design ticket #35](https://github.com/JuanitoSuperStar/room-booking/issues/35), the [full-viewport workspace (#49)](https://github.com/JuanitoSuperStar/room-booking/issues/49), [role-aware sessions (#36)](https://github.com/JuanitoSuperStar/room-booking/issues/36), [user management API (#37)](https://github.com/JuanitoSuperStar/room-booking/issues/37) and [administration screen (#38)](https://github.com/JuanitoSuperStar/room-booking/issues/38) are complete. The API was merged in [PR #53](https://github.com/JuanitoSuperStar/room-booking/pull/53) and the approved Altiplano administration workspace in [PR #54](https://github.com/JuanitoSuperStar/room-booking/pull/54).

The directory uses the dedicated Keycloak extension and separate service writer. Verification for #37 on isolated stacks covered fresh Compose, the actual `v1.0.0` realm and database upgrade, the full existing authentication suite, the live directory security and email lifecycle, and PostgreSQL coordination, audit and per-write fault recovery. Use disposable realms and databases for the lifecycle and direct-provider tests. The #38 screen adds responsive directory and account views, accessible confirmation forms, authoritative permission restrictions, and recovery using the original operation reference. See the [administrator access proposal](v2/administrator-access.md) for the design and release verification criteria.

The [room and booking design (#39)](https://github.com/JuanitoSuperStar/room-booking/issues/39) was approved and merged in [PR #55](https://github.com/JuanitoSuperStar/room-booking/pull/55). The [room management implementation (#40)](https://github.com/JuanitoSuperStar/room-booking/issues/40) was merged in [PR #56](https://github.com/JuanitoSuperStar/room-booking/pull/56). See the [room API](api/room-management.md), [domain proposal](v2/room-scheduling.md) and [Altiplano preview](v2/rooms-preview.html). The issue and linked PR record verification and review.

### Rooms and booking operations on main

The following tickets are complete. The linked contracts describe the current API.

| Ticket | Merged PR | API contract |
| --- | --- | --- |
| [#41](https://github.com/JuanitoSuperStar/room-booking/issues/41) | [#57](https://github.com/JuanitoSuperStar/room-booking/pull/57) | [Weekly opening hours, closures and impact confirmation](api/room-schedules.md) |
| [#42](https://github.com/JuanitoSuperStar/room-booking/issues/42) | [#58](https://github.com/JuanitoSuperStar/room-booking/pull/58) | [Private booking history, filters and event details](api/booking-history.md) |
| [#43](https://github.com/JuanitoSuperStar/room-booking/issues/43) | [#59](https://github.com/JuanitoSuperStar/room-booking/pull/59) | [Atomic rescheduling](api/booking-history.md) and [inbox notifications](api/notifications.md) |
| [#44](https://github.com/JuanitoSuperStar/room-booking/issues/44) | [#60](https://github.com/JuanitoSuperStar/room-booking/pull/60) | [Administrator booking overview, cancellation and redacted audit history](api/admin-bookings.md) |

[PR #61](https://github.com/JuanitoSuperStar/room-booking/pull/61) removed a duplicate room reactivation from the administration integration test. Both `foundation` and `keycloak-existing-volume` passed on [main at `3262926`](https://github.com/JuanitoSuperStar/room-booking/actions/runs/51904461990), including authentication and directory checks after the V1 upgrade.

### Booking email and reminders

- [#46](https://github.com/JuanitoSuperStar/room-booking/issues/46) approved the [email and preferences design](v2/email-notifications.md) in [PR #63](https://github.com/JuanitoSuperStar/room-booking/pull/63).
- [#47](https://github.com/JuanitoSuperStar/room-booking/issues/47) added owner-only booking emails and the [delivery worker](booking-email.md) in [PR #64](https://github.com/JuanitoSuperStar/room-booking/pull/64).
- [#48](https://github.com/JuanitoSuperStar/room-booking/issues/48) added [private preferences](api/notifications.md#email-preferences) and reminders in [PR #65](https://github.com/JuanitoSuperStar/room-booking/pull/65).

### V2 release validation

[PR #66](https://github.com/JuanitoSuperStar/room-booking/pull/66) prepared [Room Booking v2.0.0](https://github.com/JuanitoSuperStar/room-booking/releases/tag/v2.0.0) and fixed the room deactivation confirmation. The tag points to `a1e042e` on `main`. [Both CI jobs](https://github.com/JuanitoSuperStar/room-booking/actions/runs/52170642637) passed on that commit, including the upgrade from V1. See the [V2 validation record](v2-validation.md) for browser screenshots and [#45](https://github.com/JuanitoSuperStar/room-booking/issues/45) for the release evidence. For deployment, follow the [mail operations guide](booking-email.md) to configure and verify the production SMTP relay.

### Workspace after v2.0.0

[PR #69](https://github.com/JuanitoSuperStar/room-booking/pull/69) closed [#68](https://github.com/JuanitoSuperStar/room-booking/issues/68) on `main` at `532684d`. The welcome screen leads to Keycloak. Desktop navigation is centered in the header and mobile navigation stays at the bottom. Open the account dialog to choose System, Light or Dark and, for administrators, to access office management.

Availability restores the last room, date and filters within the signed-in workspace. On mobile, expand Filters to see room details. If the selected room disappears, choose another room explicitly. In administrative bookings, Enter searches employees and editing the query clears the previous selection.

The [PR checks](https://github.com/JuanitoSuperStar/room-booking/actions/runs/52225946460) passed. Chrome verification covered both roles, booking and notifications, theme persistence and layouts from 320 to 1440 pixels. Both `foundation` and `keycloak-existing-volume` passed on [main at 532684d](https://github.com/JuanitoSuperStar/room-booking/actions/runs/52287745687), including authentication and directory checks after the V1 upgrade.

## V2.1 release

[Room Booking v2.1.0](https://github.com/JuanitoSuperStar/room-booking/releases/tag/v2.1.0) is the latest release. The tag points to `6be6dac942bbb628ce5659382c7fdf58d06f75c6`, the [PR #96](https://github.com/JuanitoSuperStar/room-booking/pull/96) merge on `main` that aligned the workspace manifests, lockfile and OpenAPI version. Both [CI jobs](https://github.com/JuanitoSuperStar/room-booking/actions/runs/53228004560), `foundation` and `keycloak-existing-volume`, passed on that commit. [#78](https://github.com/JuanitoSuperStar/room-booking/issues/78) records the release evidence and the [#70 roadmap](https://github.com/JuanitoSuperStar/room-booking/issues/70) checklist is complete.

[PR #94](https://github.com/JuanitoSuperStar/room-booking/pull/94) completed [series export](v2.1/recurring-bookings-and-calendar.md) and closed #76. [PR #95](https://github.com/JuanitoSuperStar/room-booking/pull/95) merged the [validation record](v2.1-validation.md) and ten screenshots at `a3afadd`. The record covers the upgrade from V2.0.0, browser checks and local clock measurements on `fd1b8f6`. The isolated browser test enabled weekly series with `BOOKING_SERIES_ENABLED=true`.

The project has no production environment yet. Before enabling reporting in a future deployment, verify that the [external clock safeguard](api/room-utilization.md#deployment-safeguards) suspends report reads and writes when database time regresses and restores service after safe recovery.

## Record progress before switching contexts

- Push the relevant commits to the working branch so the other computer can retrieve them.
- Update the issue with what is done, what was verified, and the next action. Link any follow-up bug or refactor that needs its own issue.
- Use the board for status and priority. Use the issue for progress notes and the pull request for code review and CI evidence.
- See the [ticket workflow](TICKET_WORKFLOW.md) for area and type labels and when to involve the architect, developer, and code reviewer.
