import {
  BadGatewayException, BadRequestException, Controller, ForbiddenException, Get, Header,
  Inject, Post, Req, Res, UnauthorizedException, UseGuards,
} from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import type { Request, Response } from 'express'
import { AUTH_CONFIG, LOGIN_LIFETIME_MS, ROLE_CLAIM, SESSION_LIFETIME_MS, type AuthConfig } from './auth-config'
import { ApiAuthCallback, ApiAuthLogin, ApiAuthLogout, ApiAuthMe } from './auth-openapi'
import { AuthStore, freshAfterTransition, type LoginAttempt } from './auth-store'
import { KeycloakReader } from './keycloak-reader'
import { OidcClient } from './oidc-client'
import { accessRole, applicationRoles } from './roles'
import { SessionAccess } from './session-access'
import { identityUnavailable, SessionGuard } from './session.guard'
import { sessionActor } from './session-state'

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    private readonly store: AuthStore,
    private readonly keycloak: OidcClient,
    private readonly reader: KeycloakReader,
    private readonly access: SessionAccess,
  ) {}

  private callbackUrl() {
    return new URL('/api/auth/callback', this.config.origin)
  }

  private requireAppOrigin(req: Request) {
    if (req.get('Origin') !== this.config.origin) throw new ForbiddenException('Invalid request origin.')
  }

  private saveSession(req: Request) {
    return new Promise<void>((resolve, reject) => {
      req.session.save(error => error ? reject(error) : resolve())
    })
  }

  private async beginLogin(req: Request, res: Response, prior?: LoginAttempt, subject?: string) {
    const { oidc, client } = await this.keycloak.connect().catch(() => {
      throw new BadGatewayException('Keycloak is unavailable.')
    })
    const state = oidc.randomState()
    const nonce = oidc.randomNonce()
    const verifier = oidc.randomPKCECodeVerifier()
    req.session.loginStarted = true
    req.session.cookie.maxAge = LOGIN_LIFETIME_MS
    await this.store.saveAttempt(req.sessionID, state, nonce, verifier, prior, subject)
    const url = oidc.buildAuthorizationUrl(client, {
      scope: 'openid',
      redirect_uri: this.callbackUrl().href,
      state, nonce, max_age: '0',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      ...(subject ? { claims: JSON.stringify({ id_token: { acr: { essential: true, values: ['2'] } } }) } : {}),
    })
    await this.saveSession(req)
    return res.redirect(303, url.href)
  }

  @Post('login')
  @Header('Cache-Control', 'no-store')
  @ApiAuthLogin()
  async login(@Req() req: Request, @Res() res: Response) {
    this.requireAppOrigin(req)
    if (req.session.employeeId || req.session.idToken) {
      const result = await this.access.verify(req, res)
      if (result === 'unavailable') throw identityUnavailable()
      // A revoked cookie has been cleared. Home offers a fresh sign-in.
      return res.redirect(303, '/')
    }
    return this.beginLogin(req, res)
  }

  @Get('callback')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiAuthCallback()
  async callback(@Req() req: Request, @Res() res: Response) {
    const { state } = req.query
    if (!req.session.loginStarted || typeof state !== 'string' || !/^[\w-]{43}$/.test(state)) {
      throw new BadRequestException('Invalid or expired sign-in attempt.')
    }
    const attempt = await this.store.consumeAttempt(req.sessionID, state)
    if (!attempt) throw new BadRequestException('Invalid or expired sign-in attempt.')

    const url = this.callbackUrl()
    url.search = new URL(req.originalUrl, this.config.origin).search
    const { oidc, client } = await this.keycloak.connect().catch(() => { throw identityUnavailable() })
    const tokens = await oidc.authorizationCodeGrant(client, url, {
      expectedState: state, expectedNonce: attempt.nonce, pkceCodeVerifier: attempt.verifier,
      idTokenExpected: true, maxAge: 0,
    }).catch(() => { throw new UnauthorizedException('Keycloak sign-in could not be verified.') })
    const claims = tokens.claims()
    if (!claims || !tokens.id_token || claims.iss !== this.config.issuer.href ||
        typeof claims.sid !== 'string' || !claims.sid || typeof claims.sub !== 'string' || !claims.sub ||
        typeof claims.auth_time !== 'number' || !Number.isInteger(claims.auth_time) ||
        claims.auth_time < Math.floor(attempt.startedAt.getTime() / 1000) ||
        (attempt.stepUpSubject && attempt.stepUpSubject !== claims.sub)) {
      throw new UnauthorizedException('Keycloak sign-in could not be verified.')
    }
    const roles = applicationRoles(claims[ROLE_CLAIM])
    if (!roles) throw new ForbiddenException('This account does not have Room Booking access.')
    const role = accessRole(roles)
    const existing = await this.store.accessForIdentity(claims.iss, claims.sub).catch(() => { throw identityUnavailable() })
    if (existing?.blocked) throw new UnauthorizedException('Keycloak sign-in could not be verified.')

    const live = await this.reader.read(claims.sub, claims.sid).catch(() => { throw identityUnavailable() })
    if (live.status !== 'valid' || accessRole(live.roles) !== role) {
      if (existing && live.status !== 'session-missing') {
        await this.store.reconcileRole(existing, live.status === 'valid' ? accessRole(live.roles) : null)
      }
      throw new UnauthorizedException('Keycloak sign-in could not be verified.')
    }
    if (existing?.role && existing.role !== role) {
      await this.store.reconcileRole(existing, role)
      throw new UnauthorizedException('Keycloak sign-in could not be verified.')
    }
    if (existing && !freshAfterTransition(existing, attempt, claims.auth_time)) {
      throw new UnauthorizedException('Keycloak sign-in could not be verified.')
    }
    if (role === 'administrator' && claims.acr !== '2') {
      if (attempt.stepUpSubject) throw new ForbiddenException('Administrator sign-in requires multi-factor authentication.')
      return this.beginLogin(req, res, attempt, claims.sub)
    }

    const employee = existing ?? await this.store.resolveEmployee(claims.iss, claims.sub)
    if (employee.blocked || (!existing && employee.generation !== 0) ||
        (employee.role && employee.role !== role)) throw new UnauthorizedException('Keycloak sign-in could not be verified.')

    await new Promise<void>((resolve, reject) => {
      req.session.regenerate(error => error ? reject(error) : resolve())
    })
    req.session.employeeId = employee.id
    req.session.subject = claims.sub
    req.session.issuer = claims.iss
    req.session.verified = false
    req.session.providerSid = claims.sid
    req.session.idToken = tokens.id_token
    req.session.generation = employee.generation
    req.session.roles = roles
    req.session.assurance = typeof claims.acr === 'string' ? claims.acr : undefined
    req.session.expiresAt = Date.now() + SESSION_LIFETIME_MS
    let completed: boolean
    try {
      await this.saveSession(req)
      const actor = sessionActor(req, true)
      completed = !!actor && await this.store.completeLogin(actor, attempt, claims.auth_time,
        live.emailVerified && live.requiredActions.length === 0, live.email, live.clientId)
    } catch {
      await this.access.destroy(req, res).catch(() => {})
      throw identityUnavailable()
    }
    if (!completed) {
      await this.access.destroy(req, res).catch(() => {})
      throw new UnauthorizedException('Keycloak sign-in could not be verified.')
    }
    req.session.verified = true
    return res.redirect('/')
  }

  @Get('me')
  @UseGuards(SessionGuard)
  @Header('Cache-Control', 'no-store')
  @ApiAuthMe()
  me(@Req() req: Request) {
    return req.roomBookingProfile
  }

  @Post('logout')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiAuthLogout()
  async logout(@Req() req: Request, @Res() res: Response) {
    if (!req.session.employeeId || !req.session.idToken) throw new UnauthorizedException()
    this.requireAppOrigin(req)
    const idToken = req.session.idToken
    await this.access.destroy(req, res)
    // Local sign-out is complete even if the identity provider cannot be contacted.
    const connection = await this.keycloak.connect().catch(() => undefined)
    if (!connection) return res.redirect(303, '/')
    const url = connection.oidc.buildEndSessionUrl(connection.client, {
      id_token_hint: idToken,
      post_logout_redirect_uri: new URL('/', this.config.origin).href,
    })
    return res.redirect(303, url.href)
  }
}
