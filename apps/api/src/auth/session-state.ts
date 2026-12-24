import type { Request } from 'express'
import type { Pool, PoolClient } from 'pg'
import { accessRole, applicationRoles, type AccessRole } from './roles'

export type SessionActor = {
  employeeId: string
  sessionId: string
  generation: number
  role: AccessRole
  expiresAt: number
  issuer: string
  subject: string
}

export function sessionActor(req: Request, allowPending = false): SessionActor | undefined {
  const { employeeId, idToken, generation, roles, expiresAt, providerSid, subject, issuer, assurance, verified } = req.session
  const parsed = applicationRoles(roles)
  if (!employeeId || !idToken || !providerSid || !subject || !issuer || !parsed ||
      (!allowPending && verified !== true) ||
      typeof generation !== 'number' || !Number.isInteger(generation) || generation < 0 ||
      typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= Date.now() ||
      (accessRole(parsed) === 'administrator' && assurance !== '2')) return
  return { employeeId, sessionId: req.sessionID, generation, role: accessRole(parsed), expiresAt, issuer, subject }
}

export async function transaction<T>(pool: Pool, run: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect()
  let discard = false
  try {
    await client.query('BEGIN')
    const result = await run(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    try { await client.query('ROLLBACK') } catch { discard = true }
    throw error
  } finally {
    client.release(discard)
  }
}

export async function currentSession(pool: Pool | PoolClient, actor: SessionActor) {
  const { rowCount } = await pool.query(`
    SELECT 1
    FROM employees e JOIN app_sessions s ON s.sid = $2
    WHERE e.id = $1::uuid AND e.access_generation = $3 AND NOT e.access_blocked
      AND e.access_role = $4 AND e.oidc_issuer = $6 AND e.oidc_subject = $7
      AND s.sess->>'verified' = 'true' AND s.sess->>'issuer' = $6 AND s.sess->>'subject' = $7
      AND s.sess->>'employeeId' = e.id::text AND s.sess->>'generation' = $3::text
      AND s.sess->>'expiresAt' = $5::text AND s.expire > clock_timestamp()::timestamp
      AND $5::bigint > extract(epoch FROM clock_timestamp()) * 1000
  `, [actor.employeeId, actor.sessionId, actor.generation, actor.role, actor.expiresAt, actor.issuer, actor.subject])
  return rowCount === 1
}

export async function storedSession(client: PoolClient, actor: SessionActor, requireVerified = true) {
  const { rowCount } = await client.query(`
    SELECT 1 FROM app_sessions
    WHERE sid = $1 AND sess->>'employeeId' = $2
      AND sess->>'generation' = $3::text AND sess->>'expiresAt' = $4::text
      AND sess->>'issuer' = $5 AND sess->>'subject' = $6
      AND (NOT $7::boolean OR sess->>'verified' = 'true')
      AND expire > clock_timestamp()::timestamp
      AND $4::bigint > extract(epoch FROM clock_timestamp()) * 1000
    FOR SHARE
  `, [actor.sessionId, actor.employeeId, actor.generation, actor.expiresAt, actor.issuer, actor.subject, requireVerified])
  return rowCount === 1
}

// Every domain write and private read locks employee access before its session.
// A future management command can exclusively lock the same employee before revocation.
export async function withActorTransaction<T>(
  pool: Pool, actor: SessionActor, revoked: () => Error, run: (client: PoolClient) => Promise<T>,
  bounded = false,
) {
  return transaction(pool, async client => {
    // Bound waits before taking the employee and session locks. A blocked room
    // mutation must release these locks so access revocation can proceed.
    if (bounded) await client.query("SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '8s'")
    const { rowCount } = await client.query(`
      SELECT 1 FROM employees
      WHERE id = $1::uuid AND access_generation = $2 AND NOT access_blocked AND access_role = $3
        AND oidc_issuer = $4 AND oidc_subject = $5
      FOR SHARE
    `, [actor.employeeId, actor.generation, actor.role, actor.issuer, actor.subject])
    if (rowCount !== 1 || !await storedSession(client, actor)) throw revoked()
    const result = await run(client)
    if (!await storedSession(client, actor)) throw revoked()
    return result
  })
}
