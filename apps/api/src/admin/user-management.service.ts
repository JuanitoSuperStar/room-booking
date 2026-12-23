import { createHmac } from 'node:crypto'
import { Inject, Injectable, Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common'
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth-config'
import { type AccessRole } from '../auth/roles'
import { AdminError, type AdminErrorCode } from './admin-errors'
import { type AdminCommand, type DirectoryActor, type DirectoryQuery } from './admin-contract'
import { DirectoryProviderError, KeycloakDirectory, type DirectoryUser } from './keycloak-directory'
import { ManagementRepository, ManagementStoreError, type LocalUser, type Operation } from './management-repository'
import { directoryItem, eligibleAdministrator, sameRoles, userActions, userVersion, type ManagedUser, type UserAction } from './user-policy'

import { sealRecovery, type RecoveryData } from './management-crypto'

type Receipt = Record<string, unknown>
type CommandResponse = { status: number; body: Receipt; retryAfter?: number; location?: string }
type EmailOutcome = 'requested' | 'failed' | 'unknown' | null

type FinalTarget = {
  id: string; generation?: number; role: AccessRole | null; blocked: boolean; accessTransition?: boolean
  setupPending?: boolean; emailReverificationPending?: boolean; credentialEmailUntil?: Date | null; emailUncertain?: boolean
}

const cooldownMs = 15 * 60 * 1000
const recognizedStoreErrors = new Set([
  'AUTHENTICATION_REQUIRED', 'CHANGE_IN_PROGRESS', 'IDEMPOTENCY_CONFLICT', 'STALE_USER', 'LAST_ADMIN',
  'OPERATION_NOT_FOUND', 'USER_NOT_FOUND', 'SELF_PROTECTED', 'ACTION_UNAVAILABLE',
])

function adminError(error: unknown) {
  if (error instanceof AdminError) return error
  if (error instanceof ManagementStoreError && recognizedStoreErrors.has(error.code)) {
    return new AdminError(error.code as AdminErrorCode)
  }
  if (error instanceof DirectoryProviderError && error.kind === 'rejected') return new AdminError('DIRECTORY_ERROR')
  if (error instanceof DirectoryProviderError && error.kind === 'conflict') return new AdminError('DIRECTORY_ERROR')
  return new AdminError('IDENTITY_UNAVAILABLE')
}

function canonical(value: Record<string, unknown>) {
  return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))))
}

function receipt(operation: Operation, state: string, email: EmailOutcome = null, extra: Receipt = {}): Receipt {
  return { operationId: operation.operationId, userId: operation.targetId, state, email, ...extra }
}

function commandReply(operation: Operation): CommandResponse {
  const body = operation.receipt ?? receipt(operation, operation.state)
  if (operation.state === 'pending' || operation.state === 'needs_review') {
    return { status: 202, body, retryAfter: 3 }
  }
  if (operation.state === 'failed') {
    const retryAfter = typeof body.retryAfter === 'number' ? body.retryAfter : undefined
    return { status: operation.httpStatus ?? 503, body: (body.error ?? new AdminError('IDENTITY_UNAVAILABLE').body) as Receipt, retryAfter }
  }
  return {
    status: operation.httpStatus ?? 200, body,
    ...(operation.httpStatus === 201 && operation.targetId ? { location: '/api/admin/users/' + operation.targetId } : {}),
  }
}

// Every external mutation is preceded by durable intent. A lost acknowledgement
// cannot be inferred from a subsequent unchanged provider read.
class Execution {
  before?: ManagedUser
  prepared?: LocalUser
  preparing = false
  accessTransition = false
  acknowledgedWrites = 0
  dispatched = false
  recovery: RecoveryData

  constructor(
    readonly repository: ManagementRepository, public operation: Operation,
    readonly command: AdminCommand, private readonly seal: (data: RecoveryData) => string,
  ) {
    this.recovery = { command }
  }

  async phase(name: string, targetId?: string, recovery?: RecoveryData) {
    if (recovery) this.recovery = recovery
    this.operation = await this.repository.phase(this.operation, name, targetId, recovery ? this.seal(recovery) : undefined)
  }

  async write<T>(name: string, run: () => Promise<T>): Promise<T> {
    await this.phase('dispatching:' + name)
    this.dispatched = true
    let value: T
    try {
      value = await run()
    } catch (error) {
      if (error instanceof DirectoryProviderError && error.kind !== 'ambiguous') {
        this.dispatched = false
      }
      throw error
    }
    this.acknowledgedWrites++
    this.dispatched = false
    await this.phase('acknowledged:' + name)
    return value
  }

  finalTarget(overrides: Partial<FinalTarget> = {}): FinalTarget | undefined {
    const local = this.prepared ?? this.before?.local
    if (!local) return
    return { id: local.id, generation: local.generation, role: local.role, blocked: local.blocked, ...overrides }
  }
}

@Injectable()
export class UserManagementService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(UserManagementService.name)
  private readonly key: Buffer
  private worker?: NodeJS.Timeout

  constructor(
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    private readonly directory: KeycloakDirectory,
    private readonly repository: ManagementRepository,
  ) {
    this.key = Buffer.from(config.operationKey, 'base64')
  }

  onModuleInit() {
    // The database lease and phase checks coordinate recovery across replicas.
    this.worker = setInterval(() => {
      void this.repository.recoverAbandoned().catch(() => this.logger.warn('Management recovery is unavailable.'))
    }, 30_000)
    this.worker.unref()
  }

  onApplicationShutdown() {
    if (this.worker) clearInterval(this.worker)
  }

  private fingerprint(command: AdminCommand) {
    return createHmac('sha256', this.key).update(canonical(command)).digest('hex')
  }

  private async liveActor(actor: DirectoryActor) {
    await this.repository.assertActor(actor)
    const profile = await this.directory.get(actor.subject)
    if (!profile || profile.protected || !profile.enabled || profile.role !== 'administrator' ||
        !await this.directory.sessions(actor.subject).then(sessions => sessions.includes(actor.providerSid))) {
      throw new AdminError('AUTHENTICATION_REQUIRED')
    }
    await this.repository.assertActor(actor)
  }

  private async inventory(issuer: string): Promise<ManagedUser[]> {
    const providers = await this.directory.list()
    const existing = new Map((await this.repository.locals(issuer)).map(user => [user.subject, user]))
    // A creation marker without a local binding belongs to an interrupted
    // provisioning command, not to the legacy directory inventory.
    const managed = providers.filter(user => !user.protected && user.role && (!user.marker || existing.has(user.subject)))
    const locals = new Map((await this.repository.inventory(issuer, managed.map(user => user.subject))).map(user => [user.subject, user]))
    return managed.map(provider => ({ provider, local: locals.get(provider.subject)! }))
  }

  private async target(actor: DirectoryActor, userId: string): Promise<ManagedUser> {
    const local = await this.repository.localById(userId)
    if (!local || local.issuer !== actor.issuer) throw new AdminError('USER_NOT_FOUND')
    const provider = await this.directory.get(local.subject)
    if (!provider || provider.protected || !provider.role) throw new AdminError('USER_NOT_FOUND')
    return { local, provider }
  }

  private alternative(users: ManagedUser[], targetId: string) {
    return users.find(user => user.local.id !== targetId && eligibleAdministrator(user))
  }

  async list(actor: DirectoryActor, query: DirectoryQuery) {
    try {
      await this.liveActor(actor)
      const users = await this.inventory(actor.issuer)
      const search = query.q?.toLocaleLowerCase('en-US')
      const matching = users.filter(({ provider }) =>
        (!query.role || provider.role === query.role) &&
        (!query.status || provider.enabled === (query.status === 'enabled')) &&
        (!search || [provider.username, [provider.firstName, provider.lastName].filter(Boolean).join(' '), provider.email]
          .some(value => value?.toLocaleLowerCase('en-US').includes(search))))
      matching.sort((a, b) => a.provider.username.toLocaleLowerCase('en-US').localeCompare(b.provider.username.toLocaleLowerCase('en-US'), 'en-US') ||
        a.local.id.localeCompare(b.local.id))
      const start = (query.page - 1) * query.pageSize
      await this.liveActor(actor)
      return { items: matching.slice(start, start + query.pageSize).map(directoryItem), page: query.page, pageSize: query.pageSize, total: matching.length }
    } catch (error) { throw adminError(error) }
  }

  async detail(actor: DirectoryActor, userId: string) {
    try {
      await this.liveActor(actor)
      const users = await this.inventory(actor.issuer)
      const user = await this.target(actor, userId)
      const alternate = !!this.alternative(users, userId)
      const futureBookingCount = await this.repository.countFuture(userId)
      const now = Date.now()
      const actions = userActions(user, actor.employeeId, alternate, now)
      await this.liveActor(actor)
      return { ...directoryItem(user), version: userVersion(this.key, user, futureBookingCount, alternate, now), futureBookingCount, ...actions }
    } catch (error) { throw adminError(error) }
  }

  async operation(actor: DirectoryActor, operationId: string) {
    try {
      await this.repository.recoverAbandoned()
      const operation = await this.repository.getOperation(actor.employeeId, operationId)
      await this.liveActor(actor)
      if (!operation) throw new AdminError('OPERATION_NOT_FOUND')
      return operation.receipt ?? receipt(operation, operation.state)
    } catch (error) { throw adminError(error) }
  }

  async command(actor: DirectoryActor, operationId: string, command: AdminCommand): Promise<CommandResponse> {
    if (!this.config.directoryEnabled) throw new AdminError('IDENTITY_UNAVAILABLE')
    let reservation: Awaited<ReturnType<ManagementRepository['reserve']>>
    try {
      await this.liveActor(actor)
      await this.repository.recoverAbandoned()
      reservation = await this.repository.reserve(actor, {
        operationId, fingerprint: this.fingerprint(command), action: command.action,
        targetId: command.action === 'create' ? null : command.userId,
        encryptedPayload: sealRecovery(this.key, { command }), reason: 'reason' in command ? command.reason ?? null : null,
      })
    } catch (error) { throw adminError(error) }
    if (!reservation.created) return commandReply(reservation.operation)

    const execution = new Execution(this.repository, reservation.operation, command, data => sealRecovery(this.key, data))
    try {
      await this.liveActor(actor)
      const users = await this.inventory(actor.issuer)
      if (command.action === 'create') return await this.create(actor, execution, command)

      const target = await this.target(actor, command.userId)
      execution.before = target
      const alternative = this.alternative(users, target.local.id)
      const count = await this.repository.countFuture(target.local.id)
      const now = Date.now()
      if (target.local.id === actor.employeeId) throw new AdminError('SELF_PROTECTED')
      if (command.version !== userVersion(this.key, target, count, !!alternative, now)) throw new AdminError('STALE_USER')

      const action = this.requestedAction(command, target)
      this.requireAction(target, actor.employeeId, action, !!alternative, now)
      const changesAccess = command.action === 'status' || command.action === 'role' || action === 'changeEmail'
      const losesAdmin = target.provider.role === 'administrator' && (action === 'disable' || action === 'demote')
      let fallback: { id: string; generation: number } | undefined
      if (losesAdmin) {
        if (!alternative) throw new AdminError('LAST_ADMIN')
        const live = await this.directory.get(alternative.local.subject)
        if (!live || !eligibleAdministrator({ local: alternative.local, provider: live })) throw new AdminError('LAST_ADMIN')
        fallback = { id: alternative.local.id, generation: alternative.local.generation }
      }
      if (command.action === 'profile' && action === 'changeEmail') {
        const collisions = await this.directory.findByEmail(command.email!)
        if (collisions.some(user => user.subject !== target.local.subject)) throw new AdminError('EMAIL_TAKEN')
      }
      // Keep the reserved phase until the local block transaction commits.
      await execution.phase('reserved', target.local.id, { command, before: target })
      execution.preparing = true
      execution.prepared = (await this.repository.prepare(execution.operation, actor, {
        id: target.local.id, generation: target.local.generation, revision: target.local.revision,
        blocked: target.local.blocked, futureCount: count,
      }, { block: changesAccess, alternateAdmin: fallback, losesAdmin, emailReverification: action === 'changeEmail' }))!
      execution.preparing = false
      execution.accessTransition = changesAccess

      if (command.action === 'credential-email') {
        return await this.credential(actor, execution, target, command.purpose)
      }
      return await this.update(actor, execution, target, command, action)
    } catch (error) {
      return this.failure(execution, error)
    }
  }

  private requestedAction(command: Exclude<AdminCommand, { action: 'create' }>, target: ManagedUser): UserAction {
    switch (command.action) {
      case 'status':
        if (target.provider.enabled === command.enabled) throw new AdminError('ACTION_UNAVAILABLE')
        return command.enabled ? 'enable' : 'disable'
      case 'role':
        if (target.provider.role === command.role) throw new AdminError('ACTION_UNAVAILABLE')
        return command.role === 'administrator' ? 'promote' : 'demote'
      case 'credential-email':
        return command.purpose === 'setup' ? 'resendSetup' : 'sendReset'
      case 'profile':
        if (command.email !== undefined && command.email !== target.provider.email) {
          if (!command.confirmEmailChange || !command.reason) throw new AdminError('INVALID_REQUEST')
          return 'changeEmail'
        }
        if (command.email !== undefined) throw new AdminError('ACTION_UNAVAILABLE')
        if ((command.firstName === undefined || command.firstName === target.provider.firstName) &&
            (command.lastName === undefined || command.lastName === target.provider.lastName)) throw new AdminError('ACTION_UNAVAILABLE')
        return 'editName'
    }
  }

  private requireAction(target: ManagedUser, actorId: string, action: UserAction, alternate: boolean, now: number) {
    if (target.provider.role === 'administrator' && ['editName', 'changeEmail', 'resendSetup', 'sendReset'].includes(action)) {
      throw new AdminError('PROTECTED_ACCOUNT')
    }
    const actions = userActions(target, actorId, alternate, now)
    if (actions.allowedActions.includes(action)) return
    if (actions.restrictions.includes('LAST_ADMIN') && (action === 'disable' || action === 'demote')) throw new AdminError('LAST_ADMIN')
    if (actions.restrictions.includes('EMAIL_COOLDOWN') && ['enable', 'changeEmail', 'promote', 'resendSetup', 'sendReset'].includes(action)) {
      throw new AdminError('EMAIL_COOLDOWN')
    }
    throw new AdminError('ACTION_UNAVAILABLE')
  }

  private async verify(subject: string, expected: (user: DirectoryUser) => boolean) {
    const actual = await this.directory.get(subject)
    if (!actual || !expected(actual)) throw new Error('Unverified directory write.')
    return actual
  }

  private async create(actor: DirectoryActor, execution: Execution, command: Extract<AdminCommand, { action: 'create' }>) {
    if ((await this.directory.findByUsername(command.username)).length) throw new AdminError('USERNAME_TAKEN')
    if ((await this.directory.findByEmail(command.email)).length) throw new AdminError('EMAIL_TAKEN')
    execution.preparing = true
    await this.repository.prepare(execution.operation, actor, null, { block: false })
    execution.preparing = false
    await this.liveActor(actor)
    let subject: string
    try {
      subject = await execution.write('create-disabled', () => this.directory.createDisabled({
        username: command.username, firstName: command.firstName, lastName: command.lastName,
        email: command.email, marker: execution.operation.marker,
      }))
    } catch (error) {
      if (error instanceof DirectoryProviderError && error.kind === 'conflict') {
        if ((await this.directory.findByUsername(command.username)).length) throw new AdminError('USERNAME_TAKEN')
        if ((await this.directory.findByEmail(command.email)).length) throw new AdminError('EMAIL_TAKEN')
      }
      throw error
    }
    await execution.phase('created-identity', undefined, { command, subject })
    await this.verify(subject, user => user.marker === execution.operation.marker && !user.enabled &&
      user.username === command.username && user.firstName === command.firstName && user.lastName === command.lastName &&
      user.email === command.email && !user.emailVerified && user.directRoles.length === 0 &&
      ['VERIFY_EMAIL', 'UPDATE_PASSWORD'].every(action => user.requiredActions.includes(action)))

    await this.liveActor(actor)
    await execution.write('grant-employee', () => this.directory.assignRole(subject, 'employee', true))
    await this.verify(subject, user => sameRoles(user, 'employee') && !user.enabled && user.marker === execution.operation.marker)
    execution.prepared = await this.repository.bindCreated(execution.operation, actor.issuer, subject)
    await execution.phase('bound-identity', execution.prepared.id, { command, subject })
    execution.accessTransition = true
    await this.liveActor(actor)
    await execution.write('enable-created', () => this.directory.update(subject, { enabled: true }))
    const created = await this.verify(subject, user => sameRoles(user, 'employee') && user.enabled && user.marker === execution.operation.marker &&
      user.username === command.username && user.firstName === command.firstName && user.lastName === command.lastName &&
      user.email === command.email && !user.emailVerified && ['VERIFY_EMAIL', 'UPDATE_PASSWORD'].every(action => user.requiredActions.includes(action)))
    await execution.phase('enabled-identity', execution.prepared.id, { command, subject, created })
    await this.liveActor(actor)
    const email = await this.sendEmail(execution, subject, 'setup')
    return this.complete(execution, 201, email, execution.finalTarget({
      role: 'employee', blocked: false, accessTransition: true, setupPending: true,
      credentialEmailUntil: email === 'requested' ? new Date(Date.now() + cooldownMs) : null,
      emailUncertain: email === 'unknown',
    }), { fields: ['username', 'firstName', 'lastName', 'email', 'role', 'enabled'], toRole: 'employee', toEnabled: true, email })
  }

  private async endSessions(execution: Execution, subject: string) {
    const previous = await this.directory.sessions(subject)
    await execution.write('logout', () => this.directory.logout(subject))
    const remaining = await this.directory.sessions(subject)
    if (remaining.some(id => previous.includes(id))) throw new Error('Unverified provider logout.')
  }

  private async update(
    actor: DirectoryActor, execution: Execution, target: ManagedUser,
    command: Exclude<AdminCommand, { action: 'create' | 'credential-email' }>, action: UserAction,
  ) {
    const subject = target.local.subject
    const prior = target.provider
    let desiredRole = prior.role!
    let desiredEnabled = prior.enabled
    const audit: Receipt = {}
    await this.liveActor(actor)
    if (command.action === 'status') {
      desiredEnabled = command.enabled
      audit.fromEnabled = prior.enabled
      audit.toEnabled = desiredEnabled
      await execution.write('set-status', () => this.directory.update(subject, { enabled: desiredEnabled }))
    } else if (command.action === 'role') {
      desiredRole = command.role
      audit.fromRole = prior.role
      audit.toRole = desiredRole
      await execution.write('set-role', () => this.directory.assignRole(subject, 'administrator', desiredRole === 'administrator'))
    } else {
      const patch = {
        ...(command.firstName !== undefined ? { firstName: command.firstName } : {}),
        ...(command.lastName !== undefined ? { lastName: command.lastName } : {}),
        ...(action === 'changeEmail' ? {
          email: command.email!, emailVerified: false as const,
          requiredActions: [...new Set([...prior.requiredActions, 'VERIFY_EMAIL'])],
        } : {}),
      }
      audit.fields = Object.keys(patch)
      try {
        await execution.write('edit-profile', () => this.directory.update(subject, patch))
      } catch (error) {
        if (error instanceof DirectoryProviderError && error.kind === 'conflict' && command.email &&
            (await this.directory.findByEmail(command.email)).some(user => user.subject !== subject)) {
          throw new AdminError('EMAIL_TAKEN')
        }
        throw error
      }
    }

    const expected = (user: DirectoryUser) => sameRoles(user, desiredRole) && user.enabled === desiredEnabled &&
      user.username === prior.username &&
      user.firstName === (command.action === 'profile' ? command.firstName ?? prior.firstName : prior.firstName) &&
      user.lastName === (command.action === 'profile' ? command.lastName ?? prior.lastName : prior.lastName) &&
      user.email === (action === 'changeEmail' && command.action === 'profile' ? command.email : prior.email) &&
      (action === 'changeEmail' ? !user.emailVerified && user.requiredActions.includes('VERIFY_EMAIL') && prior.requiredActions.every(value => user.requiredActions.includes(value)) : user.emailVerified === prior.emailVerified &&
        user.requiredActions.slice().sort().join(',') === prior.requiredActions.slice().sort().join(','))
    await this.verify(subject, expected)
    if (execution.accessTransition) {
      await this.endSessions(execution, subject)
      await this.verify(subject, expected)
    }
    return this.complete(execution, 200, null, execution.finalTarget({
      role: desiredRole, blocked: !desiredEnabled, accessTransition: execution.accessTransition,
      ...(action === 'changeEmail' ? { emailReverificationPending: true } : {}),
    }), audit)
  }

  private async sendEmail(execution: Execution, subject: string, purpose: 'setup' | 'reset'): Promise<EmailOutcome> {
    try {
      await execution.write('credential-email', () => this.directory.credentialEmail(subject, purpose))
      return 'requested'
    } catch (error) {
      if (error instanceof DirectoryProviderError) {
        if (execution.dispatched) {
          // A request may still issue a link after a timeout. Keep the target's
          // cooldown unbounded until an operator establishes quiescence.
          execution.dispatched = false
          return 'unknown'
        }
        return 'failed'
      }
      throw error
    }
  }

  private async credential(actor: DirectoryActor, execution: Execution, target: ManagedUser, purpose: 'setup'|'reset') {
    await this.liveActor(actor)
    const email = await this.sendEmail(execution, target.local.subject, purpose)
    if (email === 'failed') throw new AdminError('EMAIL_REQUEST_FAILED')
    return this.complete(execution, 200, email, execution.finalTarget({
      credentialEmailUntil: email === 'requested' ? new Date(Date.now() + cooldownMs) : null,
      emailUncertain: email === 'unknown',
    }), { email, purpose })
  }

  private async complete(execution: Execution, status: number, email: EmailOutcome, target?: FinalTarget, audit?: Receipt) {
    try {
      // The receipt and local state are committed together. An unknown commit
      // outcome is returned as pending and can be checked by operation ID.
      const operation = await this.repository.finish(execution.operation, {
        state: 'completed', httpStatus: status, receipt: receipt(execution.operation, 'completed', email),
        target, audit,
      })
      return commandReply(operation)
    } catch {
      return { status: 202, body: receipt(execution.operation, 'pending'), retryAfter: 3 }
    }
  }

  private async failure(execution: Execution, error: unknown): Promise<CommandResponse> {
    if (execution.preparing && !(error instanceof ManagementStoreError)) {
      // A lost commit acknowledgement may conceal a committed local access block.
      // Allow the lease recovery process to inspect the durable phase.
      return { status: 202, body: receipt(execution.operation, 'pending'), retryAfter: 3 }
    }
    const uncertain = execution.dispatched || execution.acknowledgedWrites > 0
    try {
      if (uncertain) {
        let targetId = execution.operation.targetId
        // Find an interrupted creation only by exact username and the
        // server-generated marker. Never adopt a conflicting identity.
        if (execution.command.action === 'create' && !targetId) {
          const matching = await this.directory.findByUsername(execution.command.username).catch(() => [])
          const found = matching.find(user => user.marker === execution.operation.marker)
          if (found && !found.enabled) {
            await execution.phase('creation-needs-review', undefined, { command: execution.command, subject: found.subject })
          }
          targetId = execution.operation.targetId
        }
        const operation = await this.repository.finish(execution.operation, {
          state: 'needs_review', httpStatus: 202,
          receipt: { ...receipt(execution.operation, 'needs_review'), userId: targetId },
          reason: 'Provider outcome requires operator reconciliation',
        })
        return commandReply(operation)
      }
      const failure = adminError(error)
      const target = execution.accessTransition && execution.before ? execution.finalTarget({
        role: execution.before.local.role, blocked: execution.before.local.blocked, accessTransition: true,
        emailReverificationPending: execution.before.local.emailReverificationPending,
      }) : undefined
      const retryAfter = failure.code === 'EMAIL_COOLDOWN'
        ? Math.max(1, Math.ceil(((execution.before?.local.credentialEmailUntil?.getTime() ?? (Date.now() + cooldownMs)) - Date.now()) / 1000))
        : undefined
      const operation = await this.repository.finish(execution.operation, {
        state: 'failed', httpStatus: failure.statusCode,
        receipt: receipt(execution.operation, 'failed', null, { error: failure.body, ...(retryAfter !== undefined ? { retryAfter } : {}) }),
        target,
      })
      return commandReply(operation)
    } catch {
      return { status: 202, body: receipt(execution.operation, 'pending'), retryAfter: 3 }
    }
  }
}
