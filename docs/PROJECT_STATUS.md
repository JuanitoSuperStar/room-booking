# Continue Work on Room Booking

Start here when switching Codex chats or moving to another computer.

## What to review first

1. Open the [Room Booking V1 board](https://github.com/users/JuanitoSuperStar/projects/2/views/1). Look in **In Progress** and **In Review** for work already under way, then in **Todo** for the next agreed ticket.
2. Open the relevant issue. Read its description and latest updates for the acceptance checks, decisions, blockers, and the next action. Follow its pull request for the branch, file changes, and CI results.
3. Check the local checkout with `git status --short --branch`. Compare it with the issue or pull request before editing. On a new computer, clone the private repository with your GitHub account and open that clone as the local project in Codex.
4. Read the [V1 acceptance criteria](v1-acceptance-criteria.md) for the agreed product behavior. For booking creation, also read the [create-booking contract](api/create-booking.md).

## Foundation handoff

The foundation is in [PR #1](https://github.com/JuanitoSuperStar/room-booking/pull/1), on branch `chore/monorepo-foundation`. The [foundation CI run](https://github.com/JuanitoSuperStar/room-booking/actions/runs/49966153859) passed the build, smoke test, and Docker Compose startup. Check the PR for results on later commits.

The next hands-on check is [issue #2](https://github.com/JuanitoSuperStar/room-booking/issues/2). On the computer with Docker, use the PR branch while it is open, or use `main` after the foundation is merged. Start it with `docker compose up --build`, try the web app and Swagger UI, and record the tested commit and result in the issue.

## V1 roadmap

Review and validate the foundation, then work through PostgreSQL setup, sign-in and sign-out, room availability, booking creation, viewing and canceling your own bookings, and the portfolio demo. Define each ticket's scope and acceptance checks when it becomes the next agreed piece of work.

## Record progress before switching contexts

- Push the relevant commits to the working branch so the other computer can retrieve them.
- Update the issue with what is done, what was verified, and the next action. Link any follow-up bug or refactor that needs its own issue.
- Use the board for status and priority. Use the issue for progress notes and the pull request for code review and CI evidence.
- See the [ticket workflow](TICKET_WORKFLOW.md) for area and type labels and when to involve the architect, developer, and code reviewer.
