# Authentication API

Open [Room Booking](http://localhost:3000), choose **Sign in**, and use either demo account. The default credentials are for the local Compose stack.

| Username | Default password |
| --- | --- |
| `employee-one` | `employee_one_dev` |
| `employee-two` | `employee_two_dev` |

Use **Sign out** to end the application and Keycloak sessions. Sign in as the other employee to verify that `GET /api/auth/me` returns a different employee ID. Signing in again as the same employee returns their existing ID.

| Request | Success | Expected errors |
| --- | --- | --- |
| `GET /api/auth/login` | `302` redirects to Keycloak with a ten-minute login attempt. An active application session redirects home. | `502` if the Keycloak configuration cannot be loaded. |
| `GET /api/auth/callback` | `302` rotates the cookie and redirects home after verifying the OIDC response and the employee role. | `400` for a missing, mismatched, expired or consumed attempt, `401` for an unverified OIDC response, or `403` for an account without the employee role. |
| `GET /api/auth/me` | `200` returns `{"employeeId":"<uuid>"}`. | `401` for a missing or expired application session. |
| `POST /api/auth/logout` | `303` deletes the session, expires its cookie, and redirects the browser to Keycloak sign-out. | `401` for a missing or expired application session, or `403` for a missing or foreign `Origin` with an active session. |

Keycloak rejects invalid credentials on its sign-in page. The API verifies PKCE S256, state, nonce, issuer, audience, and the ID token signature before resolving an authorized employee by issuer and subject. The logout request requires the configured application origin. Keycloak returns the browser to the registered origin after sign-out.

The Swagger Authentication section documents the callback parameters, redirect and cookie headers, JSON response schemas, and examples. Sign in through the application first to try protected operations with the browser's existing cookie on the same origin. [Swagger UI](http://localhost:3000/api/docs#/Authentication)

The signed application cookie is HttpOnly and SameSite=Lax. It has the Secure attribute when the app origin is HTTPS. The application session expires eight hours after sign-in. The API uses PostgreSQL to store the employee ID, session expiry, and ID token needed for Keycloak logout. Browser requests to protected endpoints use the session cookie.
