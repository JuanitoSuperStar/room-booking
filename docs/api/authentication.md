# Authentication API

Open [Room Booking](http://localhost:3000), choose **Sign in**, and use either demo account. The default credentials are for the local Compose stack.

| Username | Default password |
| --- | --- |
| `employee-one` | `employee_one_dev` |
| `employee-two` | `employee_two_dev` |

Use **Sign out** to end the application and Keycloak sessions. Sign in as the other employee to verify that `GET /api/auth/me` returns a different employee ID. Signing in again as the same employee returns their existing ID.

| Request | Result |
| --- | --- |
| `GET /api/auth/login` | Redirects to Keycloak with a single-use login attempt, valid for ten minutes. An active application session redirects to the home page. |
| `GET /api/auth/callback` | Consumes the login attempt and exchanges the authorization code. Checks PKCE S256, state, nonce, issuer, audience, and the ID token signature. Checks the application's `employee` client role before resolving the local employee by issuer and subject. A successful callback rotates the cookie and redirects home. |
| `GET /api/auth/me` | Returns `200` with `{"employeeId":"<uuid>"}` for an active session or `401` otherwise. |
| `POST /api/auth/logout` | Requires an active session and an `Origin` matching the configured application origin. A foreign or absent origin returns `403` for an active session. Success deletes the PostgreSQL session, clears its cookie, and responds with a `303` to Keycloak's logout endpoint. Keycloak returns the browser to the registered application origin. |

Keycloak rejects invalid credentials on its sign-in page. The callback returns `400` for a missing, mismatched, expired or consumed login attempt, `401` when the OIDC response cannot be verified, and `403` for a Keycloak user without the application role.

The signed application cookie is HttpOnly and SameSite=Lax. It has the Secure attribute when the app origin is HTTPS. The application session expires eight hours after sign-in. The API uses PostgreSQL to store the employee ID, session expiry, and ID token needed for Keycloak logout. Browser requests to protected endpoints use the session cookie.
