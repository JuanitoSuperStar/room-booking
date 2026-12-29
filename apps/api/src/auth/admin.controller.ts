import { Controller, Get, Header, HttpException, Inject, Injectable, type CanActivate, type ExecutionContext, Req, UseGuards } from '@nestjs/common'
import { ApiBadRequestResponse, ApiCookieAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger'
import type { Request, Response } from 'express'
import { SESSION_SECURITY_SCHEME, sessionProfileResponse } from './auth-openapi'
import { SessionAccess } from './session-access'
import { AUTH_CONFIG, type AuthConfig } from './auth-config'

const adminErrors = {
  AUTHENTICATION_REQUIRED: [401, 'Sign in to access administration.'],
  ADMIN_REQUIRED: [403, 'Administrator access is required.'],
  INVALID_ORIGIN: [403, 'Invalid request origin.'],
  INVALID_REQUEST: [400, 'The administration request is invalid.'],
  IDENTITY_UNAVAILABLE: [503, 'Identity verification is unavailable.'],
} as const

type AdminError = keyof typeof adminErrors

function errorResponse(code: AdminError) {
  const [, message] = adminErrors[code]
  return { code, message }
}

function adminError(code: AdminError) {
  return new HttpException(errorResponse(code), adminErrors[code][0])
}

function documentError(code: AdminError) {
  return {
    description: adminErrors[code][1],
    content: { 'application/json': {
      schema: { type: 'object', required: ['code', 'message'], properties: {
        code: { type: 'string', enum: [code] }, message: { type: 'string' },
      } },
      example: errorResponse(code),
    } },
  }
}

@Injectable()
export class AdministratorGuard implements CanActivate {
  constructor(private readonly access: SessionAccess, @Inject(AUTH_CONFIG) private readonly config: AuthConfig) {}

  async canActivate(context: ExecutionContext) {
    const http = context.switchToHttp()
    const req = http.getRequest<Request>()
    const res = http.getResponse<Response>()
    res.setHeader('Cache-Control', 'no-store')
    const result = await this.access.verify(req, res, context.getClass() === AdminController)
    if (result === 'invalid') throw adminError('AUTHENTICATION_REQUIRED')
    if (result === 'unavailable') throw adminError('IDENTITY_UNAVAILABLE')
    const read = req.method === 'GET' || req.method === 'HEAD'
    if (!req.roomBookingProfile?.permissions.includes(read ? 'users:read' : 'users:manage')) {
      throw adminError('ADMIN_REQUIRED')
    }
    if (!read && req.get('Origin') !== this.config.origin) throw adminError('INVALID_ORIGIN')
    return true
  }
}

@ApiTags('Administration')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@UseGuards(AdministratorGuard)
@Controller('admin')
export class AdminController {
  @Get('access')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Verify administrator access',
    description: "Check the signed-in administrator before opening user management.\n\n\x60\x60\x60js\nconst response = await fetch('/api/admin/access')\nconsole.log(response.status, await response.json())\n\x60\x60\x60",
  })
  @ApiOkResponse(sessionProfileResponse)
  @ApiBadRequestResponse(documentError('INVALID_REQUEST'))
  @ApiUnauthorizedResponse(documentError('AUTHENTICATION_REQUIRED'))
  @ApiForbiddenResponse(documentError('ADMIN_REQUIRED'))
  @ApiServiceUnavailableResponse(documentError('IDENTITY_UNAVAILABLE'))
  access(@Req() req: Request) {
    if (Object.keys(req.query).length || Number(req.get('Content-Length') ?? 0) > 0 || req.get('Transfer-Encoding')) {
      throw adminError('INVALID_REQUEST')
    }
    return req.roomBookingProfile
  }
}
