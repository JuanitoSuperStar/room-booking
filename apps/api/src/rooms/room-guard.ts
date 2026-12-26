import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import type { Request, Response } from 'express'
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth-config'
import { SessionAccess } from '../auth/session-access'
import { RoomError, type RoomErrorCode } from './room-contract'

export async function roomAccessError(access: SessionAccess, req: Request, res: Response, origin: string, admin: boolean): Promise<RoomErrorCode | undefined> {
  const result = await access.verify(req, res)
  if (result === 'invalid') return 'AUTHENTICATION_REQUIRED'
  if (result === 'unavailable') return 'IDENTITY_UNAVAILABLE'
  const read = req.method === 'GET' || req.method === 'HEAD'
  const path = req.originalUrl.split('?')[0]
  const schedule = /^\/api\/admin\/rooms\/[^/]+\/(?:schedule|weekly|closures)(?:\/|$)/i.test(path) ||
    /\/impact\/?$/i.test(path) && req.body?.command !== 'status'
  const permission = /^\/api\/admin\/audit(?:\/|$)/i.test(path) ? 'audit:read'
    : /^\/api\/admin\/bookings(?:\/|$)/i.test(path) ? (read ? 'bookings:read' : 'bookings:cancel')
    : schedule ? (read ? 'schedules:read' : 'schedules:manage') : (read ? 'rooms:read' : 'rooms:manage')
  if (admin && !req.roomBookingProfile?.permissions.includes(permission)) return 'ADMIN_REQUIRED'
  if (!read && req.get('Origin') !== origin) return 'INVALID_ORIGIN'
}
@Injectable()
export class RoomGuard implements CanActivate {
  constructor(private readonly access: SessionAccess, @Inject(AUTH_CONFIG) private readonly config: AuthConfig) {}
  async canActivate(context: ExecutionContext) {
    const http = context.switchToHttp()
    const req = http.getRequest<Request>(), res = http.getResponse<Response>()
    res.setHeader('Cache-Control', 'no-store')
    const error = await roomAccessError(this.access, req, res, this.config.origin, /^\/api\/admin\/(?:rooms|bookings|audit)(?:\/|\?|$)/i.test(req.originalUrl))
    if (error) throw new RoomError(error)
    return true
  }
}
