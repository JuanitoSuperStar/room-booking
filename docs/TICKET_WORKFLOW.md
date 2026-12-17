# Ticket Workflow

Use the [Room Booking V1 board](https://github.com/users/JuanitoSuperStar/projects/2/views/1) to see priorities and status. Use each issue to record its objective, acceptance checks, decisions, test results, and linked pull request.

## Label each issue

Use one type label, one priority label, and the area labels that match the work. An issue can span more than one area.

| Area label | Use it for |
| --- | --- |
| `area: api` | HTTP contracts, backend behavior, or booking rules |
| `area: frontend` | Web UI, client state, or browser behavior |
| `area: infrastructure` | PostgreSQL, containers, CI, or local setup |

## Set priority

| Priority label | Use it for |
| --- | --- |
| `priority: high` | Work that unblocks the next stage or needs prompt attention |
| `priority: medium` | Planned V1 work or a useful follow-up |
| `priority: low` | An improvement that can wait while V1 advances |

Record dependencies in the issue. Take work that is ready to start, then use priority to choose among ready tickets. Revisit priority when new findings or dependencies change the order.

## Choose a workflow

| Type label | Steps and evidence |
| --- | --- |
| `type: feature` | Agree on acceptance checks. Ask the architect to review schema, API, ownership, or module-boundary changes when relevant. The developer implements and tests. The code reviewer checks the diff against the acceptance criteria. |
| `type: bug` | Record the observed behavior, expected behavior, and evidence. The developer fixes it and adds a regression check. Ask the architect when the fix changes a shared contract or invariant. The reviewer checks the fix and test. |
| `type: refactor` | State the internal improvement and the behavior to preserve. Ask the architect when responsibilities or dependencies change. The developer refactors and runs the relevant tests. The reviewer checks that behavior stays consistent. |
| `type: design` | The architect proposes a decision, its tradeoffs, and a way to verify it. Review and agree on the proposal before starting the linked implementation ticket. |
| `type: review` | The reviewer checks the requested change or baseline, records evidence and prioritized findings, and links any follow-up implementation issues. |
| `type: verification` | Run the agreed checks and record the tested commit, results, and any environment details that affect the outcome. Link failures that need their own bug or follow-up ticket. |
| `type: documentation` | Update the instructions. The reviewer checks links, commands, and claims against the repository or observed behavior. |

The architect owns design proposals, the developer owns implementation and test evidence, and the code reviewer checks the resulting change. These roles can be assigned to subagents for a specific ticket. Discuss design decisions and review findings in the issue or pull request.

## Model assignments

The project-scoped agent files live in [`.codex/agents/`](../.codex/agents/). Use the named role when delegating a ticket.

| Agent | Model | Reasoning effort | Use |
| --- | --- | --- | --- |
| `architect` | GPT-6.3 Astra | High | Schema, contracts, invariants, or module boundaries |
| `developer` | GPT-6.2 Sol | Medium | Implement agreed features and fixes and run focused tests |
| `reviewer` | GPT-6.2 Sol | Medium | Routine pull request review and acceptance checks |

Request a separate high-effort review with GPT-6.3 Astra when a change affects authentication, authorization, transactions, or overlapping bookings. Model choices are stored with the project so a new Codex chat can use the same assignments when the models are available.

## Update the board

1. **Todo.** Agree on the scope, acceptance checks, and dependencies.
2. **In Progress.** Start the agreed work. Create a branch for code or documentation changes and keep commits small. Record material progress in the issue.
3. **In Review.** Link the pull request, design proposal, or findings. Record the checks that ran and any checks still pending.
4. **Done.** Record the outcome when the work is accepted. For an implementation issue that the pull request completes, include `Closes #<issue>` in the PR description so GitHub closes it when the PR merges into `main`. For design, review, and verification issues, record the accepted result in the issue.
