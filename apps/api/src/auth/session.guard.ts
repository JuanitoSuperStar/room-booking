import { Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common'
import type { Request } from 'express'

export function activeSession(req: Request) {
  return !!req.session.employeeId && !!req.session.idToken && (req.session.expiresAt ?? 0) > Date.now()
}

@Injectable()
export class SessionGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    if (!activeSession(context.switchToHttp().getRequest<Request>())) throw new UnauthorizedException()
    return true
  }
}
