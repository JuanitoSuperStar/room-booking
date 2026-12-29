import { Inject, Injectable } from '@nestjs/common'
import type { Request, Response } from 'express'
import { AUTH_CONFIG, SESSION_COOKIE, type AuthConfig } from './auth-config'
import { AuthStore } from './auth-store'
import { KeycloakReader } from './keycloak-reader'
import { accessRole, permissions, type AppRole } from './roles'
import { sessionActor, type SessionActor } from './session-state'

export type SessionResult = 'valid' | 'invalid' | 'unavailable'

export interface SessionProfile {
  employeeId: string
  displayName: string
  roles: AppRole[]
  permissions: string[]
}

declare global {
  namespace Express {
    interface Request {
      roomBookingProfile?: SessionProfile
      roomBookingActor?: SessionActor
    }
  }
}

@Injectable()
export class SessionAccess {
  constructor(
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    private readonly store: AuthStore,
    private readonly reader: KeycloakReader,
  ) {}

  async destroy(req: Request, res: Response) {
    try {
      await new Promise<void>((resolve, reject) => {
        req.session.destroy(error => error ? reject(error) : resolve())
      })
    } finally {
      res.clearCookie(SESSION_COOKIE, {
        path: '/', httpOnly: true, sameSite: 'lax',
        secure: new URL(this.config.origin).protocol === 'https:',
      })
    }
  }

  private async reject(req: Request, res: Response): Promise<SessionResult> {
    if (req.session?.employeeId || req.session?.idToken) await this.destroy(req, res)
    return 'invalid'
  }

  async verify(req: Request, res: Response, includeReports = false): Promise<SessionResult> {
    try {
      const actor = sessionActor(req)
      if (!actor || actor.issuer !== this.config.issuer.href || !await this.store.isCurrent(actor)) return await this.reject(req, res)

      const result = await this.reader.read(req.session.subject!, req.session.providerSid!)
      if (result.status === 'denied') {
        await this.store.reconcileRole({ id: actor.employeeId, generation: actor.generation }, null)
        return await this.reject(req, res)
      }
      if (result.status !== 'valid') return await this.reject(req, res)
      const role = accessRole(result.roles)
      if (role !== actor.role) {
        await this.store.reconcileRole({ id: actor.employeeId, generation: actor.generation }, role)
        return await this.reject(req, res)
      }
      if (!await this.store.isCurrent(actor)) return await this.reject(req, res)
      const granted: string[] = permissions(result.roles)
      if (includeReports && role === 'administrator' && await this.store.canReadReports(actor)) {
        granted.push('reports:read')
      }
      req.roomBookingActor = actor
      req.roomBookingProfile = {
        employeeId: actor.employeeId, displayName: result.displayName,
        roles: result.roles, permissions: granted,
      }
      return 'valid'
    } catch {
      return 'unavailable'
    }
  }
}
