import { recipientDigest } from './email-address'
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common'
import connectPgSimple from 'connect-pg-simple'
import session from 'express-session'
import { Pool } from 'pg'
import { AUTH_CONFIG, LOGIN_LIFETIME_MS, SESSION_COOKIE, SESSION_LIFETIME_MS, type AuthConfig } from './auth-config'
import { type AccessRole, type AppRole } from './roles'
import { currentSession, storedSession, transaction, withActorTransaction, type SessionActor } from './session-state'

export interface LoginAttempt {
  nonce: string
  verifier: string
  startedAt: Date
  stepUpSubject: string | null
}

export interface AccessState {
  id: string
  generation: number
  blocked: boolean
  changedAt: Date | null
  role: AccessRole | null
}

const accessColumns = 'id, access_generation AS generation, access_blocked AS blocked, access_changed_at AS "changedAt", access_role AS role'

declare module 'express-session' {
  interface SessionData {
    loginStarted?: boolean
    employeeId?: string
    subject?: string
    issuer?: string
    verified?: boolean
    providerSid?: string
    idToken?: string
    generation?: number
    roles?: AppRole[]
    assurance?: string
    expiresAt?: number
  }
}

class ApplicationSessionStore extends connectPgSimple(session) {
  override set(sid: string, data: session.SessionData, callback?: (error?: unknown) => void) {
    // Once authenticated, the session is immutable. The login transaction
    // publishes it directly. Express may save again after rotating the cookie,
    // and that save must never restore a deleted or revoked session.
    if (data.verified === true) {
      callback?.()
      return
    }
    super.set(sid, data, callback)
  }
}

@Injectable()
export class AuthStore implements OnApplicationShutdown {
  private readonly pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 })
  private readonly sessions = new ApplicationSessionStore({
    pool: this.pool,
    tableName: 'app_sessions',
    disableTouch: true,
  })

  constructor(@Inject(AUTH_CONFIG) private readonly config: AuthConfig) {}

  middleware() {
    return session({
      name: SESSION_COOKIE,
      secret: this.config.sessionSecret,
      store: this.sessions,
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true, sameSite: 'lax',
        secure: new URL(this.config.origin).protocol === 'https:',
        maxAge: SESSION_LIFETIME_MS,
      },
    })
  }

  async saveAttempt(sessionId: string, state: string, nonce: string, verifier: string, prior?: LoginAttempt, subject?: string) {
    await this.pool.query('DELETE FROM oidc_login_attempts WHERE expires_at <= now()')
    await this.pool.query(
      `INSERT INTO oidc_login_attempts (state, session_id, nonce, verifier, expires_at, started_at, step_up_subject)
       VALUES ($1, $2, $3, $4, now() + $5 * interval '1 millisecond',
               COALESCE($6::timestamptz, clock_timestamp()), $7)`,
      [state, sessionId, nonce, verifier, LOGIN_LIFETIME_MS, prior?.startedAt ?? null, subject ?? null],
    )
  }

  async consumeAttempt(sessionId: string, state: string) {
    const { rows } = await this.pool.query<LoginAttempt>(
      `DELETE FROM oidc_login_attempts WHERE state = $1 AND session_id = $2 AND expires_at > now()
       RETURNING nonce, verifier, started_at AS "startedAt", step_up_subject AS "stepUpSubject"`,
      [state, sessionId],
    )
    return rows[0]
  }

  async accessForIdentity(issuer: string, subject: string) {
    const { rows } = await this.pool.query<AccessState>(
      `SELECT ${accessColumns} FROM employees WHERE oidc_issuer = $1 AND oidc_subject = $2`, [issuer, subject],
    )
    return rows[0]
  }

  async resolveEmployee(issuer: string, subject: string) {
    const { rows } = await this.pool.query<AccessState>(
      `INSERT INTO employees (oidc_issuer, oidc_subject) VALUES ($1, $2)
       ON CONFLICT (oidc_issuer, oidc_subject) DO UPDATE SET oidc_subject = EXCLUDED.oidc_subject
       RETURNING ${accessColumns}`,
      [issuer, subject],
    )
    return rows[0]
  }

  canReadReports(actor: SessionActor) {
    return withActorTransaction(this.pool, actor, () => new Error('AUTHENTICATION_REQUIRED'), async client => {
      const { rows } = await client.query<{ allowed: boolean }>('SELECT public.report_access($1) AS allowed', [actor])
      return rows[0].allowed
    }, true)
  }

  isCurrent(actor: SessionActor) {
    return currentSession(this.pool, actor)
  }

  // A generation observed before the provider read is required. A stale
  // request cannot revoke a newly reconciled generation or undo a management block.
  async reconcileRole(state: AccessState | { id: string; generation: number }, role: AccessRole | null) {
    await transaction(this.pool, async client => {
      const { rowCount } = await client.query(
        `UPDATE employees SET access_generation = access_generation + 1,
                access_changed_at = clock_timestamp(), access_role = $3, last_admin_generation = NULL
          WHERE id = $1::uuid AND access_generation = $2 AND NOT access_blocked
            AND access_role IS DISTINCT FROM $3`,
        [state.id, state.generation, role],
      )
      if (rowCount === 1) {
        await client.query("DELETE FROM app_sessions WHERE sess->>'employeeId' = $1", [state.id])
      }
    })
  }

  async completeLogin(actor: SessionActor, attempt: LoginAttempt, authenticatedAt: number, verifiedProfile: boolean | undefined, email?: string, clientId?: string) {
    const digest = verifiedProfile && clientId
      ? recipientDigest(this.config.sessionSecret, actor.issuer, actor.subject, email)
      : null
    return transaction(this.pool, async client => {
      const { rows: [state] } = await client.query<AccessState>(
        `SELECT ${accessColumns} FROM employees WHERE id = $1::uuid AND oidc_issuer = $2 AND oidc_subject = $3 FOR UPDATE`, [actor.employeeId, actor.issuer, actor.subject],
      )
      if (!state || state.blocked || state.generation !== actor.generation ||
          (state.role !== null && state.role !== actor.role) ||
          !freshAfterTransition(state, attempt, authenticatedAt) ||
          !await storedSession(client, actor, false)) return false
      await client.query(
        `UPDATE employees SET access_role = $2,
              recipient_digest = CASE WHEN $3::boolean IS NULL THEN recipient_digest ELSE $4 END,
              recipient_client_id = CASE WHEN $3::boolean IS NULL THEN recipient_client_id ELSE $5 END,
              directory_revision = directory_revision + CASE WHEN
                access_role IS DISTINCT FROM $2 OR
                last_admin_generation IS DISTINCT FROM (CASE WHEN $2 = 'administrator' THEN access_generation ELSE NULL END) OR
                ($3::boolean AND (setup_pending OR email_reverification_pending OR last_verified_sign_in_at IS NULL))
                THEN 1 ELSE 0 END,
              last_admin_generation = CASE WHEN $2 = 'administrator' THEN access_generation ELSE NULL END,
              setup_pending = CASE WHEN $3::boolean THEN false ELSE setup_pending END,
              email_reverification_pending = CASE WHEN $3::boolean THEN false ELSE email_reverification_pending END,
              last_verified_sign_in_at = CASE WHEN $3::boolean THEN clock_timestamp() ELSE last_verified_sign_in_at END
          WHERE id = $1::uuid`, [actor.employeeId, actor.role, verifiedProfile, digest, digest ? clientId : null],
      )
      // Only the committed transaction publishes an authenticated session. The
      // earlier express-session save creates a pending, unusable cookie record.
      await client.query(
        `UPDATE app_sessions SET sess = jsonb_set(sess::jsonb, '{verified}', 'true'::jsonb)::json WHERE sid = $1`,
        [actor.sessionId],
      )
      return true
    })
  }

  async onApplicationShutdown() {
    await this.sessions.close()
    await this.pool.end()
  }
}

export function freshAfterTransition(state: AccessState, attempt: LoginAttempt, authenticatedAt: number) {
  if (!state.changedAt) return true
  return attempt.startedAt > state.changedAt && authenticatedAt > Math.floor(state.changedAt.getTime() / 1000)
}
