import { Injectable, ServiceUnavailableException, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common'
import type { Request, Response } from 'express'
import { SessionAccess } from './session-access'

export const identityUnavailable = () => new ServiceUnavailableException('Identity verification is unavailable.')

export async function protectedAccessError(
  access: SessionAccess, req: Request, res: Response, origin: string,
): Promise<'AUTHENTICATION_REQUIRED' | 'INVALID_ORIGIN' | 'IDENTITY_UNAVAILABLE' | undefined> {
  const result = await access.verify(req, res)
  if (result === 'invalid') return 'AUTHENTICATION_REQUIRED'
  if (result === 'unavailable') return 'IDENTITY_UNAVAILABLE'
  const read = req.method === 'GET' || req.method === 'HEAD'
  if (!read && req.get('Origin') !== origin) return 'INVALID_ORIGIN'
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly access: SessionAccess) {}

  async canActivate(context: ExecutionContext) {
    const http = context.switchToHttp()
    const res = http.getResponse<Response>()
    res.setHeader('Cache-Control', 'no-store')
    const result = await this.access.verify(http.getRequest<Request>(), res, true)
    if (result === 'unavailable') throw identityUnavailable()
    if (result !== 'valid') throw new UnauthorizedException()
    return true
  }
}
