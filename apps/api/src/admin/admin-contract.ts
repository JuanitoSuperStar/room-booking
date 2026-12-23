import type { Request } from 'express'
import type { SessionActor } from '../auth/session-state'
import { AdminError } from './admin-errors'

export type DirectoryActor = SessionActor & { providerSid: string }
export type DirectoryRole = 'employee' | 'administrator'
export type DirectoryQuery = {
  q?: string
  role?: DirectoryRole
  status?: 'enabled' | 'disabled'
  page: number
  pageSize: number
}
export type CommandAction = 'create' | 'profile' | 'status' | 'role' | 'credential-email'

type TargetCommand = { userId: string; version: string }
export type AdminCommand =
  | { action: 'create'; username: string; firstName: string; lastName: string; email: string }
  | ({ action: 'profile'; firstName?: string; lastName?: string; email?: string; confirmEmailChange?: true; reason?: string } & TargetCommand)
  | ({ action: 'status'; enabled: boolean; reason: string } & TargetCommand)
  | ({ action: 'role'; role: DirectoryRole; reason: string } & TargetCommand)
  | ({ action: 'credential-email'; purpose: 'setup' | 'reset'; reason: string } & TargetCommand)

declare global {
  namespace Express {
    interface Request {
      roomBookingInvalidAdminInput?: boolean
    }
  }
}

function invalid(): never {
  throw new AdminError('INVALID_REQUEST')
}

function object(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid()
  const record = value as Record<string, unknown>
  if (Object.keys(record).some(key => !allowed.includes(key))) invalid()
  return record
}

function string(value: unknown, min: number, max: number): string {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f]/.test(value)) invalid()
  const trimmed = value.trim()
  if (trimmed.length < min || trimmed.length > max) invalid()
  return trimmed
}

export const UUID_PATTERN = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
const uuid = new RegExp(UUID_PATTERN)
export function parseUuid(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value)) invalid()
  return value.toLowerCase()
}

function integer(value: unknown, fallback: number, maximum: number) {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) invalid()
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number > maximum) invalid()
  return number
}

function enumeration<T extends string>(value: unknown, values: readonly T[]): T {
  if (typeof value !== 'string' || !values.includes(value as T)) invalid()
  return value as T
}

function email(value: unknown) {
  const address = string(value, 3, 254)
  const parts = address.split('@')
  if (parts.length !== 2) invalid()
  const [local, domain] = parts
  if (local.length > 64 || !/^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/i.test(local) ||
      local.startsWith('.') || local.endsWith('.') || local.includes('..') ||
      !domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) ||
      !domain.includes('.')) invalid()
  return address.toLowerCase()
}

export function parseDirectoryQuery(value: unknown): DirectoryQuery {
  const query = object(value, ['q', 'role', 'status', 'page', 'pageSize'])
  return {
    page: integer(query.page, 1, Number.MAX_SAFE_INTEGER),
    pageSize: integer(query.pageSize, 20, 100),
    ...(query.q === undefined ? {} : { q: string(query.q, 1, 100) }),
    ...(query.role === undefined ? {} : { role: enumeration(query.role, ['employee', 'administrator'] as const) }),
    ...(query.status === undefined ? {} : { status: enumeration(query.status, ['enabled', 'disabled'] as const) }),
  }
}

export function parseAdminCommand(action: CommandAction, value: unknown, targetId?: string): AdminCommand {
  if (action === 'create') {
    const body = object(value, ['username', 'firstName', 'lastName', 'email'])
    const username = string(body.username, 3, 80)
    if (!/^[A-Za-z0-9._-]{3,80}$/.test(username) || username.toLowerCase().startsWith('service-account-')) invalid()
    return { action, username: username.toLowerCase(), firstName: string(body.firstName, 1, 80),
      lastName: string(body.lastName, 1, 80), email: email(body.email) }
  }
  const userId = parseUuid(targetId)
  if (action === 'profile') {
    const body = object(value, ['version', 'firstName', 'lastName', 'email', 'confirmEmailChange', 'reason'])
    const version = string(body.version, 1, 200)
    const firstName = body.firstName === undefined ? undefined : string(body.firstName, 1, 80)
    const lastName = body.lastName === undefined ? undefined : string(body.lastName, 1, 80)
    if (body.email !== undefined) {
      if (body.confirmEmailChange !== true) invalid()
      return { action, userId, version, ...(firstName === undefined ? {} : { firstName }),
        ...(lastName === undefined ? {} : { lastName }), email: email(body.email),
        confirmEmailChange: true, reason: string(body.reason, 5, 200) }
    }
    if (body.confirmEmailChange !== undefined || body.reason !== undefined || (firstName === undefined && lastName === undefined)) invalid()
    return { action, userId, version, ...(firstName === undefined ? {} : { firstName }), ...(lastName === undefined ? {} : { lastName }) }
  }
  if (action === 'status') {
    const body = object(value, ['version', 'enabled', 'reason'])
    if (typeof body.enabled !== 'boolean') invalid()
    return { action, userId, version: string(body.version, 1, 200), enabled: body.enabled, reason: string(body.reason, 5, 200) }
  }
  if (action === 'role') {
    const body = object(value, ['version', 'role', 'reason'])
    return { action, userId, version: string(body.version, 1, 200),
      role: enumeration(body.role, ['employee', 'administrator'] as const), reason: string(body.reason, 5, 200) }
  }
  const body = object(value, ['version', 'purpose', 'reason'])
  return { action, userId, version: string(body.version, 1, 200),
    purpose: enumeration(body.purpose, ['setup', 'reset'] as const), reason: string(body.reason, 5, 200) }
}

export function directoryActor(req: Request): DirectoryActor {
  if (!req.roomBookingActor || !req.session.providerSid) throw new AdminError('AUTHENTICATION_REQUIRED')
  return { ...req.roomBookingActor, providerSid: req.session.providerSid }
}

export function checkAdminRead(req: Request, hasQuery = false) {
  if (req.roomBookingInvalidAdminInput || (!hasQuery && Object.keys(req.query).length) ||
      Number(req.get('Content-Length') ?? 0) > 0 || req.get('Transfer-Encoding')) invalid()
}

export function adminOperationKey(req: Request): string {
  if (req.roomBookingInvalidAdminInput || Object.keys(req.query).length || !req.is('application/json')) invalid()
  const ids = req.rawHeaders.filter((name, i) => i % 2 === 0 && name.toLowerCase() === 'idempotency-key')
  if (ids.length !== 1) invalid()
  return parseUuid(req.get('Idempotency-Key'))
}

// The JSON parser discards repeated names. Check before parsing, including
// escaped property names. Malformed JSON itself remains the parser's job.
export function hasRepeatedJsonFields(raw: string): boolean {
  const fields: Set<string>[] = []
  const tokens = /"(?:\\.|[^"\\])*"|[{}]/g
  for (const match of raw.matchAll(tokens)) {
    if (match[0] === '{') fields.push(new Set())
    else if (match[0] === '}') fields.pop()
    else if (fields.length && /^\s*:/.test(raw.slice(match.index! + match[0].length))) {
      const name: string = JSON.parse(match[0])
      const current = fields[fields.length - 1]
      if (current.has(name)) return true
      current.add(name)
    }
  }
  return false
}
