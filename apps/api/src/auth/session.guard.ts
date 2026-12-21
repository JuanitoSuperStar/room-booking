import { Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common'
import type { Request, Response } from 'express'

export function activeSession(req: Request) {
  return !!req.session.employeeId && !!req.session.idToken && (req.session.expiresAt ?? 0) > Date.now()
}

export function protectedAccessError(req: Request, origin: string): 'AUTHENTICATION_REQUIRED' | 'INVALID_ORIGIN' | undefined {
  if (!activeSession(req)) return 'AUTHENTICATION_REQUIRED'
  const read = req.method === 'GET' || req.method === 'HEAD'
  if (!read && req.get('Origin') !== origin) return 'INVALID_ORIGIN'
}

@Injectable()
export class SessionGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const http = context.switchToHttp()
    http.getResponse<Response>().setHeader('Cache-Control', 'no-store')
    if (!activeSession(http.getRequest<Request>())) throw new UnauthorizedException()
    return true
  }
}
