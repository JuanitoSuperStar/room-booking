# Administrator access and user lifecycle

**Approved design from [#35](https://github.com/JuanitoSuperStar/room-booking/issues/35)**

Keep Keycloak authoritative for people, credentials, email verification, enabled state and application roles. Room Booking authorizes requests, preserves ownership, and records changes. An administrator works in the same Altiplano workspace as an employee. Disabling a person ends access while preserving reservations.

## Who can do what

Use two direct, non-composite client roles on `room-booking-app`. Everyone admitted must have `employee`. An administrator also has `administrator`. Show only the highest role in Users and filter by that label. Grant neither role by default, group, realm role or composite. Reject unsupported mappings, including administrator alone. The mapper continues to emit `room_booking_roles` in the ID token.

| Capability | Employee | Administrator |
| --- | --- | --- |
| See availability and occupied intervals | Yes | Yes |
| Create, view and cancel personal reservations, read personal notifications | Own only | Own only |
| Open Administration, search users, inspect identities and future booking counts | No | Yes |
| Create an employee, edit an employee profile, request setup or reset | No | Other eligible employees |
| Enable, disable, promote or demote | No | Other eligible people, with safeguards below |
| See someone else's titles, inbox, preferences, credentials or sessions | No | No |
| Change own access, delete, impersonate or assign infrastructure roles | No | No |

This grants no room, schedule, audit browsing or on-behalf booking powers. [#39](https://github.com/JuanitoSuperStar/room-booking/issues/39) must specify any exceptions before implementation. An employee without access to Administration gets a forbidden screen on direct navigation. The API enforces every decision independently.

## Identity and rollout

Preserve the existing unique `employees(oidc_issuer, oidc_subject)` pair and local UUID. Require the public OIDC issuer and Keycloak's standard public subject for the local realm, with no pairwise or custom subject mapper. Verify in integration that the Admin API user ID equals the signed `sub`. Use the configured issuer plus that immutable ID for provisioning and reconciliation. Never attach a username or email match to an employee. Changing the issuer, including its public port, requires an explicit identity migration. A replacement subject gets a new UUID.

1. **Fresh and upgraded installations.** Update the realm import and the existing [configuration job](../../infrastructure/keycloak/configure-client.mjs). [Startup import skips an existing realm](https://www.keycloak.org/server/importExport). Reconcile missing roles, mapper, service clients and policies by stable ID, preserve unrelated settings and both Compose and Vite callback/logout allowlists. Fail on conflicting definitions. Keep registration, direct grants and implicit flow off for the application. Configure the managed Keycloak user profile so username, email and application-owned attributes can be edited only by permitted management principals. Disable self-service username edits, email changes and unmanaged attributes. Reconcile the [pinned default user profile](https://github.com/keycloak/keycloak/blob/26.8.3/services/src/main/resources/org/keycloak/userprofile/config/keycloak-default-user-profile.json#L4-L46), which permits user email edits, with this policy and keep setup/operation markers visible and editable only to the required privileged principals. Required credential and email verification actions remain available. Reconcile any operator-side identity changes before restoring access. Preserve existing user passwords, roles, IDs, booking links and read state.
2. **Local administrator.** In development only, have the setup job create `office-admin` with both roles, verified test address and a development password injected at first creation. Record a setup-owned, non-user-editable marker and the immutable ID. On rerun, validate that binding. Never promote a same-name account, reset a password, re-enable a disabled account or restore removed roles. Report collisions and a missing previously bound identity for manual recovery. Run the job in both full Compose and `npm run infra:up`.
3. **Production.** Disable demo seeding. A separate Keycloak operator enrolls the first named employee, verifies the identity and address, maps both roles and enrolls MFA. Confirm successful administrator sign-in with MFA, then establish a second administrator using the same policy. Keep an independently secured operator recovery procedure. When locked out, suspend writes, verify the named subject out of band, restore its two mappings and access, invalidate old sessions, record and review the recovery. Never auto-promote the first login.
4. **Upgrade.** Back up both databases together. Apply additive migrations, reconcile the realm and inventory existing direct employee mappings, including accounts that have never signed in. Upsert only those identities. Exclude service accounts, realm operators, unrelated and role-less users. Report orphaned local rows, preserve their references and deny access. Invalidate V1 sessions and unfinished sign-ins at cutover. Verify both V1 employees before enabling management writes. Avoid a mixed V1/V2 rollout that bypasses revocation. On failure keep writes off, reconcile outstanding commands, and restore matching backups if needed.

## Keycloak boundary

Keep the [OIDC flow](../api/authentication.md) separate from management. The interactive client has no service account. Use confidential service clients with only client credentials enabled, full scope off, explicit scope mappings and short-lived access tokens held in server memory. The current master-admin bootstrap credentials belong solely to provisioning. The application never receives them. Use a secret store in deployment, TLS, a fixed realm and backchannel, bounded timeouts and no redirects. Keep the canonical issuer independent of internal Docker DNS.

The pinned Keycloak 26.8.3 fine-grained admin permissions v2 model is retained for the read-only session service from #36. During #37 verification, overlapping Users permissions denied legitimate reads, while granting `manage` without the explicit reset-password restriction also allowed direct credential replacement. Keycloak rejected changing the authorization decision strategy of the special admin-permissions client. The approved alternative is a dedicated [realm REST extension](https://www.keycloak.org/docs/26.8.3/server_development/#_extensions_rest) compiled against the pinned server distribution.

| Principal | Permissions to configure and test |
| --- | --- |
| Session reader in #36 | Users `view` and application-client `view` via fine-grained admin permissions. Read the profile, direct and effective application mappings and online sessions by ID through the [versioned Admin REST API](https://www.keycloak.org/docs-api/26.8.3/rest-api/index.html). Actual writes remain forbidden. |
| Directory writer in #37 | Dedicated confidential client `room-booking-directory-writer`, issuing short-lived access tokens with its own audience and the non-composite client role `directory-access`. The writer uses only the extension under `/realms/room-booking/room-booking-directory`. It receives no Admin API audience or realm-management grants. |

The extension validates the bearer token with Keycloak's own authentication manager, then checks the exact realm, audience, client, linked service account, token role and live role mapping. It resolves the two application roles by their configured names and rejects unsupported or inherited application mappings and protected service/realm-management principals on every operation. Its profile and role operations use an explicit field and role allowlist. Role-less writes are limited to granting employee to disabled, marked provisioning identities. Protected exact-lookups return only collision information.

The extension provides bounded directory pages, user detail by immutable ID, disabled account creation, profile and status changes, the two application role operations, session listing and logout, and fixed-purpose credential emails. It exposes no generic administration proxy, direct password write, credential enumeration, impersonation, or user deletion. The Keycloak setup job verifies a writer token can read the extension and cannot read the Admin API. Test all positive and negative grants against the pinned image in both fresh and existing realms. The application retains the PostgreSQL transaction, authorization, verified sign-in, last-administrator, cooldown and audit rules. Keep internal IDs and provider errors off the browser.

## Authorization and session revocation

Keep PKCE S256, state, nonce, validated issuer, audience and signature, cookie rotation, HttpOnly, SameSite=Lax, Secure on HTTPS, and the eight-hour maximum. Give each employee an access row in PostgreSQL with a monotonic generation, blocked flag, completed-transition cutoff and last successful administrator sign-in generation. Associate server sessions with employee UUID and generation, the validated roles and Keycloak session ID and verified authentication assurance. Require a configured Keycloak level of assurance of 2 (password plus OTP or an approved equivalent) for every administrator session, in development and production. Configure a browser step-up flow as described in the [Keycloak administration guide](https://www.keycloak.org/docs/26.8.3/server_admin/). A validated administrator token without the required signed `acr` starts one fresh authorization attempt requesting that essential ACR, bound to the initial issuer and subject. Reject persistent insufficient assurance or a different identity, then offer a new sign-in. Require enrollment of the second factor in Keycloak when necessary. Never issue local administrator sessions until the signed token establishes the required assurance. Keep the logout ID token server-side. Index the employee-to-session lookup.

* On callback, compare the signed roles to both live direct and effective application-client mappings, verify enabled status and that the signed `sid` belongs to an online Keycloak session for this user and client. Verify that binding against the pinned realm. Store the server-side initiation time with every authorization attempt. Request fresh authentication using `max_age=0` and validate the signed `auth_time` as specified by [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html#AuthRequest). Capture the generation before the live check and recheck it under lock when issuing the session. Require both the attempt initiation and the verified authentication time to be strictly after the last completed access transition. Compare integer-second authentication times conservatively against the stored cutoff, with synchronized provider and database clocks. Reject a blocked account, stale callback, unsupported mappings or inherited application roles (direct and effective sets must agree) and allow a new sign-in. This also rejects an old authorization attempt that obtains a new Keycloak session after provider logout. A role gain always requires fresh authentication with the required assurance.
* Replace every cookie-only authorization path, including booking and notification guards and the active-login shortcut. At each protected request verify the local session, generation and live enabled state, direct and effective roles and Keycloak session. Reject authorization if any group/composite drift or unexpected application role appears. Recheck local state after network calls. Reject revoked, missing or changed sessions with 401 and clear them. Fail closed on unavailable validation with 503, keeping the session for retry. This adds provider calls but avoids an authorization cache window. Local sign-out must still destroy the session during outages.
* Before changing access, lock the target access row, set blocked, advance its generation and delete all local sessions in the same transaction as the durable intent. Every protected domain mutation takes a shared lock on the actor's access row and rechecks generation and session in its write transaction. A write that wins the lock completes first. A later stale write cannot commit. Recheck reads before returning private data. A late session-store save cannot resurrect an old generation.
* After the Keycloak change, POST `users/{id}/logout` and verify the resulting state and absence of earlier sessions. Require this for either role direction, disable, enable and email replacement. Keep disabled or uncertain targets blocked. For an enabled target, unblock after the intended provider state, role mappings and logout are confirmed, even when Keycloak requires the employee to verify a new address before their next sign-in. Record the transition cutoff and require a fresh login. Pending verification restricts credential email, promotion and booking email eligibility. No API accepts browser bearer tokens. Logout cannot recall every previously minted token. For emergency console changes follow the same local block and logout procedure. Ordinary console edits are outside the app's transaction boundary. A detected role or enabled-state mismatch triggers local invalidation and reconciliation.

Ticket #36 stores access state on the existing employee row and locks that row for session finalization and protected domain changes. A new session is saved as pending and becomes authenticated only when the finalization transaction commits. Authenticated session records remain immutable so that a delayed Express save cannot restore a revoked cookie. The read-only Keycloak service checks live state and direct/effective mappings on protected requests. The setup job and session migration preserve established identities and history. The full directory inventory of accounts that have never signed in, the durable management commands and their provider logout workflow are prerequisites for enabling administrative writes in #37.

## User lifecycle

**Create.** The administrator verifies the intended employee and mailbox against the office directory. Create a disabled Keycloak user without credentials, with a globally unique server-generated, admin-only creation marker linked to the operation, unverified email and required actions `VERIFY_EMAIL` and `UPDATE_PASSWORD`. Resolve the created ID from the response and verify the marker. Map employee only, persist the stable association, verify it and enable the account. Then request setup by email. Keep setup pending until required actions are complete and the first verified Room Booking sign-in succeeds. Existing V1 accounts are established, never treated as invitations. No bulk setup messages on migration.

**Credentials.** In both development modes route Keycloak SMTP to Mailpit on the private network, with its inbox bound to loopback port 8025. Use test addresses and disposable data. In production use authenticated TLS SMTP configured in Keycloak. Call the extension’s `POST /users/{id}/credential-email` with `{"purpose":"setup"}` or `{"purpose":"reset"}`. The extension issues a Keycloak action token with a fixed 900-second lifetime and the selected allowlisted actions (`VERIFY_EMAIL` and `UPDATE_PASSWORD` for setup, `UPDATE_PASSWORD` for reset). No redirect or action list is accepted from the caller. The person sets their own password on Keycloak. Show “Email requested” after 204. Delivery and credential completion are separate outcomes. Never generate a temporary password or expose an action link in Room Booking.

Only resend setup for a pending, enabled employee whose initial password action is still outstanding. Once the action is completed, the employee must successfully sign in to finish setup. Reset requires an established, enabled employee with a verified address and no outstanding password action. Disabled accounts cannot receive either email. Wait until the previous 15-minute link window closes before resending, changing address, promoting or re-enabling after a disable. An ambiguous send starts the cooldown from the latest plausible issuance time. If a bound on issuance cannot be confirmed, retain the applicable account-action restrictions and require operator reconciliation. Never assume a new request or session logout invalidates old links. A reset request alone does not change credentials or contain a compromise. For suspected compromise disable immediately and use operator recovery.

**Edit.** Another employee's first and last names can change. Username is immutable. An address replacement requires an established employee, verified office identity, explicit confirmation and a reason. Set `emailVerified=false` and require `VERIFY_EMAIL`, preserving unrelated actions and attributes. End sessions. Keep self-service password recovery off. Require sign-in with the existing credential, verification of the replacement and successful return to the application before allowing reset, promotion or booking mail. A bad invitation address, missing credential or administrator profile correction goes to the identity operator. No administrator can mark mail verified.

**Roles and status.** Self is read-only. Another administrator can be demoted or disabled, or enabled if disabled. Profile changes and credential emails for administrators are prohibited. Only promote an enabled, verified employee who has completed sign-in and has no pending action. Preserve both mappings on disable and restore no removed mapping on enable. Require a reason for role changes, enable, disable, changed address and manual credential emails.

**Retention.** Keep disabled identities, all booking history, inbox events, read state and preferences without automatic expiry. Preserve existing future reservations and their occupancy. Display the affected count before disable. No automatic cancellation, reassignment or disclosure of titles. Re-enable restores access to the same records. For [#46](https://github.com/JuanitoSuperStar/room-booking/issues/46), resolve the current address by issuer and subject immediately before sending. Require an enabled, unblocked employee with completed setup and a verified, unchanged address. Invalidate queued recipients on changes, suppress ineligible mail and defer on provider uncertainty. Never redirect historical mail to the new address. Credential emails are independent of booking preferences.

## Concurrent changes and recovery

For this small office, serialize user-management commands across application instances. A single durable PostgreSQL coordination row points to the active operation. Normal booking traffic uses only the employee access lock. Do not hold a database transaction open during provider calls.

1. Authenticate the actor and reserve the operation under the coordination lock. Record the actor, client-supplied operation UUID, target, action, request fingerprint, expected version and phase. Enforce uniqueness on actor and UUID. Reserve a separate globally unique server-generated creation marker for provider recovery. Actor-scoped idempotency keys identify the actor-scoped operation. An identical replay returns the recorded outcome after current authorization. Different input with that key returns 409. A competing command receives 409 and must refresh.
2. With the reservation held, reread actor and target from Keycloak. Compare the version against a server-generated digest of editable state, effective eligibility and local revision. For disable include the current future count. Recheck under local locks before blocking the target. Account for concurrent booking writes by counting after the lock is obtained. A stale confirmation fails without an upstream write.
3. **Last usable administrator.** Before any loss of administrator access verify a different enabled, unblocked human with both explicit roles, verified address, no outstanding required action, and successful MFA-verified administrator sign-in in the current generation. An untested promotion cannot be the only fallback. Check the actor again after serialization. Deny self-changes and fail closed on incomplete checks. Two administrators cannot concurrently disable or demote each other. Password possession and external lockouts cannot be inferred from role membership, so retain independent operator recovery.
4. Commit intent and any local block before the first external write. Record each phase, perform only the intended operation and read back the resulting profile and mappings. Complete local state and audit in one transaction. Release the reservation only on a known outcome. A verified account with a failed or uncertain setup email remains pending setup. Report that separately and allow an explicit resend after cooldown.
5. Bound calls to five seconds. Retry safe reads twice with backoff and jitter, refresh an expired service token once, and honor upstream throttling. After a timeout, crash or lost acknowledgement, resume from the operation record. Reconcile by immutable ID or, for an interrupted create, exact username **and** the non-editable operation marker. Never adopt a collision. Compare old, intended and actual state. A timed-out call can still reach Keycloak after a read-back, so an unchanged profile is insufficient evidence of failure. Confirm that the previous writer and provider request are quiescent before completing or issuing any contradictory mutation. Retry only proven missing safe steps after quiescence, and keep partially provisioned identities disabled or locally blocked. Never automatically resend email or repeat an ambiguous create.
6. A single recovery worker claims pending work under the same coordination lock. Use a worker lease and compare-and-set phase updates to claim work. A lease or elapsed HTTP timeout does not fence upstream mutations. After uncertain writes, recover only when the previous writer has stopped and the prior provider request is known to have completed. Otherwise keep the reservation and block, return `needs_review` and route the request to the operator. Recheck authorization before further grants. If the actor has lost access, the state diverges or recovery is ambiguous, retain the block and route to an operator. Report pending work without claiming success. An operator reconciles the provider and local state by operation ID and records the resolution. A restart or expired lease alone never clears the safeguard.

Store only required recovery data, encrypted where it includes profile values. Purge transient inputs on completion. Retain a non-secret operation receipt for replay. Append an audit event on intent, denial, partial outcome, completion and recovery, with UTC timestamp, operation ID, actor and target UUIDs when available, action, changed field names, role/status transitions, reason and sanitized outcome code. Use an append-only database writer with no runtime update/delete grants. Exclude names, addresses, raw search terms, booking details, secrets, cookies, tokens, SMTP content and provider bodies from logs and audit. Prompt for a non-sensitive reason and reject control characters. Preserve audit records for the future restricted review in #44. No user-facing audit endpoint is added here.

## Proposed API and Swagger examples

Use the existing `roomBookingSession` cookie security scheme at `/api/docs`. Send `Cache-Control: no-store` for successes and errors. Preserve the [authentication error shapes](../api/authentication.md), including `{"statusCode":401,"message":"Unauthorized"}` on `GET /api/auth/me`. If the identity service cannot be checked, return 503 with `{"statusCode":503,"message":"Identity verification is unavailable.","error":"Service Unavailable"}`.

### Session · #36

`GET /api/auth/me` → 200

```json
{
  "employeeId": "a1b2c3d4-9876-4321-8765-123456789abc",
  "displayName": "Eva Rojas",
  "roles": ["employee", "administrator"],
  "permissions": ["users:read", "users:manage"]
}
```

An employee has `roles: ["employee"]` and `permissions: []`. These permissions describe administrative features. Existing employee operations still require the employee role and ownership checks. Fall back to username when a display name is missing. Derive permissions server-side. Never expose a management token or use client-provided roles as authorization.

### Directory · #37

All `/api/admin` operations require an active administrator. Check session, permission and exact configured `Origin` on mutations before parsing input or revealing target existence. Reads require no Origin. Reject unknown or repeated fields, malformed path encoding, non-UUID IDs, GET bodies and unexpected query parameters. Use application UUIDs for `userId`.

`GET /api/admin/users?q=ana&role=employee&status=enabled&page=1&pageSize=20` → 200

```json
{
  "items": [{
    "userId": "23a81be4-6d2c-42ea-924e-66859aee8832",
    "username": "ana.rivera",
    "firstName": "Ana",
    "lastName": "Rivera",
    "email": "ana@example.test",
    "emailVerified": true,
    "role": "employee",
    "enabled": true,
    "setupPending": false
  }],
  "page": 1,
  "pageSize": 20,
  "total": 1
}
```

All parameters are optional. Default to page 1 and size 20, with positive integers and size at most 100. Omit a filter for all values. Roles are `employee` or `administrator`, statuses `enabled` or `disabled`. Trim `q` to 1–100 characters and use case-insensitive literal substring matching on username, full name or email. For V2's small directory fetch the managed identities in bounded batches, verify mapping and profile visibility, filter and sort by normalized username then UUID before pagination. Calculate totals from that same result. Return an empty array on an empty page. Missing legacy names or email are nullable. Never return a misleading partial directory on upstream failure.

`GET /api/admin/users/23a81be4-6d2c-42ea-924e-66859aee8832` → 200

```json
{
  "userId": "23a81be4-6d2c-42ea-924e-66859aee8832",
  "username": "ana.rivera",
  "firstName": "Ana",
  "lastName": "Rivera",
  "email": "ana@example.test",
  "emailVerified": true,
  "role": "employee",
  "enabled": true,
  "setupPending": false,
  "version": "v7-b3af19c9",
  "futureBookingCount": 2,
  "allowedActions": ["editName", "changeEmail", "disable", "promote", "sendReset"],
  "restrictions": []
}
```

Count uncanceled reservations with start strictly after the database clock through a count-only query. The other possible actions are `enable`, `demote` and `resendSetup`. Restriction codes explain unavailable actions, for example `["SELF_PROTECTED","LAST_ADMIN"]`. Recheck every action on submission.

### Commands · #37

Require `Content-Type: application/json` and an `Idempotency-Key` UUID generated once per intent. Except for create, require the detail's opaque `version` in the body. Use a fresh key after editing or reconfirming. Validate a username against `^[A-Za-z0-9._-]{3,80}$` and normalize it to lowercase. Require trimmed nonempty names up to 80 characters and one valid email address up to 254 characters. Enforce unique usernames and addresses within Keycloak. Reasons are 5–200 trimmed characters. Reject credential fields, arbitrary roles, identity keys and verification flags.

```http
POST /api/admin/users HTTP/1.1
Origin: http://localhost:3000
Content-Type: application/json
Idempotency-Key: 98d1f87b-606a-4fa0-8beb-dcdbc3ac767e

{"username":"ana.rivera","firstName":"Ana","lastName":"Rivera","email":"ana@example.test"}
```

The browser supplies the session cookie and Origin. Use the Vite origin for split development. A verified creation returns 201 with a `Location` header pointing to the detail resource.

```json
{
  "operationId": "98d1f87b-606a-4fa0-8beb-dcdbc3ac767e",
  "userId": "23a81be4-6d2c-42ea-924e-66859aee8832",
  "state": "completed",
  "email": "requested"
}
```

Use these paths relative to `/api/admin/users/{userId}`. Profile requires at least one editable field. An email replacement requires `confirmEmailChange: true` and a reason. Omit both for name-only changes. The server chooses the Keycloak action from setup state and rejects mismatched requests.

| Method and path | Example JSON body |
| --- | --- |
| `PATCH /profile` | `{"version":"v7-b3af19c9","firstName":"Ana María"}` |
| `PATCH /profile` | `{"version":"v7-b3af19c9","email":"ana.r@example.test","confirmEmailChange":true,"reason":"Verified office address correction"}` |
| `PUT /status` | `{"version":"v7-b3af19c9","enabled":false,"reason":"Employment ended"}` |
| `PUT /status` | `{"version":"v8-0207a315","enabled":true,"reason":"Rejoined the office"}` |
| `PUT /role` | `{"version":"v7-b3af19c9","role":"administrator","reason":"Appointed office lead"}` |
| `PUT /role` | `{"version":"v9-8cf01c8a","role":"employee","reason":"Office rotation ended"}` |
| `POST /credential-email` | `{"version":"v7-b3af19c9","purpose":"reset","reason":"Employee requested help"}` |
| `POST /credential-email` | `{"version":"v1-566a9510","purpose":"setup","reason":"Invitation expired"}` |

Successful updates return 200 with the same receipt shape. Use `email: null` when no mail is involved. For an otherwise successful create, `email: "failed"` or `"unknown"` signals that setup still needs attention. For standalone email requests report a definite provider failure as 502. An ambiguous send returns a completed request receipt with `email: "unknown"` and a warning. It must never display as successful delivery.

When the final account state remains uncertain, return 202 and `Retry-After: 3`.

```json
{"operationId":"98d1f87b-606a-4fa0-8beb-dcdbc3ac767e","userId":null,"state":"pending","email":null}
```

Poll `GET /api/admin/operations/98d1f87b-606a-4fa0-8beb-dcdbc3ac767e` as the initiating administrator. Return 200 with the current receipt, using `state: "pending"`, `"completed"`, `"needs_review"` or `"failed"`. For failure include `error` in the shape below. Stop polling on a terminal result and provide a manual refresh or support reference for unresolved work. If a response is lost, look up that UUID before resubmitting with the same key.

### Administration errors

```json
{"code":"LAST_ADMIN","message":"Another administrator must sign in successfully before this change."}
```

| HTTP | Machine codes | Recovery |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | Correct ID, filters, fields, reason, version, media type or operation key. |
| 401 | `AUTHENTICATION_REQUIRED` | Clear private views and sign in again. |
| 403 | `ADMIN_REQUIRED`, `INVALID_ORIGIN`, `SELF_PROTECTED`, `PROTECTED_ACCOUNT` | Return to the workspace or contact an operator. |
| 404 | `USER_NOT_FOUND`, `OPERATION_NOT_FOUND` | Unknown and out-of-scope targets share the same response. |
| 409 | `USERNAME_TAKEN`, `EMAIL_TAKEN`, `STALE_USER`, `LAST_ADMIN`, `ACTION_UNAVAILABLE`, `CHANGE_IN_PROGRESS`, `IDEMPOTENCY_CONFLICT` | Correct the conflict or reload and reconfirm. |
| 429 | `EMAIL_COOLDOWN` | Respect `Retry-After` in seconds. |
| 502 | `DIRECTORY_ERROR`, `EMAIL_REQUEST_FAILED` | Provider rejected the operation or returned an invalid response. Check configuration. |
| 503 | `IDENTITY_UNAVAILABLE` | Verification or directory lookup unavailable. Retry safely. |

Document per-route schemas, examples, headers and applicable errors in Swagger. Upstream credential or policy failures never appear as a browser authentication error. Reserve 502/503 for known failures without an unresolved write.

## Altiplano flow · #38

Review the [interactive Users and roles prototype](users-preview.html) with sample data. In #36, use the existing employee navigation and show Administration only to authorized users. Expose the protected entry and account role, then connect it to `/admin/users` when the directory ships. Include the route in the web server's deep links and the allowlisted sign-in return path.

Open `docs/v2/users-preview.html` directly in a browser from the checkout. Installed workspace dependencies provide the Instrument typefaces. The preview uses local sample accounts and supports the light and dark Altiplano palettes. The workspace fills the viewport with no outer application frame or maximum-width cap, following the full-viewport layout in [#49](https://github.com/JuanitoSuperStar/room-booking/issues/49). The navigation reflows on narrow devices. Confirmation dialogs keep their bounded overlay.

![Altiplano administrator directory with search and filters](screenshots/users-directory.jpg)

| Access confirmation | Mobile directory | Mobile details (light theme) |
| --- | --- | --- |
| ![Disable account confirmation and retained booking count](screenshots/disable-account.jpg) | ![Responsive user list](screenshots/users-mobile.jpg) | ![Responsive profile and access controls](screenshots/user-detail-mobile.jpg) |

* Search, filter and page through the directory. Reset to the first page on a filter change. Use a table on desktop and labeled, stacked records on narrow screens. Open details with current allowed actions and explanations for restrictions. Keep pending setup and unverified email separate from enabled status.
* Use the shared labeled dialog, focus trap, Escape and return focus. Keep inputs on correctable errors. Confirm the target, consequence and reason before changing access. Show retained future bookings and session impact. Disable repeat submission while waiting. After a confirmed change reload the affected records. Distinguish requested, failed and uncertain mail in feedback.
* Provide loading, no users, no matches, retry, stale data, pending reconciliation and forbidden states. Recheck identity on focus, restored pages and account changes. Hide private content during checks, abort stale requests, and purge directory state on logout, revocation or permission loss. Do not persist user records or search terms in browser storage.

## Evidence required before release

| Area | Test and expected outcome |
| --- | --- |
| Installation | Fresh and V1 volumes, full and split startup, repeated setup, colliding username, removed mapping and disabled seed. Preserve existing UUIDs, credentials, roles, bookings and inbox state. |
| Authorization | Test anonymous, both employees, administrator, administrator-only mapping, inherited role, mismatched direct/effective mapping, service principal and revoked cookies via direct HTTP. Verify role filters, body allowlists, malformed IDs, missing/foreign Origin, no-store and Swagger examples. Verify employee and administrator MFA behavior, step-up after promotion and denial when signed assurance is missing or insufficient. |
| Service permissions | Exercise real 26.8.3 clients. Reader sees only required mappings and cannot write. Writer can manage office users and send action emails. Verify denial of arbitrary role mapping, impersonation, direct password replacement and changes to protected principals. Verify the adapter exposes no user deletion. |
| Session races | Two browsers and two API instances. Race disable or demotion with booking creation, cancellation, an old callback, an authorization initiated before the transition that obtains a new provider session afterward, a delayed session save and another administrator's change. Check local and Keycloak logout, stale-cookie rejection, fresh promotion sign-in and the last-usable rule. |
| Lifecycle | Test duplicate identity, name and address edits, wrong mailbox, profile permission bypass from the Keycloak account console, unverified and disabled reset denial, Mailpit setup/reset, expired links and cooldown. Verify future occupancy, history and inbox survive disable and re-enable. |
| Recovery and audit | Inject timeouts before and after each provider write, token expiry, SMTP failure, lost replies and worker restart. Replay same and different payloads. Hold a delayed upstream mutation beyond a lease and ensure contradictory writes remain blocked. Verify no duplicate user, unintended grant or silent resend. Inspect audit ordering, redaction, immutable history and operator resolution. |
| Workspace | Check keyboard-only and mobile flows, filters, pagination, verification messages, stale forms, pending outcome, forbidden deep links and account switching. Confirm V1 employee flows still pass. |

The prototype illustrates interaction only. Approval of this proposal precedes implementation in #36–#38. Verify the provider policies and the session binding with a live realm before relying on either in deployment.

### Proposal verification

- The standalone preview passed browser checks for search, role and status filters, empty results, user details, duplicate email validation, account disable and enable, promotion and demotion, reset cooldown, employee creation, uncertain writes and forbidden access.
- The preview passed desktop and mobile layout checks at 1100, 390 and 320 pixels, including Escape dismissal of a modal and light-theme rendering. The screenshots above were captured from the preview.
- Architecture and security review covered role inheritance, administrator MFA, stale authentication, provider-side profile controls, session invalidation, idempotency, last-administrator protection and delayed upstream outcomes. The #37 implementation uses the realm extension and tests the real Keycloak permission boundary and email actions, including the upgrade from the published V1 realm. See [PR #53](https://github.com/JuanitoSuperStar/room-booking/pull/53) for verification evidence.
