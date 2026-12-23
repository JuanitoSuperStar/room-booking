import 'reflect-metadata'
import { readAuthConfig } from '../auth/auth-config'
import { parseUuid } from './admin-contract'
import { adminErrorBody } from './admin-errors'
import { KeycloakDirectory, type DirectoryUser } from './keycloak-directory'
import { openRecovery, type RecoveryData } from './management-crypto'
import { ManagementRepository, type FinishInput, type Operation } from './management-repository'
import { sameRoles } from './user-policy'

function requireCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function setEqual(left: string[], right: string[]) {
  return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort())
}

function matches(actual: DirectoryUser, expected: DirectoryUser) {
  return !actual.protected && actual.subject === expected.subject && actual.username === expected.username &&
    actual.firstName === expected.firstName && actual.lastName === expected.lastName && actual.email === expected.email &&
    actual.emailVerified === expected.emailVerified && actual.enabled === expected.enabled && actual.role === expected.role &&
    actual.marker === expected.marker && setEqual(actual.directRoles, expected.directRoles) &&
    setEqual(actual.effectiveRoles, expected.effectiveRoles) && setEqual(actual.requiredActions, expected.requiredActions)
}

export function setupProgressMatches(actual: DirectoryUser, expected: DirectoryUser) {
  if (matches(actual, expected)) return true
  const setupActions = new Set(['VERIFY_EMAIL', 'UPDATE_PASSWORD'])
  if (expected.emailVerified && !actual.emailVerified ||
      actual.requiredActions.some(action => !expected.requiredActions.includes(action)) ||
      expected.requiredActions.some(action => !actual.requiredActions.includes(action) && !setupActions.has(action)) ||
      (!actual.emailVerified && expected.requiredActions.includes('VERIFY_EMAIL') && !actual.requiredActions.includes('VERIFY_EMAIL'))) return false
  return matches(actual, { ...expected, emailVerified: actual.emailVerified, requiredActions: actual.requiredActions })
}

function desiredProfile(data: RecoveryData) {
  const { before, command } = data
  requireCondition(before && command.action !== 'create', 'Missing original identity snapshot.')
  const desired = { ...before.provider }
  if (command.action === 'status') desired.enabled = command.enabled
  if (command.action === 'role') {
    desired.role = command.role
    desired.directRoles = desired.effectiveRoles = command.role === 'administrator' ? ['employee', 'administrator'] : ['employee']
  }
  if (command.action === 'profile') {
    desired.firstName = command.firstName ?? desired.firstName
    desired.lastName = command.lastName ?? desired.lastName
    if (command.email && command.email !== desired.email) {
      desired.email = command.email
      desired.emailVerified = false
      desired.requiredActions = [...new Set([...desired.requiredActions, 'VERIFY_EMAIL'])]
    }
  }
  return desired
}

function failed(operation: Operation, reason: string): FinishInput & { state: 'failed' } {
  return { state: 'failed', httpStatus: 503, reason, receipt: {
    operationId: operation.operationId, userId: operation.targetId, state: 'failed', email: null,
    error: adminErrorBody('IDENTITY_UNAVAILABLE'),
  } }
}

function completed(operation: Operation, reason: string, email: 'requested' | 'unknown' | 'failed' | null = null): FinishInput & { state: 'completed' } {
  return { state: 'completed', httpStatus: operation.action === 'create' ? 201 : 200, reason,
    receipt: { operationId: operation.operationId, userId: operation.targetId, state: 'completed', email },
    audit: email ? { email } : undefined }
}

function emailOutcome(operation: Operation) {
  if (operation.phase === 'acknowledged:credential-email') return 'requested'
  if (operation.phase === 'dispatching:credential-email') return 'unknown'
  return 'failed'
}

async function inspect(directory: KeycloakDirectory, repository: ManagementRepository, operation: Operation, data: RecoveryData) {
  const { command, before } = data
  const current = command.action === 'create'
    ? (await directory.findByUsername(command.username)).find(user => user.marker === operation.marker) ?? null
    : before ? await directory.get(before.local.subject) : null
  const local = operation.targetId ? await repository.localById(operation.targetId) : null
  const desired = command.action !== 'create' && before ? desiredProfile(data) : null
  const setupSnapshot = command.action === 'create' ? data.created : command.action === 'credential-email' && command.purpose === 'setup' ? before?.provider : undefined
  return {
    operationId: operation.operationId, action: command.action, phase: operation.phase, state: operation.state,
    userId: operation.targetId, providerIdentityFound: !!current, providerRole: current?.role ?? null,
    providerEnabled: current?.enabled ?? null, localBlocked: local?.blocked ?? null,
    matchesBefore: !!(current && before && matches(current, before.provider)),
    matchesDesired: !!(current && desired && matches(current, desired)),
    matchesSetupProgress: !!(current && setupSnapshot && emailOutcome(operation) !== 'failed' && setupProgressMatches(current, setupSnapshot)),
  }
}

export async function resolveManagementOperation(directory: KeycloakDirectory, repository: ManagementRepository, operation: Operation,
  data: RecoveryData, issuer: string, result: 'complete' | 'fail', reason: string) {
  const { command, before } = data
  if (command.action === 'create') {
    const found = await directory.findByUsername(command.username)
    const current = found.find(user => user.marker === operation.marker)
    if (result === 'fail') {
      requireCondition(!current && !operation.targetId && !data.subject, 'An identified creation must be reconciled, preserving its identity.')
      return repository.reconcile(operation, failed(operation, reason))
    }
    requireCondition(current && current.enabled && sameRoles(current, 'employee') &&
      current.firstName === command.firstName && current.lastName === command.lastName && current.email === command.email &&
      (!data.subject || current.subject === data.subject), 'The created identity does not match the intended employee.')
    const email = emailOutcome(operation)
    const expected = data.created
    requireCondition(expected
      ? email === 'failed' ? matches(current, expected) : setupProgressMatches(current, expected)
      : !current.emailVerified && current.requiredActions.includes('UPDATE_PASSWORD') && current.requiredActions.includes('VERIFY_EMAIL'),
      'The created identity has an unexpected verification or password action state.')
    requireCondition((await directory.sessions(current.subject)).length === 0, 'End all affected provider sessions first.')
    const local = operation.targetId ? await repository.localById(operation.targetId) : await repository.bindCreated(operation, issuer, current.subject, true)
    requireCondition(local?.blocked && local.subject === current.subject && local.issuer === issuer, 'Local identity or access block does not match.')
    const active = await repository.activeOperation()
    requireCondition(active && active.internalId === operation.internalId, 'Active operation changed.')
    return repository.reconcile(active, { ...completed(active, reason, email), target: {
      id: local.id, generation: local.generation, role: 'employee', blocked: false, accessTransition: true, setupPending: true,
      emailUncertain: email === 'unknown', credentialEmailUntil: email === 'requested' ? new Date(Date.now() + 900_000) : null,
    } })
  }

  requireCondition(before && operation.targetId === before.local.id, 'Missing original identity snapshot.')
  const local = await repository.localById(before.local.id)
  const current = await directory.get(before.local.subject)
  requireCondition(local && local.issuer === issuer && local.subject === before.local.subject && current && !current.protected,
    'The local or provider identity is unavailable.')
  if (command.action === 'credential-email') {
    const email = emailOutcome(operation)
    requireCondition(command.purpose === 'setup' && email !== 'failed' ? setupProgressMatches(current, before.provider) : matches(current, before.provider),
      'The identity changed; verify and restore its expected state first.')
    requireCondition((result === 'fail') === (email === 'failed'), 'An acknowledged or uncertain email must preserve its outcome.')
    const input = email === 'failed' ? failed(operation, reason) : completed(operation, reason, email)
    return repository.reconcile(operation, { ...input, target: { id: local.id, generation: local.generation,
      role: local.role, blocked: local.blocked, emailUncertain: email === 'unknown',
      credentialEmailUntil: email === 'requested' ? new Date(Date.now() + 900_000) : local.credentialEmailUntil,
    } })
  }

  const desired = result === 'complete' ? desiredProfile(data) : before.provider
  requireCondition(matches(current, desired), 'The provider identity does not match the selected resolution.')
  const accessTransition = command.action === 'status' || command.action === 'role' ||
    (command.action === 'profile' && command.email !== undefined && command.email !== before.provider.email)
  if (accessTransition) requireCondition(local.blocked && (await directory.sessions(local.subject)).length === 0,
    'Keep local access blocked and end all affected provider sessions first.')
  const input = result === 'complete' ? completed(operation, reason) : failed(operation, reason)
  return repository.reconcile(operation, { ...input, target: {
    id: local.id, generation: local.generation, role: desired.role,
    blocked: result === 'complete' ? !desired.enabled : before.local.blocked, accessTransition,
    emailReverificationPending: result === 'complete' && accessTransition && command.action === 'profile' ? true : before.local.emailReverificationPending,
  } })
}

async function main(args: string[]) {
  const [action, id, ...rest] = args
  requireCondition(action === 'inspect' || action === 'resolve' || action === 'release-email-hold',
    'Usage: inspect <operationId> | resolve <operationId> <complete|fail> --confirm-quiescence <reason> | release-email-hold <userId> --confirm-quiescence <reason>')
  const identifier = parseUuid(id)
  const config = readAuthConfig()
  const repository = new ManagementRepository()
  const directory = new KeycloakDirectory(config)
  try {
    if (action === 'release-email-hold') {
      const [confirmation, reason] = rest
      requireCondition(rest.length === 2 && confirmation === '--confirm-quiescence' && validReason(reason), 'Quiescence and a non-sensitive reason are required.')
      await repository.releaseEmailHold(identifier, reason)
      console.log(JSON.stringify({ userId: identifier, released: true }))
      return
    }
    await repository.recoverAbandoned()
    const operation = await repository.activeOperation()
    requireCondition(operation?.operationId === identifier && operation.state === 'needs_review' && operation.encryptedPayload,
      'No matching operation awaiting review.')
    const data = openRecovery(Buffer.from(config.operationKey, 'base64'), operation.encryptedPayload)
    if (action === 'inspect') {
      requireCondition(rest.length === 0, 'Unexpected inspect arguments.')
      console.log(JSON.stringify(await inspect(directory, repository, operation, data)))
      return
    }
    const [result, confirmation, reason] = rest
    requireCondition(rest.length === 3 && (result === 'complete' || result === 'fail') && confirmation === '--confirm-quiescence' && validReason(reason),
      'A resolution, quiescence and a non-sensitive reason are required.')
    const updated = await resolveManagementOperation(directory, repository, operation, data, config.issuer.href, result, reason)
    console.log(JSON.stringify({ operationId: updated.operationId, userId: updated.targetId, state: updated.state }))
  } finally {
    await repository.onApplicationShutdown()
  }
}

function validReason(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim() === value && value.length >= 5 && value.length <= 200 && !/[\u0000-\u001f\u007f-\u009f]/.test(value)
}

if (require.main === module) {
  void main(process.argv.slice(2)).catch(error => {
    // Database and provider errors can contain identity details; only the known
    // local validation messages are relevant to this command's operator.
    console.error(error?.constructor === Error && typeof error.message === 'string' ? error.message : 'Recovery could not be verified.')
    process.exitCode = 1
  })
}
