# Authentication API

Open [Room Booking](http://localhost:3000), choose **Continue with Keycloak**, and use a development account. The default credentials are for the local Compose stack.

| Username | Default password |
| --- | --- |
| `employee-one` | `employee_one_dev` |
| `employee-two` | `employee_two_dev` |
| `office-admin` | `office_admin_dev` |

Administrators hold both direct application roles, `employee` and `administrator`. On the first administrator sign-in, complete the Keycloak authenticator app (TOTP) enrollment and enter the generated code. Subsequent administrator sign-ins require the enrolled factor. Employees retain their usual password sign-in.

Use **Sign out** to end the application and Keycloak sessions. Sign in as the other employee to verify that `GET /api/auth/me` returns a different employee ID. Signing in again as the same employee returns their existing ID.

| Request | Success | Expected errors |
| --- | --- | --- |
| `POST /api/auth/login` | `303` starts a fresh Keycloak login or returns home after checking the current session. | `403` for missing or foreign `Origin`, `502` for unavailable OIDC configuration, or `503` when an existing session cannot be verified. |
| `GET /api/auth/callback` | `302` rotates the cookie and redirects home after verification. `303` initiates one administrator MFA step-up if needed. | `400` for an invalid login attempt, `401` for an unverified response or obsolete authentication, `403` for an unsupported role or insufficient MFA, or `503` when identity verification is unavailable. |
| `GET /api/auth/me` | `200` returns the verified employee ID, display name, roles and permissions. | `401` for missing, expired or revoked sessions, or `503` when identity verification is unavailable. |
| `GET /api/admin/access` | `200` returns the same profile for an administrator. | `400` for unexpected request data, `401` for invalid sessions, `403` for an employee without administrator permission, or `503` when identity verification is unavailable. |
| `POST /api/auth/logout` | `303` deletes the session, expires its cookie, and redirects the browser to Keycloak sign-out. | `401` for a missing or expired application session, or `403` for a missing or foreign `Origin` with an active session. |

The application starts a login attempt with a same-origin POST and sends the browser to Keycloak with a `303` redirect. The browser follows that redirect with GET. Keycloak returns the authorization code in the callback query, and NestJS exchanges it at the Keycloak token endpoint from the server.

Keycloak rejects invalid credentials on its sign-in page. The API verifies PKCE S256, state, nonce, issuer, audience, the ID token signature and fresh authentication time before resolving the employee by issuer and subject. An administrator must have signed Keycloak assurance level 2. The API uses a separate read-only service account to verify the enabled user, direct/effective role mappings, and online Keycloak session at each protected request. Both login and logout require the configured application origin. Keycloak returns the browser to the registered origin after sign-out.

## Request examples

Use `http://localhost:3000` for full Compose or `http://localhost:5173` for the Vite development app. Use the browser's current application origin for the URL and the `Origin` header.

### Start a login attempt

Submit an empty form from the application and let the browser follow the redirect to Keycloak.

```html
<form method="post" action="/api/auth/login">
  <button type="submit">Continue with Keycloak</button>
</form>
```

Inspect the status, redirect URL, and temporary cookie from a terminal.

```sh
curl -i -X POST -H 'Origin: http://localhost:3000' http://localhost:3000/api/auth/login
```

### Receive the Keycloak callback

The browser makes this request after successful authentication. Replace the placeholders with the provider's actual values when reading a network trace.

```http
GET /api/auth/callback?code=CODE_FROM_KEYCLOAK&state=STATE_FROM_LOGIN HTTP/1.1
Host: localhost:3000
Cookie: room_booking.sid=TEMPORARY_SESSION
```

### Check the current session

After signing in, run this in the browser console on the application page. The browser sends its own session cookie.

```js
const response = await fetch('/api/auth/me')
console.log(response.status, await response.json())
```

An employee response:

```json
{
  "employeeId": "a1b2c3d4-9876-4321-8765-123456789abc",
  "displayName": "Demo Employee One",
  "roles": ["employee"],
  "permissions": []
}
```

An administrator response:

```json
{
  "employeeId": "23a81be4-6d2c-42ea-924e-66859aee8832",
  "displayName": "Office Administrator",
  "roles": ["employee", "administrator"],
  "permissions": ["users:read", "users:manage", "rooms:read", "rooms:manage", "schedules:read", "schedules:manage", "bookings:read", "bookings:cancel", "audit:read"]
}
```

### Verify administrator access

```js
const response = await fetch('/api/admin/access')
console.log(response.status, await response.json())
```

The endpoint accepts no query parameters or request body. An invalid request from an administrator returns HTTP 400 with `{"code":"INVALID_REQUEST","message":"The administration request is invalid."}`. An employee receives HTTP 403 with `{"code":"ADMIN_REQUIRED","message":"Administrator access is required."}`. An anonymous or revoked session receives HTTP 401 with `{"code":"AUTHENTICATION_REQUIRED","message":"Sign in to access administration."}`. If live identity verification is unavailable, the endpoint returns HTTP 503 with `{"code":"IDENTITY_UNAVAILABLE","message":"Identity verification is unavailable."}`.

An unauthenticated profile request from a terminal returns `401`.

```sh
curl -i http://localhost:3000/api/auth/me
```

### Sign out

Submit this form while signed in. The browser follows the `303` to Keycloak and returns to the application afterward.

```html
<form method="post" action="/api/auth/logout">
  <button type="submit">Sign out</button>
</form>
```

The Swagger Authentication section includes the request examples, callback parameters, redirect and cookie headers, and JSON response schemas. Sign in through the application first to try protected operations with the browser's existing cookie on the same origin. [Swagger UI](http://localhost:3000/api/docs#/Authentication)

The signed application cookie is HttpOnly and SameSite=Lax. It has the Secure attribute when the app origin is HTTPS. The application session expires eight hours after sign-in. The API uses PostgreSQL to store the employee identity, access generation, validated roles, Keycloak session ID, expiry, and server-side ID token needed for logout. Protected requests revalidate the live provider identity and local generation. A detected role change or disabled account invalidates existing application sessions for that employee. Provider logout invalidates the corresponding local session. Protected booking and notification changes lock the access row and verify the session inside the same transaction. A revoked generation cannot commit a stale write.

The V2 migration invalidates earlier V1 sessions and unfinished login attempts once, while preserving employee UUIDs, bookings and notifications. Sign in again after upgrading. A verified sign-in binds the current email address and application client for [booking email delivery](../booking-email.md#activate-delivery). A provider outage returns 503 and retains an otherwise valid session so the user can retry. Local sign-out destroys the application session before redirecting to Keycloak.

See the [administrator access design](../v2/administrator-access.md) for the security model and the [user management API](user-management.md) for directory operations.
