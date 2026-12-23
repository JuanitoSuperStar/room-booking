export type DirectoryRole = 'employee' | 'administrator'
export type DirectoryStatus = 'enabled' | 'disabled'
export type UserAction = 'editName' | 'changeEmail' | 'enable' | 'disable' | 'promote' | 'demote' | 'resendSetup' | 'sendReset'
export type UserRestriction = 'SELF_PROTECTED' | 'PROTECTED_ACCOUNT' | 'CHANGE_IN_PROGRESS' | 'EMAIL_COOLDOWN' | 'SETUP_PENDING' | 'EMAIL_VERIFICATION_PENDING' | 'LAST_ADMIN'

export type DirectoryUser = {
  userId: string
  username: string
  firstName: string | null
  lastName: string | null
  email: string | null
  emailVerified: boolean
  role: DirectoryRole
  enabled: boolean
  setupPending: boolean
}

export type DirectoryDetail = DirectoryUser & {
  version: string
  futureBookingCount: number
  allowedActions: UserAction[]
  restrictions: UserRestriction[]
}

export type DirectoryQuery = { q?: string; role?: DirectoryRole; status?: DirectoryStatus; page: number; pageSize: number }
export type DirectoryPage = { items: DirectoryUser[]; page: number; pageSize: number; total: number }

type TargetCommand = { userId: string; version: string }
export type AdminCommand =
  | { action: 'create'; username: string; firstName: string; lastName: string; email: string }
  | (TargetCommand & { action: 'profile'; firstName?: string; lastName?: string; email?: string; confirmEmailChange?: true; reason?: string })
  | (TargetCommand & { action: 'status'; enabled: boolean; reason: string })
  | (TargetCommand & { action: 'role'; role: DirectoryRole; reason: string })
  | (TargetCommand & { action: 'credential-email'; purpose: 'setup' | 'reset'; reason: string })

const errors = {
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

type ServerErrorCode = keyof typeof errors
export type AdminErrorCode = ServerErrorCode | 'NETWORK_ERROR' | 'INVALID_RESPONSE' | 'HTTP_ERROR'

const clientErrors = {
  NETWORK_ERROR: 'The administration request could not be confirmed.',
  INVALID_RESPONSE: 'The administration response could not be verified.',
  HTTP_ERROR: 'The administration request failed.',
} as const

function errorMessage(code: AdminErrorCode) {
  return Object.hasOwn(errors, code) ? errors[code as ServerErrorCode][1] : clientErrors[code as keyof typeof clientErrors]
}

export class AdminApiError extends Error {
  constructor(readonly status: number, readonly code: AdminErrorCode, message = errorMessage(code), readonly retryAfter?: number) {
    super(message)
    this.name = 'AdminApiError'
  }
}

export type OperationReceipt = {
  operationId: string
  userId: string | null
  state: 'pending' | 'completed' | 'needs_review' | 'failed'
  email: 'requested' | 'failed' | 'unknown' | null
  error?: { code: AdminErrorCode; message: string }
  retryAfter?: number
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const roles = ['employee', 'administrator'] as const
const actions: readonly UserAction[] = ['editName', 'changeEmail', 'enable', 'disable', 'promote', 'demote', 'resendSetup', 'sendReset']
const restrictions: readonly UserRestriction[] = ['SELF_PROTECTED', 'PROTECTED_ACCOUNT', 'CHANGE_IN_PROGRESS', 'EMAIL_COOLDOWN', 'SETUP_PENDING', 'EMAIL_VERIFICATION_PENDING', 'LAST_ADMIN']
const usersPath = '/api/admin/users'
const operationsPath = '/api/admin/operations'

function invalidResponse(): never {
  throw new AdminApiError(0, 'INVALID_RESPONSE')
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalidResponse()
  return value as Record<string, unknown>
}

function id(value: unknown): string {
  if (typeof value !== 'string' || !uuidPattern.test(value)) invalidResponse()
  return value.toLowerCase()
}

function pathId(value: string) {
  if (!uuidPattern.test(value)) throw new AdminApiError(400, 'INVALID_REQUEST')
  return encodeURIComponent(value)
}

function string(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) invalidResponse()
  return value
}

function nullableString(value: unknown): string | null {
  if (value === null || typeof value === 'string') return value
  invalidResponse()
}

function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') invalidResponse()
  return value
}

function integer(value: unknown, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) invalidResponse()
  return value
}

function enumeration<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) invalidResponse()
  return value as T
}

function enumList<T extends string>(value: unknown, allowed: readonly T[]): T[] {
  if (!Array.isArray(value)) invalidResponse()
  const items = value.map(item => enumeration(item, allowed))
  if (new Set(items).size !== items.length) invalidResponse()
  return items
}

function parseUser(value: unknown): DirectoryUser {
  const data = object(value)
  return {
    userId: id(data.userId), username: string(data.username),
    firstName: nullableString(data.firstName), lastName: nullableString(data.lastName), email: nullableString(data.email),
    emailVerified: boolean(data.emailVerified), role: enumeration(data.role, roles),
    enabled: boolean(data.enabled), setupPending: boolean(data.setupPending),
  }
}

function parseDetail(value: unknown): DirectoryDetail {
  const data = object(value)
  return {
    ...parseUser(data), version: string(data.version), futureBookingCount: integer(data.futureBookingCount),
    allowedActions: enumList(data.allowedActions, actions), restrictions: enumList(data.restrictions, restrictions),
  }
}

function serverCode(value: unknown, status?: number): ServerErrorCode | undefined {
  if (typeof value !== 'string' || !Object.hasOwn(errors, value)) return
  const code = value as ServerErrorCode
  if (status === undefined || errors[code][0] === status) return code
}

function retrySeconds(value: unknown): number | undefined {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value)
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
}

function parseReceipt(value: unknown, expectedOperationId: string, retryAfter?: number): OperationReceipt {
  const data = object(value)
  const operationId = id(data.operationId)
  if (operationId !== expectedOperationId.toLowerCase()) invalidResponse()
  const state = enumeration(data.state, ['pending', 'completed', 'needs_review', 'failed'] as const)
  const userId = data.userId === null ? null : id(data.userId)
  if (state === 'completed' && userId === null) invalidResponse()
  const email = data.email === null ? null : enumeration(data.email, ['requested', 'failed', 'unknown'] as const)
  if (state !== 'completed' && email !== null) invalidResponse()
  let error: OperationReceipt['error']
  if (state === 'failed') {
    const body = object(data.error)
    const code = serverCode(body.code)
    if (!code || typeof body.message !== 'string') invalidResponse()
    error = { code, message: errorMessage(code) }
  } else if (data.error !== undefined) invalidResponse()
  const retry = retryAfter ?? retrySeconds(data.retryAfter)
  return { operationId, userId, state, email, ...(error ? { error } : {}), ...(retry === undefined ? {} : { retryAfter: retry }) }
}

export const ADMIN_REQUEST_TIMEOUT_MS = 20_000

async function request(path: string, statuses: readonly number[], signal?: AbortSignal, init?: RequestInit) {
  signal?.throwIfAborted()
  const controller = new AbortController()
  let cancel!: (reason: unknown) => void
  const interrupted = new Promise<never>((_, reject) => { cancel = reject })
  function interrupt(reason: unknown) {
    cancel(reason)
    controller.abort(reason)
  }
  const onAbort = () => interrupt(signal?.reason)
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => interrupt(new AdminApiError(0, 'NETWORK_ERROR')), ADMIN_REQUEST_TIMEOUT_MS)
  try {
    const response = await Promise.race([
      fetch(path, { ...init, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal }),
      interrupted,
    ])
    const retryAfter = retrySeconds(response.headers.get('Retry-After'))
    let data: unknown
    try {
      data = await Promise.race([response.json(), interrupted])
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason
      if (response.ok) invalidResponse()
    }
    if (!response.ok) {
      const body = typeof data === 'object' && data !== null ? data as Record<string, unknown> : {}
      const code = serverCode(body.code, response.status) ?? (response.status === 401 ? 'AUTHENTICATION_REQUIRED'
        : response.status === 403 ? 'ADMIN_REQUIRED' : 'HTTP_ERROR')
      throw new AdminApiError(response.status, code, errorMessage(code), retryAfter)
    }
    if (!statuses.includes(response.status)) invalidResponse()
    return { data, status: response.status, retryAfter }
  } catch (error) {
    if (signal?.aborted) throw signal.reason
    if (error instanceof AdminApiError) throw error
    throw new AdminApiError(0, 'NETWORK_ERROR')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

export async function listUsers(query: DirectoryQuery, signal?: AbortSignal): Promise<DirectoryPage> {
  const params = new URLSearchParams({ page: String(query.page), pageSize: String(query.pageSize) })
  if (query.q?.trim()) params.set('q', query.q.trim())
  if (query.role) params.set('role', query.role)
  if (query.status) params.set('status', query.status)
  const { data } = await request(`${usersPath}?${params}`, [200], signal)
  const page = object(data)
  if (!Array.isArray(page.items)) invalidResponse()
  const items = page.items.map(parseUser)
  const pageNumber = integer(page.page, 1)
  const pageSize = integer(page.pageSize, 1)
  const total = integer(page.total)
  if (pageNumber !== query.page || pageSize !== query.pageSize || pageSize > 100 ||
      items.length !== Math.max(0, Math.min(pageSize, total - (pageNumber - 1) * pageSize)) ||
      new Set(items.map(item => item.userId)).size !== items.length) invalidResponse()
  return { items, page: pageNumber, pageSize, total }
}

export async function getUser(userId: string, signal?: AbortSignal): Promise<DirectoryDetail> {
  const { data } = await request(`${usersPath}/${pathId(userId)}`, [200], signal)
  const detail = parseDetail(data)
  if (detail.userId !== userId.toLowerCase()) invalidResponse()
  return detail
}

function commandRequest(command: AdminCommand): { path: string; method: 'POST' | 'PATCH' | 'PUT'; body: Record<string, unknown> } {
  if (command.action === 'create') {
    const { username, firstName, lastName, email } = command
    return { path: usersPath, method: 'POST', body: { username, firstName, lastName, email } }
  }
  const path = `${usersPath}/${pathId(command.userId)}/${command.action}`
  switch (command.action) {
    case 'profile': {
      const { version, firstName, lastName, email, confirmEmailChange, reason } = command
      return { path, method: 'PATCH', body: { version, firstName, lastName, email, confirmEmailChange, reason } }
    }
    case 'status': return { path, method: 'PUT', body: { version: command.version, enabled: command.enabled, reason: command.reason } }
    case 'role': return { path, method: 'PUT', body: { version: command.version, role: command.role, reason: command.reason } }
    case 'credential-email': return { path, method: 'POST', body: { version: command.version, purpose: command.purpose, reason: command.reason } }
  }
}

export async function executeUserCommand(command: AdminCommand, operationId: string, signal?: AbortSignal): Promise<OperationReceipt> {
  if (!uuidPattern.test(operationId)) throw new AdminApiError(400, 'INVALID_REQUEST')
  const { path, method, body } = commandRequest(command)
  const success = command.action === 'create' ? 201 : 200
  const result = await request(path, [success, 202], signal, {
    method, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operationId }, body: JSON.stringify(body),
  })
  const receipt = parseReceipt(result.data, operationId, result.retryAfter)
  if (result.status === success && receipt.state !== 'completed' ||
      result.status === 202 && receipt.state !== 'pending' && receipt.state !== 'needs_review' ||
      command.action !== 'create' && receipt.userId !== command.userId.toLowerCase()) invalidResponse()
  return receipt
}

export async function getOperation(operationId: string, signal?: AbortSignal): Promise<OperationReceipt> {
  const { data, retryAfter } = await request(`${operationsPath}/${pathId(operationId)}`, [200], signal)
  return parseReceipt(data, operationId, retryAfter)
}
