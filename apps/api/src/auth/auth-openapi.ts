import { applyDecorators } from '@nestjs/common'
import {
  ApiBadGatewayResponse, ApiBadRequestResponse, ApiCookieAuth, ApiForbiddenResponse,
  ApiFoundResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiSeeOtherResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger'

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

function jsonError(statusCode: number, message: string, error?: string) {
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

const unauthorizedSession = {
  description: 'The application session is missing or expired.',
  ...jsonError(401, 'Unauthorized'),
}

export function ApiAuthLogin() {
  return applyDecorators(
    ApiOperation({
      summary: 'Redirect to Keycloak sign-in',
      description: 'Start this flow by navigating here in the browser. A signed-in employee returns to the home page.',
    }),
    ApiFoundResponse({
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
      description: 'Keycloak sends the browser here after sign-in. The callback uses the cookie and state from the original login attempt.',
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
    ApiBadRequestResponse({
      description: 'The login attempt is missing, expired, mismatched or already consumed.',
      ...jsonError(400, 'Invalid or expired sign-in attempt.', 'Bad Request'),
    }),
    ApiUnauthorizedResponse({
      description: 'The OpenID Connect response could not be verified.',
      ...jsonError(401, 'Keycloak sign-in could not be verified.', 'Unauthorized'),
    }),
    ApiForbiddenResponse({
      description: 'The authenticated Keycloak account is missing the employee role.',
      ...jsonError(403, 'This account does not have Room Booking access.', 'Forbidden'),
    }),
  )
}

export function ApiAuthMe() {
  return applyDecorators(
    ApiOperation({ summary: 'Get the signed-in employee' }),
    ApiCookieAuth(SESSION_SECURITY_SCHEME),
    ApiOkResponse({
      description: 'The local employee associated with the active session.',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['employeeId'],
            properties: { employeeId: { type: 'string', format: 'uuid' } },
          },
          example: { employeeId: 'a1b2c3d4-9876-4321-8765-123456789abc' },
        },
      },
    }),
    ApiUnauthorizedResponse(unauthorizedSession),
  )
}

export function ApiAuthLogout() {
  return applyDecorators(
    ApiOperation({
      summary: 'Delete the application session and redirect to Keycloak sign-out',
      description: 'Send a same-origin POST with an active session. The Origin header must match the configured application origin.',
    }),
    ApiCookieAuth(SESSION_SECURITY_SCHEME),
    ApiSeeOtherResponse({
      description: 'The local session was deleted. Follow the redirect to complete Keycloak sign-out.',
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
    ApiForbiddenResponse({
      description: 'An active session was present but the request origin was missing or did not match.',
      ...jsonError(403, 'Invalid request origin.', 'Forbidden'),
    }),
  )
}
