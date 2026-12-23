# Continue Work on Room Booking

Start here when switching Codex chats or moving to another computer.

## What to review first

1. Open the [Room Booking V1 board](https://github.com/users/JuanitoSuperStar/projects/2/views/1). Look in **In Progress** and **In Review** for work already under way, then in **Todo** for the next agreed ticket.
2. Open the relevant issue. Read its description and latest updates for the acceptance checks, decisions, blockers, and the next action. Follow its pull request for the branch, file changes, and CI results.
3. Check the local checkout with `git status --short --branch`. Compare it with the issue or pull request before editing. On a new computer, clone the private repository with your GitHub account and open that clone as the local project in Codex.
4. Read the [V1 acceptance criteria](v1-acceptance-criteria.md) for the agreed product behavior. For booking creation, also read the [create-booking contract](api/create-booking.md).

## V1 handoff

The employee-facing V1 implements the [seven acceptance criteria](v1-acceptance-criteria.md) and the approved Altiplano workspace. It includes Keycloak sessions, room availability, booking creation and concurrency protection, private upcoming reservations and cancellation, and persistent personal notifications.

- [V1 validation and release ticket #32](https://github.com/JuanitoSuperStar/room-booking/issues/32) tracks the final acceptance evidence and release commit.
- [GitHub releases](https://github.com/JuanitoSuperStar/room-booking/releases) records the published version and release notes.
- [V1 validation record](v1-validation.md) describes the tested environment and reproducible checks.
- [README](../README.md) contains complete Docker Compose, split development, and Docker-free preview instructions and the employee walkthrough.

The two original infrastructure follow-ups are complete: [Docker web smoke #8](https://github.com/JuanitoSuperStar/room-booking/issues/8) and [Docker-free preview #9](https://github.com/JuanitoSuperStar/room-booking/issues/9). CI runs the build and frontend suite, database verification, the post-Compose web smoke, and the Keycloak integration checks.

For development, start from the current `main` branch or the release tag recorded in #32, then follow the README. Track further enhancements and regressions in GitHub issues with their own acceptance checks.

## V2 roadmap

The [V2 roadmap (#34)](https://github.com/JuanitoSuperStar/room-booking/issues/34) and [V2.0 milestone](https://github.com/JuanitoSuperStar/room-booking/milestone/1) track user administration, rooms and schedules, booking operations, email notifications and release validation.

The [design ticket #35](https://github.com/JuanitoSuperStar/room-booking/issues/35), the [full-viewport workspace (#49)](https://github.com/JuanitoSuperStar/room-booking/issues/49) and [role-aware sessions (#36)](https://github.com/JuanitoSuperStar/room-booking/issues/36) are complete. The [user management API (#37)](https://github.com/JuanitoSuperStar/room-booking/issues/37) is in development. The approved directory integration uses a narrowly scoped Keycloak realm extension; refer to the issue and [API contract](api/user-management.md) for implementation and verification status. Review the [administrator access and user lifecycle proposal](v2/administrator-access.md) and [Altiplano Users preview](v2/users-preview.html) before implementing [the administration screen (#38)](https://github.com/JuanitoSuperStar/room-booking/issues/38).

The #37 branch is `codex/37-user-management-api` ([draft PR #53](https://github.com/JuanitoSuperStar/room-booking/pull/53)). The extension source, restricted writer provisioning, API adapter and real-provider test suite are prepared. The local TypeScript build and focused adapter tests passed. The remaining verification is a fresh isolated full Compose build with `KEYCLOAK_DIRECTORY_ENABLED=true`, both the Keycloak security/lifecycle suite (`npm run test:admin:live`) and existing-volume CI, followed by the security review. Keep the directory disabled by default until those checks pass. Use a disposable realm and database for all lifecycle and direct-provider tests. The existing draft head does not yet contain the local extension work.

## Record progress before switching contexts

- Push the relevant commits to the working branch so the other computer can retrieve them.
- Update the issue with what is done, what was verified, and the next action. Link any follow-up bug or refactor that needs its own issue.
- Use the board for status and priority. Use the issue for progress notes and the pull request for code review and CI evidence.
- See the [ticket workflow](TICKET_WORKFLOW.md) for area and type labels and when to involve the architect, developer, and code reviewer.
