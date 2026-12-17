import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common'
import connectPgSimple from 'connect-pg-simple'
import session from 'express-session'
import { Pool } from 'pg'
import { AUTH_CONFIG, LOGIN_LIFETIME_MS, SESSION_COOKIE, SESSION_LIFETIME_MS, type AuthConfig } from './auth-config'

interface LoginAttempt {
  nonce: string
  verifier: string
}

declare module 'express-session' {
  interface SessionData {
    loginStarted?: boolean
    employeeId?: string
    idToken?: string
    expiresAt?: number
  }
}

@Injectable()
export class AuthStore implements OnApplicationShutdown {
  private readonly pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 })
  private readonly sessions = new (connectPgSimple(session))({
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
        httpOnly: true,
        sameSite: 'lax',
        secure: new URL(this.config.origin).protocol === 'https:',
        maxAge: SESSION_LIFETIME_MS,
      },
    })
  }

  async saveAttempt(sessionId: string, state: string, { nonce, verifier }: LoginAttempt) {
    await this.pool.query('DELETE FROM oidc_login_attempts WHERE expires_at <= now()')
    await this.pool.query(
      `INSERT INTO oidc_login_attempts (state, session_id, nonce, verifier, expires_at)
       VALUES ($1, $2, $3, $4, now() + $5 * interval '1 millisecond')`,
      [state, sessionId, nonce, verifier, LOGIN_LIFETIME_MS],
    )
  }

  async consumeAttempt(sessionId: string, state: string) {
    const { rows } = await this.pool.query<LoginAttempt>(
      `DELETE FROM oidc_login_attempts
       WHERE state = $1 AND session_id = $2 AND expires_at > now()
       RETURNING nonce, verifier`,
      [state, sessionId],
    )
    return rows[0]
  }

  async resolveEmployee(issuer: string, subject: string) {
    const { rows } = await this.pool.query<{ id: string }>(
      `INSERT INTO employees (oidc_issuer, oidc_subject) VALUES ($1, $2)
       ON CONFLICT (oidc_issuer, oidc_subject) DO UPDATE SET oidc_subject = EXCLUDED.oidc_subject
       RETURNING id`,
      [issuer, subject],
    )
    return rows[0].id
  }

  async onApplicationShutdown() {
    await this.sessions.close()
    await this.pool.end()
  }
}
