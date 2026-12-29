import { applyDecorators } from '@nestjs/common'
import {
  ApiBadGatewayResponse, ApiBadRequestResponse, ApiCookieAuth, ApiForbiddenResponse,
  ApiFoundResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiQuery, ApiSeeOtherResponse,
  ApiUnauthorizedResponse, ApiServiceUnavailableResponse,
} from '@nestjs/swagger'
import { ADMIN_PERMISSIONS } from './roles'

export const SESSION_SECURITY_SCHEME = 'roomBookingSession'

const errorSchema = {
  type: 'object',
  required: ['statusCode', 'message'],
  properties: {
    statusCode: { type: 'integer' },
    message: { type: 'string' },
    error: { type: 'string' },
  },
}

export function jsonError(statusCode: number, message: string, error?: string) {
  return {
    content: {
      'application/json': {
        schema: errorSchema,
        example: { statusCode, message, ...(error ? { error } : {}) },
      },
    },
  }
}

function location(description: string, example: string) {
  return { description, schema: { type: 'string', format: 'uri-reference' }, example }
}

export const unauthorizedSession = {
  description: 'The application session is missing, expired or revoked.',
  ...jsonError(401, 'Unauthorized'),
}


export const identityUnavailableResponse = {
  description: 'The identity provider could not verify the current session. Retry when it is available.',
  ...jsonError(503, 'Identity verification is unavailable.', 'Service Unavailable'),
}

export const sessionProfileResponse = {
  description: 'Current verified identity, application roles and administrative permissions.',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['employeeId', 'displayName', 'roles', 'permissions'],
        properties: {
          employeeId: { type: 'string', format: 'uuid' },
          displayName: { type: 'string' },
          roles: { type: 'array', items: { type: 'string', enum: ['employee', 'administrator'] } },
          permissions: { type: 'array', items: { type: 'string', enum: [...ADMIN_PERMISSIONS, 'reports:read'] } },
        },
      },
      example: {
        employeeId: 'a1b2c3d4-9876-4321-8765-123456789abc',
        displayName: 'Office Administrator',
        roles: ['employee', 'administrator'],
        permissions: [...ADMIN_PERMISSIONS],
      },
    },
  },
}

const invalidOrigin = {
  description: 'The request origin is missing or does not match the application origin.',
  ...jsonError(403, 'Invalid request origin.', 'Forbidden'),
}

const appOrigin = {
  name: 'Origin',
  required: true,
  description: 'The exact application origin. The browser sets it when submitting a form from the app.',
  example: 'http://localhost:3000',
}

export function ApiAuthLogin() {
  return applyDecorators(
    ApiOperation({
      summary: 'Redirect to Keycloak sign-in',
      description: [
        'Submit an empty form from the application. The browser follows the 303 to Keycloak, where the employee enters their credentials. A signed-in employee returns home.',
        '',
        '**Browser request**',
        '',
        '```html',
        '<form method="post" action="/api/auth/login">',
        '  <button type="submit">Sign in</button>',
        '</form>',
        '```',
        '',
        '**Inspect the redirect and temporary cookie**',
        '',
        '```sh',
        "curl -i -X POST -H 'Origin: http://localhost:3000' http://localhost:3000/api/auth/login",
        '```',
      ].join('\n'),
    }),
    ApiHeader(appOrigin),
    ApiSeeOtherResponse({
      description: 'Redirect to Keycloak with a single-use login attempt or return to the home page.',
      headers: {
        Location: location(
          'Keycloak authorization URL, or / for an active application session.',
          'http://localhost:8080/realms/room-booking/protocol/openid-connect/auth',
        ),
        'Set-Cookie': {
          description: 'Sets the temporary HttpOnly session cookie when starting a login attempt.',
          schema: { type: 'string' },
        },
      },
    }),
    ApiForbiddenResponse(invalidOrigin),
    ApiServiceUnavailableResponse(identityUnavailableResponse),
    ApiBadGatewayResponse({
      description: 'The Keycloak configuration could not be loaded.',
      ...jsonError(502, 'Keycloak is unavailable.', 'Bad Gateway'),
    }),
  )
}

export function ApiAuthCallback() {
  return applyDecorators(
    ApiOperation({
      summary: 'Complete Keycloak sign-in',
      description: [
        'Keycloak sends the browser here after sign-in. The browser includes the temporary cookie. The code and state below are placeholders for the values from the live authorization flow.',
        '',
        '**Request sent by the browser after the Keycloak redirect**',
        '',
        '```http',
        'GET /api/auth/callback?code=CODE_FROM_KEYCLOAK&state=STATE_FROM_LOGIN HTTP/1.1',
        'Host: localhost:3000',
        'Cookie: room_booking.sid=TEMPORARY_SESSION',
        '```',
      ].join('\n'),
    }),
    ApiQuery({
      name: 'state',
      description: 'Opaque state from the authorization request.',
      schema: { type: 'string', minLength: 43, maxLength: 43, pattern: '^[A-Za-z0-9_-]{43}$' },
      example: 'A'.repeat(43),
    }),
    ApiQuery({
      name: 'code',
      type: String,
      required: false,
      description: 'Single-use authorization code returned by Keycloak on successful authentication.',
      example: 'example-authorization-code',
    }),
    ApiQuery({
      name: 'error',
      type: String,
      required: false,
      description: 'OIDC error code returned by Keycloak if authorization fails.',
      example: 'access_denied',
    }),
    ApiQuery({
      name: 'error_description',
      type: String,
      required: false,
      description: 'Optional detail accompanying the provider error.',
    }),
    ApiQuery({
      name: 'iss',
      type: String,
      required: false,
      description: 'Keycloak issuer returned in the authorization response.',
      example: 'http://localhost:8080/realms/room-booking',
    }),
    ApiFoundResponse({
      description: 'Rotate the application session and redirect to the home page.',
      headers: {
        Location: location('Application home page.', '/'),
        'Set-Cookie': {
          description: 'Sets the signed HttpOnly cookie for the new application session.',
          schema: { type: 'string' },
        },
      },
    }),
    ApiSeeOtherResponse({
      description: 'Administrator authentication needs a fresh Keycloak MFA step-up.',
      headers: {
        Location: location('Keycloak authorization URL with the required assurance.', 'http://localhost:8080/realms/room-booking/protocol/openid-connect/auth'),
        'Set-Cookie': { description: 'Temporary sign-in attempt cookie.', schema: { type: 'string' } },
      },
    }),
    ApiServiceUnavailableResponse(identityUnavailableResponse),
    ApiBadRequestResponse({
      description: 'The login attempt is missing, expired, mismatched or already consumed.',
      ...jsonError(400, 'Invalid or expired sign-in attempt.', 'Bad Request'),
    }),
    ApiUnauthorizedResponse({
      description: 'The OpenID Connect response could not be verified.',
      ...jsonError(401, 'Keycloak sign-in could not be verified.', 'Unauthorized'),
    }),
    ApiForbiddenResponse({
      description: 'The account lacks the required application roles or administrator MFA assurance.',
      ...jsonError(403, 'This account does not have Room Booking access.', 'Forbidden'),
    }),
  )
}

export function ApiAuthMe() {
  return applyDecorators(
    ApiOperation({
      summary: 'Get the signed-in employee',
      description: [
        'Run this from the Room Booking page after signing in. The browser includes the application cookie on the same origin. An employee has roles [employee] and an empty permissions array. An administrator has both roles and the documented administrative permissions.',
        '',
        '```js',
        "const response = await fetch('/api/auth/me')",
        'console.log(response.status, await response.json())',
        '```',
        '',
        'To see the unauthenticated response, run:',
        '',
        '```sh',
        'curl -i http://localhost:3000/api/auth/me',
        '```',
      ].join('\n'),
    }),
    ApiCookieAuth(SESSION_SECURITY_SCHEME),
    ApiOkResponse(sessionProfileResponse),
    ApiServiceUnavailableResponse(identityUnavailableResponse),
    ApiUnauthorizedResponse(unauthorizedSession),
  )
}

export function ApiAuthLogout() {
  return applyDecorators(
    ApiOperation({
      summary: 'Delete the application session and redirect to Keycloak sign-out',
      description: [
        'Submit this form from the application while signed in. The browser sends the session cookie and follows the 303 to Keycloak to finish sign-out.',
        '',
        '**Browser request**',
        '',
        '```html',
        '<form method="post" action="/api/auth/logout">',
        '  <button type="submit">Sign out</button>',
        '</form>',
        '```',
      ].join('\n'),
    }),
    ApiHeader(appOrigin),
    ApiCookieAuth(SESSION_SECURITY_SCHEME),
    ApiSeeOtherResponse({
      description: 'The local session was deleted. Follow the Keycloak sign-out redirect or return home when Keycloak is unavailable.',
      headers: {
        Location: location(
          'Keycloak end-session URL with the sign-out parameters.',
          'http://localhost:8080/realms/room-booking/protocol/openid-connect/logout',
        ),
        'Set-Cookie': {
          description: 'Expires the application session cookie.',
          schema: { type: 'string' },
        },
      },
    }),
    ApiUnauthorizedResponse(unauthorizedSession),
    ApiForbiddenResponse(invalidOrigin),
  )
}
