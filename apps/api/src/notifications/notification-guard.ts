import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import type { Request, Response } from 'express'
import { protectedAccessError } from '../auth/session.guard'
import { SessionAccess } from '../auth/session-access'
import { notificationError } from './notification-errors'

export const NOTIFICATION_ORIGIN = Symbol('NOTIFICATION_ORIGIN')

@Injectable()
export class NotificationGuard implements CanActivate {
  constructor(@Inject(NOTIFICATION_ORIGIN) private readonly origin: string, private readonly access: SessionAccess) {}

  async canActivate(context: ExecutionContext) {
    const http = context.switchToHttp()
    const req = http.getRequest<Request>()
    const preferences = /^\/api\/notifications\/preferences\/?$/i.test(req.path)
    http.getResponse<Response>().setHeader('Cache-Control', preferences ? 'private, no-store' : 'no-store')
    const error = await protectedAccessError(this.access, req, http.getResponse<Response>(), this.origin)
    if (error) throw notificationError(error)
    if (preferences) {
      if (req.originalUrl.includes('?') || req.roomBookingInvalidAdminInput ||
          (req.method === 'PUT' ? !req.is('application/json')
            : Number(req.get('Content-Length') ?? 0) > 0 || req.get('Transfer-Encoding'))) {
        throw notificationError('INVALID_PREFERENCES')
      }
      return true
    }
    if (Object.keys(req.query).length || Number(req.get('Content-Length') ?? 0) > 0 || req.get('Transfer-Encoding')) {
      throw notificationError('INVALID_NOTIFICATION')
    }
    return true
  }
}
