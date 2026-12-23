# User management API

The directory uses the Room Booking Keycloak realm extension described in the [approved security boundary](../v2/administrator-access.md#keycloak-boundary). The session reader retains its separate read-only Admin API grants. The dedicated directory writer receives only the extension access role. The directory is enabled by default. Setting `KEYCLOAK_DIRECTORY_ENABLED=false`, rerunning the Keycloak configuration and restarting the API suspends directory commands and reads and disables the writer client. An otherwise authorized request receives HTTP 503.

The user-management endpoints implement the approved [administrator access design](../v2/administrator-access.md). Sign in as an administrator through Keycloak with MFA. The browser uses the application session cookie. An employee-only session receives HTTP 403, and an invalid or revoked session receives HTTP 401.

The API never expects browser-supplied credentials, Keycloak user IDs, arbitrary roles, or verification flags. It returns application user UUIDs. Username, role, address verification and account status come from Keycloak. Historical bookings, notifications and their read state are preserved after disable. Existing future reservations remain occupied.

## Read users

`GET /api/admin/users?q=ana&role=employee&status=enabled&page=1&pageSize=20`

All parameters are optional. Search is a trimmed, case-insensitive literal substring of username, full name or email, from 1 to 100 characters. Role is `employee` or `administrator`. Status is `enabled` or `disabled`. Defaults are page 1 and page size 20. Page size is at most 100. Do not send request bodies or repeat query fields.

```js
const response = await fetch('/api/admin/users?q=ana&page=1&pageSize=20')
console.log(response.status, await response.json())
```

```json
{
  "items": [
    {
      "userId": "23a81be4-6d2c-42ea-924e-66859aee8832",
      "username": "ana.rivera",
      "firstName": "Ana",
      "lastName": "Rivera",
      "email": "ana@example.test",
      "emailVerified": true,
      "role": "employee",
      "enabled": true,
      "setupPending": false
    }
  ],
  "page": 1,
  "pageSize": 20,
  "total": 1
}
```

The result is ordered by normalized username and UUID. The total is calculated from the same result set. Missing legacy names and email addresses may be null. A page outside the range returns an empty list.

`GET /api/admin/users/{userId}` provides the same fields plus the current opaque version, future booking count and current allowed actions. Send no extra query parameters or body.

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

Future booking count includes uncanceled bookings starting after the database clock. Allowed actions are recalculated from the current account state. Possible action names also include `enable`, `demote` and `resendSetup`. Restrictions explain unavailable actions, including self-protection, last administrator protection, email cooldown and account eligibility.

## Changes

All commands require the exact application Origin, JSON content type and a single UUID `Idempotency-Key` header. Browser fetch supplies Origin and the application session cookie. Generate a fresh key for each new intent and reuse the same key for an identical retry. Use the last fetched user version for every command except creation. Requests accept only the fields listed here.

```js
const operationId = crypto.randomUUID()
const response = await fetch('/api/admin/users', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Idempotency-Key': operationId
  },
  body: JSON.stringify({
    username: 'ana.rivera',
    firstName: 'Ana',
    lastName: 'Rivera',
    email: 'ana@example.test'
  })
})
console.log(response.status, await response.json())
```

| Method and path | Example body |
| --- | --- |
| POST /api/admin/users | `{"username":"ana.rivera","firstName":"Ana","lastName":"Rivera","email":"ana@example.test"}` |
| PATCH /api/admin/users/{userId}/profile | `{"version":"v7-b3af19c9","firstName":"Ana María"}` |
| PATCH /api/admin/users/{userId}/profile | `{"version":"v7-b3af19c9","email":"ana.r@example.test","confirmEmailChange":true,"reason":"Verified office address correction"}` |
| PUT /api/admin/users/{userId}/status | `{"version":"v7-b3af19c9","enabled":false,"reason":"Employment ended"}` |
| PUT /api/admin/users/{userId}/status | `{"version":"v8-0207a315","enabled":true,"reason":"Rejoined the office"}` |
| PUT /api/admin/users/{userId}/role | `{"version":"v7-b3af19c9","role":"administrator","reason":"Appointed office lead"}` |
| PUT /api/admin/users/{userId}/role | `{"version":"v9-8cf01c8a","role":"employee","reason":"Office rotation ended"}` |
| POST /api/admin/users/{userId}/credential-email | `{"version":"v7-b3af19c9","purpose":"reset","reason":"Employee requested help"}` |
| POST /api/admin/users/{userId}/credential-email | `{"version":"v1-566a9510","purpose":"setup","reason":"Invitation expired"}` |

Usernames are normalized to lowercase and require 3–80 letters, numbers, dots, underscores or hyphens. Names are trimmed and require 1–80 characters. Email must be one valid address of at most 254 characters and is normalized to lowercase. Reasons are trimmed, 5–200 characters, and must contain no control characters. Keep reasons non-sensitive.

Profile edits require at least one name or address field. Changing an address requires confirmation and a reason, and resets address verification. Name-only changes omit both fields. Usernames are immutable. Account access and role changes revoke affected application and provider sessions and require a fresh sign-in. Administrators cannot edit their own account or issue credential emails for administrators. Promotion requires verified eligibility and a last-usable-administrator safeguard applies to loss of administrative access.

Setup and reset messages are Keycloak action emails with a 15-minute lifespan. The operation reports the request outcome, rather than claiming delivery or completion. In local development use the Mailpit inbox at `http://localhost:8025` (or the configured local Mailpit port). Keep the inbox private and use disposable test addresses.

## Operation receipts

A verified create returns HTTP 201 with the application user resource in the Location header. Other verified commands return HTTP 200.

```json
{
  "operationId": "98d1f87b-606a-4fa0-8beb-dcdbc3ac767e",
  "userId": "23a81be4-6d2c-42ea-924e-66859aee8832",
  "state": "completed",
  "email": "requested"
}
```

Email is null when unrelated. Email can be `requested`, `failed`, or `unknown`. A failed setup email does not undo otherwise successful account provisioning. A time-out or ambiguous write may require reconciliation.

HTTP 202 indicates an operation that still requires reconciliation. The Retry-After header supplies the polling interval in seconds.

```json
{
  "operationId": "98d1f87b-606a-4fa0-8beb-dcdbc3ac767e",
  "userId": null,
  "state": "pending",
  "email": null
}
```

`GET /api/admin/operations/{operationId}` returns HTTP 200 and the current receipt for the initiating administrator. Possible receipt states are `pending`, `completed`, `needs_review`, and `failed`. A failed receipt includes a sanitized `error` object. Poll pending operations, stop on terminal states, and consult the recorded operation reference when reconciliation is required. Reuse the same operation UUID for an identical retry after a lost response. A different payload with the same key returns HTTP 409.

## Errors

All directory errors have a machine-readable code and human-readable message, and responses use Cache-Control no-store.

```json
{
  "code": "LAST_ADMIN",
  "message": "Another administrator must sign in successfully before this change."
}
```

| HTTP status | Codes | Recovery |
| --- | --- | --- |
| 400 | INVALID_REQUEST | Correct the request data, identifier, fields, content type or operation key. |
| 401 | AUTHENTICATION_REQUIRED | Sign in again. |
| 403 | ADMIN_REQUIRED, INVALID_ORIGIN, SELF_PROTECTED, PROTECTED_ACCOUNT | Return to the workspace or contact an identity operator. |
| 404 | USER_NOT_FOUND, OPERATION_NOT_FOUND | Refresh the requested resource. Unknown and out-of-scope targets share the same response. |
| 409 | USERNAME_TAKEN, EMAIL_TAKEN, STALE_USER, LAST_ADMIN, ACTION_UNAVAILABLE, CHANGE_IN_PROGRESS, IDEMPOTENCY_CONFLICT | Correct the conflict or reload details and reconfirm. |
| 429 | EMAIL_COOLDOWN | Respect the Retry-After interval before retrying. |
| 502 | DIRECTORY_ERROR, EMAIL_REQUEST_FAILED | A known provider failure occurred. Check configuration and read the current receipt. |
| 503 | IDENTITY_UNAVAILABLE | Verification or directory lookup is unavailable. Retry safely. |

The Swagger UI at `/api/docs` contains per-route examples, schemas, parameters and errors.

## Operator recovery

Keep the operation encryption key available throughout a recovery. Suspend application instances and establish that the provider has finished any outstanding requests before resolving an operation. Enable the dedicated writer for the operator recovery process while the application instances are stopped. Inspect the redacted operation state, then verify the exact identity, role, profile and required actions in Keycloak. For an access change or incomplete creation, end the affected provider sessions and keep the local access block in place until reconciliation commits. The operator may need to restore the original or intended provider state using separate operator credentials.

After the lease expires, run the recovery process from the application container with its configured database and provider credentials. Use a non-sensitive reason and explicitly acknowledge that the provider is quiescent.

```sh
docker compose run --rm --no-deps --entrypoint node app apps/api/dist/admin/operator-recovery.js inspect <operation-id>
docker compose run --rm --no-deps --entrypoint node app apps/api/dist/admin/operator-recovery.js resolve <operation-id> complete --confirm-quiescence 'Verified provider state'
docker compose run --rm --no-deps --entrypoint node app apps/api/dist/admin/operator-recovery.js release-email-hold <user-id> --confirm-quiescence 'Verified no outstanding email request'
```

Use `fail` in place of `complete` only when the prior state is verified. An identified creation must be reconciled while preserving its immutable identity. When an invitation may have been issued and the employee has already completed its credential actions, recovery accepts verified progress of those actions while requiring the identity, role and other profile fields to match. Setup still requires a successful Room Booking sign-in. An uncertain email remains recorded as unknown, with its hold released only upon separate operator confirmation. Releasing that hold starts a fresh 15-minute cooldown. Recovery appends audit records and does not send provider writes or emails.
