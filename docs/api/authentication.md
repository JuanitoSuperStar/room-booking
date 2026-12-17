# Authentication API

Open [Room Booking](http://localhost:3000), choose **Sign in**, and use either demo account. The default credentials are for the local Compose stack.

| Username | Default password |
| --- | --- |
| `employee-one` | `employee_one_dev` |
| `employee-two` | `employee_two_dev` |

Use **Sign out** to end the application and Keycloak sessions. Sign in as the other employee to verify that `GET /api/auth/me` returns a different employee ID. Signing in again as the same employee returns their existing ID.

| Request | Success | Expected errors |
| --- | --- | --- |
| `POST /api/auth/login` | `303` redirects to Keycloak with a ten-minute login attempt. An active application session redirects home. | `403` for a missing or foreign `Origin`, or `502` if the Keycloak configuration cannot be loaded. |
| `GET /api/auth/callback` | `302` rotates the cookie and redirects home after verifying the OIDC response and the employee role. | `400` for a missing, mismatched, expired or consumed attempt, `401` for an unverified OIDC response, or `403` for an account without the employee role. |
| `GET /api/auth/me` | `200` returns `{"employeeId":"<uuid>"}`. | `401` for a missing or expired application session. |
| `POST /api/auth/logout` | `303` deletes the session, expires its cookie, and redirects the browser to Keycloak sign-out. | `401` for a missing or expired application session, or `403` for a missing or foreign `Origin` with an active session. |

The application starts a login attempt with a same-origin POST and sends the browser to Keycloak with a `303` redirect. The browser follows that redirect with GET. Keycloak returns the authorization code in the callback query, and NestJS exchanges it at the Keycloak token endpoint from the server.

Keycloak rejects invalid credentials on its sign-in page. The API verifies PKCE S256, state, nonce, issuer, audience, and the ID token signature before resolving an authorized employee by issuer and subject. Both login and logout require the configured application origin. Keycloak returns the browser to the registered origin after sign-out.

## Request examples

Use `http://localhost:3000` for full Compose or `http://localhost:5173` for the Vite development app. Use the browser's current application origin for the URL and the `Origin` header.

### Start a login attempt

Submit an empty form from the application and let the browser follow the redirect to Keycloak.

```html
<form method="post" action="/api/auth/login">
  <button type="submit">Sign in</button>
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

An unauthenticated request from a terminal returns `401`.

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

The signed application cookie is HttpOnly and SameSite=Lax. It has the Secure attribute when the app origin is HTTPS. The application session expires eight hours after sign-in. The API uses PostgreSQL to store the employee ID, session expiry, and ID token needed for Keycloak logout. Browser requests to protected endpoints use the session cookie.
