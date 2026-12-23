import { Injectable, type OnApplicationShutdown } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { Pool, type PoolClient } from 'pg'
import { currentSession, storedSession, transaction, type SessionActor } from '../auth/session-state'
import type { AccessRole } from '../auth/roles'

export interface LocalUser {
  id: string
  issuer: string
  subject: string
  generation: number
  blocked: boolean
  changedAt: Date | null
  role: AccessRole | null
  lastAdminGeneration: number | null
  setupPending: boolean
  emailReverificationPending: boolean
  lastVerifiedSignInAt: Date | null
  credentialEmailUntil: Date | null
  emailUncertain: boolean
  revision: number
}

export type OperationState = 'pending' | 'completed' | 'failed' | 'needs_review'

export interface Operation {
  internalId: string
  actorId: string
  operationId: string
  targetId: string | null
  action: string
  marker: string
  fingerprint: string
  state: OperationState
  phase: string
  encryptedPayload: string | null
  receipt: Record<string, unknown> | null
  httpStatus: number | null
  reason: string | null
  leaseId: string
  leaseUntil: Date
  createdAt: Date
  updatedAt: Date
}

export interface ReserveInput {
  operationId: string
  fingerprint: string
  action: string
  targetId: string | null
  encryptedPayload: string | null
  reason?: string | null
}

type TargetSnapshot = { id: string; generation: number; revision: number; futureCount?: number; blocked: boolean }
type Preparation = {
  block: boolean
  losesAdmin?: boolean
  alternateAdmin?: { id: string; generation: number }
  emailReverification?: boolean
}
type TargetOutcome = {
  id: string
  generation?: number
  role: AccessRole | null
  blocked: boolean
  accessTransition?: boolean
  setupPending?: boolean
  emailReverificationPending?: boolean
  credentialEmailUntil?: Date | null
  emailUncertain?: boolean
}
export interface FinishInput {
  state: 'completed' | 'failed' | 'needs_review'
  httpStatus: number
  receipt: Record<string, unknown>
  target?: TargetOutcome
  reason?: string | null
  audit?: Record<string, unknown>
}

export class ManagementStoreError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'ManagementStoreError'
  }
}

const localColumns = `id, oidc_issuer AS issuer, oidc_subject AS subject, access_generation AS generation,
  access_blocked AS blocked, access_changed_at AS "changedAt", access_role AS role, last_admin_generation AS "lastAdminGeneration",
  setup_pending AS "setupPending", email_reverification_pending AS "emailReverificationPending",
  last_verified_sign_in_at AS "lastVerifiedSignInAt", credential_email_until AS "credentialEmailUntil",
  email_uncertain AS "emailUncertain", directory_revision AS revision`

const operationColumns = `internal_id AS "internalId", actor_id AS "actorId", operation_id AS "operationId",
  target_id AS "targetId", action, marker, fingerprint, state, phase, encrypted_payload AS "encryptedPayload",
  receipt, http_status AS "httpStatus", reason, lease_id AS "leaseId", lease_until AS "leaseUntil",
  created_at AS "createdAt", updated_at AS "updatedAt"`

const lease = "clock_timestamp() + interval '120 seconds'"

const knownFields = new Set(['username', 'firstName', 'lastName', 'email', 'emailVerified', 'enabled', 'role', 'requiredActions'])

function auditDetails(value?: Record<string, unknown>) {
  if (!value) return null
  const safe: Record<string, unknown> = {}
  for (const key of ['changedFields', 'fields']) {
    if (Array.isArray(value[key])) safe[key] = value[key].filter(field => typeof field === 'string' && knownFields.has(field))
  }
  for (const key of ['role', 'oldRole', 'newRole', 'fromRole', 'toRole']) {
    if (value[key] === 'employee' || value[key] === 'administrator') safe[key] = value[key]
  }
  for (const key of ['enabled', 'oldEnabled', 'newEnabled', 'fromEnabled', 'toEnabled']) {
    if (typeof value[key] === 'boolean') safe[key] = value[key]
  }
  if (['requested', 'failed', 'unknown'].includes(String(value.email))) safe.email = value.email
  return safe
}

function outcomeCode(receipt: Record<string, unknown>) {
  if (typeof receipt.code === 'string' && /^[A-Z_]+$/.test(receipt.code)) return receipt.code
  const error = receipt.error
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[A-Z_]+$/.test(error.code)) {
    return error.code
  }
  return null
}

@Injectable()
export class ManagementRepository implements OnApplicationShutdown {
  private readonly pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 })

  async inventory(issuer: string, subjects: string[]) {
    if (!subjects.length) return []
    return transaction(this.pool, async client => {
      await client.query(
        `INSERT INTO employees (oidc_issuer, oidc_subject)
         SELECT $1, subject FROM unnest($2::text[]) AS subject ORDER BY subject
         ON CONFLICT (oidc_issuer, oidc_subject) DO NOTHING`,
        [issuer, [...new Set(subjects)]],
      )
      const { rows } = await client.query<LocalUser>(
        `SELECT ${localColumns} FROM employees WHERE oidc_issuer = $1 AND oidc_subject = ANY($2::text[])`,
        [issuer, subjects],
      )
      return rows
    })
  }

  async localById(id: string) {
    const { rows } = await this.pool.query<LocalUser>(`SELECT ${localColumns} FROM employees WHERE id = $1`, [id])
    return rows[0] ?? null
  }

  async locals(issuer: string) {
    const { rows } = await this.pool.query<LocalUser>(`SELECT ${localColumns} FROM employees WHERE oidc_issuer = $1`, [issuer])
    return rows
  }

  async countFuture(id: string, client: PoolClient | Pool = this.pool) {
    const { rows: [row] } = await client.query<{ count: number }>('SELECT public.employee_future_booking_count($1) AS count', [id])
    return row.count
  }

  async assertActor(actor: SessionActor) {
    if (actor.role !== 'administrator' || !await currentSession(this.pool, actor)) {
      throw new ManagementStoreError('AUTHENTICATION_REQUIRED')
    }
  }

  private async lockActor(client: PoolClient, actor: SessionActor) {
    const { rowCount } = await client.query(
      `SELECT 1 FROM employees WHERE id = $1 AND access_generation = $2 AND access_role = 'administrator'
        AND NOT access_blocked AND oidc_issuer = $3 AND oidc_subject = $4 FOR SHARE`,
      [actor.employeeId, actor.generation, actor.issuer, actor.subject],
    )
    if (actor.role !== 'administrator' || rowCount !== 1 || !await storedSession(client, actor)) {
      throw new ManagementStoreError('AUTHENTICATION_REQUIRED')
    }
  }

  private async lockCoordination(client: PoolClient) {
    const { rows: [row] } = await client.query<{ activeOperation: string | null }>(
      'SELECT active_operation AS "activeOperation" FROM management_coordination WHERE id = 1 FOR UPDATE',
    )
    if (!row) throw new Error('Management coordination row missing.')
    return row.activeOperation
  }

  private async lockOperation(client: PoolClient, operation: Operation) {
    const active = await this.lockCoordination(client)
    if (active !== operation.internalId) throw new ManagementStoreError('CHANGE_IN_PROGRESS')
    const { rows: [row] } = await client.query<Operation>(
      `SELECT ${operationColumns} FROM management_operations WHERE internal_id = $1
        AND lease_id = $2 AND state = 'pending' AND lease_until > clock_timestamp() FOR UPDATE`,
      [operation.internalId, operation.leaseId],
    )
    if (!row) throw new ManagementStoreError('CHANGE_IN_PROGRESS')
    return row
  }

  private async audit(client: PoolClient, operation: Pick<Operation, 'operationId' | 'targetId' | 'action' | 'reason'> & { actorId: string | null },
    event: string, code?: string | null, details?: Record<string, unknown>) {
    await client.query(
      `INSERT INTO management_audit (operation_id, actor_id, target_id, action, event, outcome_code, reason, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [operation.operationId, operation.actorId, operation.targetId, operation.action, event, code ?? null, operation.reason, auditDetails(details)],
    )
  }

  async reserve(actor: SessionActor, input: ReserveInput) {
    const result = await transaction(this.pool, async client => {
      const active = await this.lockCoordination(client)
      await this.lockActor(client, actor)
      const { rows: [existing] } = await client.query<Operation>(
        `SELECT ${operationColumns} FROM management_operations WHERE actor_id = $1 AND operation_id = $2`,
        [actor.employeeId, input.operationId],
      )
      const intent = { ...input, actorId: actor.employeeId, reason: input.reason ?? null }
      if (existing) {
        if (existing.fingerprint === input.fingerprint) return { operation: existing, created: false } as const
        await this.audit(client, intent, 'denied', 'IDEMPOTENCY_CONFLICT')
        return { code: 'IDEMPOTENCY_CONFLICT' } as const
      }
      if (active) {
        await this.audit(client, intent, 'denied', 'CHANGE_IN_PROGRESS')
        return { code: 'CHANGE_IN_PROGRESS' } as const
      }
      const { rows: [operation] } = await client.query<Operation>(
        `INSERT INTO management_operations (actor_id, operation_id, target_id, action, fingerprint, encrypted_payload, reason, lease_until)
         VALUES ($1, $2, $3, $4, $5, $6, $7, ${lease}) RETURNING ${operationColumns}`,
        [actor.employeeId, input.operationId, input.targetId, input.action, input.fingerprint, input.encryptedPayload, input.reason ?? null],
      )
      await client.query('UPDATE management_coordination SET active_operation = $1 WHERE id = 1', [operation.internalId])
      await this.audit(client, operation, 'intent')
      return { operation, created: true } as const
    })
    if ('code' in result) throw new ManagementStoreError(result.code!)
    return result
  }

  async getOperation(actorId: string, operationId: string) {
    const { rows } = await this.pool.query<Operation>(
      `SELECT ${operationColumns} FROM management_operations WHERE actor_id = $1 AND operation_id = $2`, [actorId, operationId],
    )
    return rows[0] ?? null
  }

  async prepare(operation: Operation, actor: SessionActor, target: TargetSnapshot | null, options: Preparation) {
    return transaction(this.pool, async client => {
      const active = await this.lockOperation(client, operation)
      if (!['reserved', 'validated'].includes(active.phase) || active.actorId !== actor.employeeId || active.targetId !== (target?.id ?? null)) {
        throw new ManagementStoreError('CHANGE_IN_PROGRESS')
      }
      await this.lockActor(client, actor)
      let row: LocalUser | null = null
      if (target) {
        if (target.id === actor.employeeId) throw new ManagementStoreError('SELF_PROTECTED')
        const { rows } = await client.query<LocalUser>(`SELECT ${localColumns} FROM employees WHERE id = $1 FOR UPDATE`, [target.id])
        row = rows[0] ?? null
        if (!row || row.issuer !== actor.issuer || row.generation !== target.generation || row.revision !== target.revision ||
            row.blocked !== target.blocked) throw new ManagementStoreError('STALE_USER')
        if (target.futureCount !== undefined && await this.countFuture(target.id, client) !== target.futureCount) {
          throw new ManagementStoreError('STALE_USER')
        }
        if (options.losesAdmin && !options.alternateAdmin) throw new ManagementStoreError('LAST_ADMIN')
        if (options.alternateAdmin) {
          const other = options.alternateAdmin
          if (other.id === target.id) throw new ManagementStoreError('LAST_ADMIN')
          const { rowCount } = await client.query(
            `SELECT 1 FROM employees WHERE id = $1 AND oidc_issuer = $2 AND access_generation = $3
             AND last_admin_generation = access_generation AND access_role = 'administrator'
             AND NOT access_blocked FOR SHARE`, [other.id, actor.issuer, other.generation],
          )
          if (rowCount !== 1) throw new ManagementStoreError('LAST_ADMIN')
        }
        if (options.block) {
          const { rows: [blocked] } = await client.query<LocalUser>(
            `UPDATE employees SET access_blocked = true, access_generation = access_generation + 1,
              access_changed_at = clock_timestamp(), last_admin_generation = NULL
             WHERE id = $1 RETURNING ${localColumns}`, [target.id],
          )
          await client.query("DELETE FROM app_sessions WHERE sess->>'employeeId' = $1", [target.id])
          row = blocked
        }
      }
      await client.query(
        `UPDATE management_operations SET phase = 'prepared', lease_until = ${lease}, updated_at = clock_timestamp()
         WHERE internal_id = $1`, [operation.internalId],
      )
      return row
    })
  }

  async phase(operation: Operation, phase: string, targetId?: string, encryptedPayload?: string | null) {
    return transaction(this.pool, async client => {
      const active = await this.lockOperation(client, operation)
      if (targetId !== undefined && active.targetId !== null && targetId !== active.targetId) {
        throw new ManagementStoreError('CHANGE_IN_PROGRESS')
      }
      const { rows: [row] } = await client.query<Operation>(
        `UPDATE management_operations SET phase = $2, target_id = COALESCE($3, target_id),
           encrypted_payload = CASE WHEN $4::boolean THEN $5::text ELSE encrypted_payload END,
           lease_until = ${lease}, updated_at = clock_timestamp() WHERE internal_id = $1 RETURNING ${operationColumns}`,
        [operation.internalId, phase, targetId ?? null, encryptedPayload !== undefined, encryptedPayload ?? null],
      )
      return row
    })
  }

  async bindCreated(operation: Operation, issuer: string, subject: string, recovery = false) {
    return transaction(this.pool, async client => {
      const active = recovery ? await this.lockReview(client, operation) : await this.lockOperation(client, operation)
      const { rows: [row] } = await client.query<LocalUser>(
        `INSERT INTO employees (oidc_issuer, oidc_subject, setup_pending, access_blocked)
         VALUES ($1, $2, true, true) ON CONFLICT (oidc_issuer, oidc_subject) DO UPDATE SET
           setup_pending = true, access_blocked = true, access_generation = employees.access_generation + 1,
           access_changed_at = clock_timestamp(), last_admin_generation = NULL
         RETURNING ${localColumns}`, [issuer, subject],
      )
      if (active.targetId && row.id !== active.targetId) throw new ManagementStoreError('CHANGE_IN_PROGRESS')
      await client.query("DELETE FROM app_sessions WHERE sess->>'employeeId' = $1", [row.id])
      await client.query(
        `UPDATE management_operations SET target_id = $2, lease_until = ${lease}, updated_at = clock_timestamp()
          WHERE internal_id = $1`, [operation.internalId, row.id],
      )
      return row
    })
  }

  async finish(operation: Operation, input: FinishInput) {
    return transaction(this.pool, async client => {
      const active = await this.lockOperation(client, operation)
      return this.finishLocked(client, active, input)
    })
  }

  private async finishLocked(client: PoolClient, operation: Operation, input: FinishInput) {
    if (input.target) {
      const target = input.target
      if (target.id !== operation.targetId) throw new ManagementStoreError('CHANGE_IN_PROGRESS')
      const { rows: [current] } = await client.query<LocalUser>(
        `SELECT ${localColumns} FROM employees WHERE id = $1 FOR UPDATE`, [target.id],
      )
      if (!current) throw new ManagementStoreError('STALE_USER')
      if (target.generation !== undefined && current.generation !== target.generation) throw new ManagementStoreError('STALE_USER')
      const transition = !!target.accessTransition
      if (transition && (!current.blocked || (input.state === 'needs_review' && !target.blocked))) {
        throw new ManagementStoreError('STALE_USER')
      }
      await client.query(
        `UPDATE employees SET directory_revision = directory_revision + 1,
          access_role = CASE WHEN $9::boolean THEN $2 ELSE access_role END,
          access_blocked = CASE WHEN $9::boolean THEN $3 ELSE access_blocked END,
          setup_pending = COALESCE($4, setup_pending), email_reverification_pending = COALESCE($5, email_reverification_pending),
          credential_email_until = CASE WHEN $6::boolean THEN $7::timestamptz ELSE credential_email_until END,
          email_uncertain = COALESCE($8, email_uncertain),
          access_changed_at = CASE WHEN $9::boolean THEN clock_timestamp() ELSE access_changed_at END,
          last_admin_generation = CASE WHEN $9::boolean THEN NULL ELSE last_admin_generation END
         WHERE id = $1`,
        [target.id, target.role, target.blocked, target.setupPending ?? null, target.emailReverificationPending ?? null,
          target.credentialEmailUntil !== undefined, target.credentialEmailUntil ?? null, target.emailUncertain ?? null, transition],
      )
    }
    const { rows: [updated] } = await client.query<Operation>(
      `UPDATE management_operations SET state = $2, http_status = $3, receipt = $4::jsonb,
        encrypted_payload = CASE WHEN $2 = 'needs_review' THEN encrypted_payload ELSE NULL END,
        updated_at = clock_timestamp() WHERE internal_id = $1 RETURNING ${operationColumns}`,
      [operation.internalId, input.state, input.httpStatus, JSON.stringify(input.receipt)],
    )
    const event = input.state === 'completed' ? 'completion' : input.state === 'needs_review' ? 'partial' : 'failure'
    await this.audit(client, { ...operation, reason: input.reason ?? operation.reason }, event, outcomeCode(input.receipt), input.audit)
    if (input.state !== 'needs_review') {
      await client.query('UPDATE management_coordination SET active_operation = NULL WHERE id = 1 AND active_operation = $1', [operation.internalId])
    }
    return updated
  }

  async recoverAbandoned() {
    return transaction(this.pool, async client => {
      const active = await this.lockCoordination(client)
      if (!active) return { failed: 0, needsReview: 0 }
      const { rows: [operation] } = await client.query<Operation>(
        `SELECT ${operationColumns} FROM management_operations WHERE internal_id = $1
         AND state = 'pending' AND lease_until <= clock_timestamp() FOR UPDATE`, [active],
      )
      if (!operation) return { failed: 0, needsReview: 0 }
      if (operation.phase === 'reserved' || operation.phase === 'validated') {
        const error = { code: 'IDENTITY_UNAVAILABLE', message: 'The operation stopped before updating the identity provider.' }
        await this.finishLocked(client, operation, {
          state: 'failed', httpStatus: 503,
          receipt: { operationId: operation.operationId, userId: operation.targetId, state: 'failed', email: null, error },
        })
        await this.audit(client, operation, 'recovery', 'IDENTITY_UNAVAILABLE')
        return { failed: 1, needsReview: 0 }
      }
      // A timeout or expired lease cannot prove that an externally dispatched
      // request is quiescent. Preserve the operation and any pre-write block.
      await this.finishLocked(client, operation, {
        state: 'needs_review', httpStatus: 202,
        receipt: { operationId: operation.operationId, userId: operation.targetId, state: 'needs_review', email: null },
      })
      await this.audit(client, operation, 'recovery', 'CHANGE_IN_PROGRESS')
      return { failed: 0, needsReview: 1 }
    })
  }

  async activeOperation() {
    const { rows } = await this.pool.query<Operation>(
      `SELECT ${operationColumns} FROM management_operations
       WHERE internal_id = (SELECT active_operation FROM management_coordination WHERE id = 1)`,
    )
    return rows[0] ?? null
  }

  // Operator-only recovery. The caller must first establish upstream
  // quiescence and verify the provider outcome. No HTTP handler calls this.
  async reconcile(operation: Operation, input: FinishInput & { state: 'completed' | 'failed' }) {
    return transaction(this.pool, async client => {
      const current = await this.lockReview(client, operation)
      await this.audit(client, { ...current, actorId: null, reason: input.reason ?? current.reason }, 'recovery', outcomeCode(input.receipt), input.audit)
      return this.finishLocked(client, current, input)
    })
  }

  private async lockReview(client: PoolClient, operation: Operation) {
    if (await this.lockCoordination(client) !== operation.internalId) throw new ManagementStoreError('CHANGE_IN_PROGRESS')
    const { rows: [current] } = await client.query<Operation>(
      `SELECT ${operationColumns} FROM management_operations WHERE internal_id = $1
       AND lease_id = $2 AND state = 'needs_review' FOR UPDATE`, [operation.internalId, operation.leaseId],
    )
    if (!current) throw new ManagementStoreError('CHANGE_IN_PROGRESS')
    return current
  }

  async releaseEmailHold(userId: string, reason: string) {
    return transaction(this.pool, async client => {
      if (await this.lockCoordination(client)) throw new ManagementStoreError('CHANGE_IN_PROGRESS')
      const { rows: [target] } = await client.query<LocalUser>(
        `SELECT ${localColumns} FROM employees WHERE id = $1 FOR UPDATE`, [userId],
      )
      if (!target) throw new ManagementStoreError('USER_NOT_FOUND')
      if (!target.emailUncertain) throw new ManagementStoreError('ACTION_UNAVAILABLE')
      const { rows: [updated] } = await client.query<LocalUser>(
        `UPDATE employees SET email_uncertain = false, directory_revision = directory_revision + 1,
         credential_email_until = GREATEST(credential_email_until, clock_timestamp() + interval '15 minutes')
         WHERE id = $1 RETURNING ${localColumns}`, [userId],
      )
      await this.audit(client, { actorId: null, operationId: randomUUID(), targetId: userId,
        action: 'credential-email', reason }, 'recovery')
      return updated
    })
  }

  async onApplicationShutdown() {
    await this.pool.end()
  }
}
