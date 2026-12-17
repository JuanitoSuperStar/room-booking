import {
  BadGatewayException, BadRequestException, Controller, ForbiddenException, Get, Header,
  Inject, Injectable, Post, Req, Res, UnauthorizedException, UseGuards,
  type CanActivate, type ExecutionContext,
} from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import type { Request, Response } from 'express'
import { AUTH_CONFIG, LOGIN_LIFETIME_MS, ROLE_CLAIM, SESSION_COOKIE, SESSION_LIFETIME_MS, type AuthConfig } from './auth-config'
import { AuthStore } from './auth-store'
import { OidcClient } from './oidc-client'

function activeSession(req: Request) {
  return !!req.session.employeeId && !!req.session.idToken && (req.session.expiresAt ?? 0) > Date.now()
}

@Injectable()
export class SessionGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    if (!activeSession(context.switchToHttp().getRequest<Request>())) throw new UnauthorizedException()
    return true
  }
}

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    private readonly store: AuthStore,
    private readonly keycloak: OidcClient,
  ) {}

  private callbackUrl() {
    return new URL('/api/auth/callback', this.config.origin)
  }

  private saveSession(req: Request) {
    return new Promise<void>((resolve, reject) => {
      req.session.save((error) => error ? reject(error) : resolve())
    })
  }

  @Get('login')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Redirect to Keycloak sign-in' })
  async login(@Req() req: Request, @Res() res: Response) {
    if (activeSession(req)) return res.redirect('/')
    const { oidc, client } = await this.keycloak.connect().catch(() => {
      throw new BadGatewayException('Keycloak is unavailable.')
    })
    const state = oidc.randomState()
    const nonce = oidc.randomNonce()
    const verifier = oidc.randomPKCECodeVerifier()
    req.session.loginStarted = true
    req.session.cookie.maxAge = LOGIN_LIFETIME_MS
    await this.store.saveAttempt(req.sessionID, state, { nonce, verifier })
    const url = oidc.buildAuthorizationUrl(client, {
      scope: 'openid',
      redirect_uri: this.callbackUrl().href,
      state,
      nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
    })
    await this.saveSession(req)
    return res.redirect(url.href)
  }

  @Get('callback')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({ summary: 'Complete Keycloak sign-in' })
  async callback(@Req() req: Request, @Res() res: Response) {
    const { state } = req.query
    if (!req.session.loginStarted || typeof state !== 'string' || !/^[\w-]{43}$/.test(state)) {
      throw new BadRequestException('Invalid or expired sign-in attempt.')
    }
    const attempt = await this.store.consumeAttempt(req.sessionID, state)
    if (!attempt) throw new BadRequestException('Invalid or expired sign-in attempt.')

    const url = this.callbackUrl()
    url.search = new URL(req.originalUrl, this.config.origin).search
    const { oidc, client } = await this.keycloak.connect()
    const tokens = await oidc.authorizationCodeGrant(client, url, {
      expectedState: state,
      expectedNonce: attempt.nonce,
      pkceCodeVerifier: attempt.verifier,
      idTokenExpected: true,
    }).catch(() => {
      throw new UnauthorizedException('Keycloak sign-in could not be verified.')
    })
    const claims = tokens.claims()
    if (!claims || !tokens.id_token) throw new UnauthorizedException()
    const roles = claims[ROLE_CLAIM]
    if (!Array.isArray(roles) || !roles.includes('employee')) {
      throw new ForbiddenException('This account does not have Room Booking access.')
    }
    const employeeId = await this.store.resolveEmployee(claims.iss, claims.sub)

    await new Promise<void>((resolve, reject) => {
      req.session.regenerate((error) => error ? reject(error) : resolve())
    })
    req.session.employeeId = employeeId
    req.session.idToken = tokens.id_token
    req.session.expiresAt = Date.now() + SESSION_LIFETIME_MS
    await this.saveSession(req)
    return res.redirect('/')
  }

  @Get('me')
  @UseGuards(SessionGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Get the signed-in employee' })
  me(@Req() req: Request) {
    return { employeeId: req.session.employeeId }
  }

  @Post('logout')
  @UseGuards(SessionGuard)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({ summary: 'Delete the application session and redirect to Keycloak sign-out' })
  async logout(@Req() req: Request, @Res() res: Response) {
    if (req.get('Origin') !== this.config.origin) throw new ForbiddenException('Invalid request origin.')
    const idToken = req.session.idToken
    await new Promise<void>((resolve, reject) => {
      req.session.destroy((error) => error ? reject(error) : resolve())
    })
    res.clearCookie(SESSION_COOKIE, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: new URL(this.config.origin).protocol === 'https:',
    })
    const { oidc, client } = await this.keycloak.connect()
    const url = oidc.buildEndSessionUrl(client, {
      id_token_hint: idToken!,
      post_logout_redirect_uri: new URL('/', this.config.origin).href,
    })
    return res.redirect(303, url.href)
  }
}
