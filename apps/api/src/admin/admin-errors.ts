import { HttpException } from '@nestjs/common'

export const ADMIN_ERRORS = {
  INVALID_REQUEST: [400, 'The administration request is invalid.'],
  AUTHENTICATION_REQUIRED: [401, 'Sign in to access administration.'],
  ADMIN_REQUIRED: [403, 'Administrator access is required.'],
  INVALID_ORIGIN: [403, 'Invalid request origin.'],
  SELF_PROTECTED: [403, 'You cannot change your own account.'],
  PROTECTED_ACCOUNT: [403, 'An identity operator must perform this change.'],
  USER_NOT_FOUND: [404, 'The user was not found.'],
  OPERATION_NOT_FOUND: [404, 'The operation was not found.'],
  USERNAME_TAKEN: [409, 'The username is already in use.'],
  EMAIL_TAKEN: [409, 'The email address is already in use.'],
  STALE_USER: [409, 'The user has changed. Reload the details and reconfirm.'],
  LAST_ADMIN: [409, 'Another administrator must sign in successfully before this change.'],
  ACTION_UNAVAILABLE: [409, 'This action is unavailable for the current account state.'],
  CHANGE_IN_PROGRESS: [409, 'Another administration change is in progress.'],
  IDEMPOTENCY_CONFLICT: [409, 'The operation key was already used for a different request.'],
  EMAIL_COOLDOWN: [429, 'Wait for the previous credential email to expire.'],
  DIRECTORY_ERROR: [502, 'The identity provider rejected the directory request.'],
  EMAIL_REQUEST_FAILED: [502, 'The identity provider could not request the credential email.'],
  IDENTITY_UNAVAILABLE: [503, 'Identity verification is unavailable.'],
} as const

export type AdminErrorCode = keyof typeof ADMIN_ERRORS

export function adminErrorBody(code: AdminErrorCode) {
  return { code, message: ADMIN_ERRORS[code][1] }
}

export class AdminError extends HttpException {
  readonly body: ReturnType<typeof adminErrorBody>
  readonly statusCode: number

  constructor(readonly code: AdminErrorCode, readonly retryAfter?: number) {
    super(adminErrorBody(code), ADMIN_ERRORS[code][0])
    this.body = adminErrorBody(code)
    this.statusCode = ADMIN_ERRORS[code][0]
  }
}
