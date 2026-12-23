import { applyDecorators } from '@nestjs/common'
import { ApiBody, ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger'
import type { SchemaObject } from '@nestjs/swagger'
import { ADMIN_ERRORS, adminErrorBody, type AdminErrorCode } from './admin-errors'
import type { CommandAction } from './admin-contract'

const userId = '23a81be4-6d2c-42ea-924e-66859aee8832'
const operationId = '98d1f87b-606a-4fa0-8beb-dcdbc3ac767e'
const version = 'v7-b3af19c9'
const uuid: SchemaObject = { type: 'string', format: 'uuid' }
const name: SchemaObject = { type: 'string', minLength: 1, maxLength: 80 }
const email: SchemaObject = { type: 'string', format: 'email', maxLength: 254 }
const role: SchemaObject = { type: 'string', enum: ['employee', 'administrator'] }
const reason: SchemaObject = { type: 'string', minLength: 5, maxLength: 200 }
const common: Record<string, SchemaObject> = { version: { type: 'string', minLength: 1, maxLength: 200 } }
const userProperties: Record<string, SchemaObject> = {
  userId: uuid,
  username: { type: 'string' },
  firstName: { ...name, nullable: true },
  lastName: { ...name, nullable: true },
  email: { ...email, nullable: true },
  emailVerified: { type: 'boolean' },
  role,
  enabled: { type: 'boolean' },
  setupPending: { type: 'boolean' },
}
const user: SchemaObject = { type: 'object', required: Object.keys(userProperties), properties: userProperties }
const userExample = {
  userId, username: 'ana.rivera', firstName: 'Ana', lastName: 'Rivera', email: 'ana@example.test',
  emailVerified: true, role: 'employee', enabled: true, setupPending: false,
}
const detailProperties: Record<string, SchemaObject> = {
  ...userProperties, ...common,
  futureBookingCount: { type: 'integer', minimum: 0 },
  allowedActions: { type: 'array', items: { type: 'string',
    enum: ['editName', 'changeEmail', 'enable', 'disable', 'promote', 'demote', 'sendReset', 'resendSetup'] } },
  restrictions: { type: 'array', items: { type: 'string' } },
}
const receiptProperties: Record<string, SchemaObject> = {
  operationId: uuid, userId: { ...uuid, nullable: true },
  state: { type: 'string', enum: ['pending', 'completed', 'needs_review', 'failed'] },
  email: { type: 'string', nullable: true, enum: ['requested', 'failed', 'unknown', null] },
  error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' } }, required: ['code', 'message'] },
}
const receipt: SchemaObject = {
  type: 'object', required: ['operationId', 'userId', 'state', 'email'], properties: receiptProperties,
}
const receiptExample = { operationId, userId, state: 'completed', email: null }
const pendingExample = { operationId, userId: null, state: 'pending', email: null }
const noStore = { 'Cache-Control': { schema: { type: 'string' }, example: 'no-store' } }
const retry = { 'Retry-After': { schema: { type: 'integer' }, example: 3 } }

function response(status: number, description: string, schema: SchemaObject, example: object, extraHeaders = {}) {
  return ApiResponse({ status, description, headers: { ...noStore, ...extraHeaders }, content: {
    'application/json': { schema, example },
  } })
}

function errorResponses(codes: AdminErrorCode[]) {
  const groups = new Map<number, AdminErrorCode[]>()
  for (const code of codes) {
    const status = ADMIN_ERRORS[code][0]
    groups.set(status, [...(groups.get(status) ?? []), code])
  }
  return [...groups].map(([status, entries]) => {
    const schema: SchemaObject = {
      type: 'object', required: ['code', 'message'],
      properties: { code: { type: 'string', enum: entries }, message: { type: 'string' } },
    }
    return ApiResponse({
      status, description: entries.map(code => ADMIN_ERRORS[code][1]).join(' '),
      headers: { ...noStore, ...(status === 429 ? { 'Retry-After': { schema: { type: 'integer' }, example: 900 } } : {}) },
      content: {
        'application/json': {
          schema,
          ...(entries.length === 1 ? { example: adminErrorBody(entries[0]) } : {
            examples: Object.fromEntries(entries.map(code => [code, { value: adminErrorBody(code) }])),
          }),
        },
      },
    })
  })
}
const readErrors: AdminErrorCode[] = ['INVALID_REQUEST', 'AUTHENTICATION_REQUIRED', 'ADMIN_REQUIRED', 'IDENTITY_UNAVAILABLE', 'DIRECTORY_ERROR']

export function ApiDirectoryList() {
  return applyDecorators(
    ApiOperation({ summary: 'Search and paginate office users', description: "Use the administrator session cookie.\n\n\x60\x60\x60js\nconst response = await fetch('/api/admin/users?q=ana&role=employee&page=1&pageSize=20')\nconsole.log(await response.json())\n\x60\x60\x60" }),
    ApiQuery({ name: 'q', required: false, schema: { type: 'string', minLength: 1, maxLength: 100 }, description: 'Case-insensitive literal search by username, full name or email.' }),
    ApiQuery({ name: 'role', required: false, schema: role }),
    ApiQuery({ name: 'status', required: false, schema: { type: 'string', enum: ['enabled', 'disabled'] } }),
    ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 1, default: 1 } }),
    ApiQuery({ name: 'pageSize', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } }),
    response(200, 'Directory page from one result set, ordered by username and UUID.', {
      type: 'object', required: ['items', 'page', 'pageSize', 'total'], properties: {
        items: { type: 'array', items: user }, page: { type: 'integer' }, pageSize: { type: 'integer' }, total: { type: 'integer' },
      },
    }, { items: [userExample], page: 1, pageSize: 20, total: 1 }),
    ...errorResponses(readErrors),
  )
}

export function ApiDirectoryDetail() {
  return applyDecorators(
    ApiOperation({ summary: 'Read user details and current allowed actions', description: "Use the application user UUID and its opaque version for commands.\n\n\x60\x60\x60js\nconst response = await fetch('/api/admin/users/" + userId + "')\nconsole.log(await response.json())\n\x60\x60\x60" }),
    ApiParam({ name: 'userId', schema: uuid, example: userId }),
    response(200, 'Current directory revision, future booking count and action restrictions.', {
      type: 'object', required: Object.keys(detailProperties), properties: detailProperties,
    }, { ...userExample, version, futureBookingCount: 2, allowedActions: ['editName', 'changeEmail', 'disable', 'promote', 'sendReset'], restrictions: [] }),
    ...errorResponses([...readErrors, 'USER_NOT_FOUND']),
  )
}

export function ApiDirectoryOperation() {
  return applyDecorators(
    ApiOperation({ summary: 'Read an operation receipt', description: 'Poll an operation as its initiating administrator. Stop polling on a terminal state.' }),
    ApiParam({ name: 'operationId', schema: uuid, example: operationId }),
    response(200, 'Current receipt, including an error for failed operations.', receipt, pendingExample),
    ...errorResponses(['INVALID_REQUEST', 'AUTHENTICATION_REQUIRED', 'ADMIN_REQUIRED', 'IDENTITY_UNAVAILABLE', 'OPERATION_NOT_FOUND']),
  )
}

const commandSpecs: Record<CommandAction, { summary: string; path: string; method: string; properties: Record<string, SchemaObject>; required: string[]; examples: Record<string, { value: object }>; errors: AdminErrorCode[] }> = {
  create: {
    summary: 'Provision an employee and request setup email', path: '/api/admin/users', method: 'POST',
    properties: { username: { type: 'string', pattern: '^[A-Za-z0-9._-]{3,80}$' }, firstName: name, lastName: name, email },
    required: ['username', 'firstName', 'lastName', 'email'],
    examples: { employee: { value: { username: 'ana.rivera', firstName: 'Ana', lastName: 'Rivera', email: 'ana@example.test' } } },
    errors: ['USERNAME_TAKEN', 'EMAIL_TAKEN'],
  },
  profile: {
    summary: 'Edit an employee profile', path: '/api/admin/users/' + userId + '/profile', method: 'PATCH',
    properties: { ...common, firstName: name, lastName: name, email, confirmEmailChange: { type: 'boolean', enum: [true] }, reason },
    required: ['version'], examples: {
      names: { value: { version, firstName: 'Ana María' } },
      address: { value: { version, email: 'ana.r@example.test', confirmEmailChange: true, reason: 'Verified office address correction' } },
    },
    errors: ['SELF_PROTECTED', 'PROTECTED_ACCOUNT', 'USER_NOT_FOUND', 'STALE_USER', 'ACTION_UNAVAILABLE', 'EMAIL_TAKEN', 'EMAIL_COOLDOWN'],
  },
  status: {
    summary: 'Enable or disable an account', path: '/api/admin/users/' + userId + '/status', method: 'PUT',
    properties: { ...common, enabled: { type: 'boolean' }, reason }, required: ['version', 'enabled', 'reason'],
    examples: { disable: { value: { version, enabled: false, reason: 'Employment ended' } }, enable: { value: { version, enabled: true, reason: 'Rejoined the office' } } },
    errors: ['SELF_PROTECTED', 'PROTECTED_ACCOUNT', 'USER_NOT_FOUND', 'STALE_USER', 'LAST_ADMIN', 'ACTION_UNAVAILABLE', 'EMAIL_COOLDOWN'],
  },
  role: {
    summary: 'Promote or demote an account', path: '/api/admin/users/' + userId + '/role', method: 'PUT',
    properties: { ...common, role, reason }, required: ['version', 'role', 'reason'],
    examples: { promote: { value: { version, role: 'administrator', reason: 'Appointed office lead' } }, demote: { value: { version, role: 'employee', reason: 'Office rotation ended' } } },
    errors: ['SELF_PROTECTED', 'PROTECTED_ACCOUNT', 'USER_NOT_FOUND', 'STALE_USER', 'LAST_ADMIN', 'ACTION_UNAVAILABLE', 'EMAIL_COOLDOWN'],
  },
  'credential-email': {
    summary: 'Request a Keycloak setup or reset email', path: '/api/admin/users/' + userId + '/credential-email', method: 'POST',
    properties: { ...common, purpose: { type: 'string', enum: ['setup', 'reset'] }, reason },
    required: ['version', 'purpose', 'reason'],
    examples: { setup: { value: { version, purpose: 'setup', reason: 'Invitation expired' } }, reset: { value: { version, purpose: 'reset', reason: 'Employee requested help' } } },
    errors: ['SELF_PROTECTED', 'PROTECTED_ACCOUNT', 'USER_NOT_FOUND', 'STALE_USER', 'ACTION_UNAVAILABLE', 'EMAIL_COOLDOWN', 'EMAIL_REQUEST_FAILED'],
  },
}

export function ApiDirectoryCommand(action: CommandAction) {
  const spec = commandSpecs[action]
  const create = action === 'create'
  const example = Object.values(spec.examples)[0].value
  return applyDecorators(
    ApiOperation({ summary: spec.summary, description: "Generate a UUID idempotency key once per intent and reuse it only to recover that request. The browser supplies the Origin and cookie.\n\n\x60\x60\x60js\nconst response = await fetch('" + spec.path + "', {\n  method: '" + spec.method + "', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },\n  body: JSON.stringify(" + JSON.stringify(example) + ")\n})\nconsole.log(response.status, await response.json())\n\x60\x60\x60" }),
    ApiHeader({ name: 'Origin', required: true, example: 'http://localhost:3000', description: 'Exact configured application origin.' }),
    ApiHeader({ name: 'Idempotency-Key', required: true, schema: uuid, example: operationId }),
    ...(!create ? [ApiParam({ name: 'userId', schema: uuid, example: userId })] : []),
    ApiBody({ schema: {
      type: 'object', required: spec.required, additionalProperties: false, properties: spec.properties,
      ...(action === 'profile' ? { oneOf: [
        { required: ['version'], anyOf: [{ required: ['firstName'] }, { required: ['lastName'] }],
          not: { anyOf: [{ required: ['email'] }, { required: ['confirmEmailChange'] }, { required: ['reason'] }] } },
        { required: ['version', 'email', 'confirmEmailChange', 'reason'] },
      ] } : {}),
    }, examples: spec.examples }),
    response(create ? 201 : 200, 'The account change was verified. Email state describes the request, independent of delivery.', receipt,
      create || action === 'credential-email' ? { ...receiptExample, email: 'requested' } : receiptExample,
      create ? { Location: { schema: { type: 'string' }, example: '/api/admin/users/' + userId } } : {}),
    response(202, 'The operation requires reconciliation. Poll its receipt before another action.', receipt, pendingExample, retry),
    ...errorResponses([...readErrors, 'INVALID_ORIGIN', 'CHANGE_IN_PROGRESS', 'IDEMPOTENCY_CONFLICT', ...spec.errors]),
  )
}
