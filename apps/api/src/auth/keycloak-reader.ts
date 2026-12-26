import { Inject, Injectable } from '@nestjs/common'
import { AUTH_CONFIG, CLIENT_ID, SESSION_READER_CLIENT_ID, type AuthConfig } from './auth-config'
import { applicationRoles, accessRole, type AppRole } from './roles'

export type IdentityResult =
  | { status: 'valid'; clientId: string; roles: AppRole[]; displayName: string; email?: string; emailVerified?: boolean; requiredActions: string[] }
  | { status: 'denied' | 'session-missing' }

type RecordValue = Record<string, unknown>

function object(value: unknown): RecordValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Unexpected identity provider response.')
  }
  return value as RecordValue
}

function records(value: unknown): RecordValue[] {
  if (!Array.isArray(value)) throw new Error('Unexpected identity provider response.')
  return value.map(object)
}

function pathId(value: string) {
  if (!value || value === '.' || value === '..') throw new Error('Invalid identity provider identifier.')
  return encodeURIComponent(value)
}

function roleNames(value: unknown) {
  const items = records(value)
  if (items.some(item => typeof item.name !== 'string' || typeof item.composite !== 'boolean')) {
    throw new Error('Unexpected application role response.')
  }
  if (items.some(item => item.composite)) return
  return applicationRoles(items.map(item => item.name))
}

export class ReaderPermissionError extends Error {}

@Injectable()
export class KeycloakReader {
  private token?: { value: string; expiresAt: number }
  private tokenRequest?: Promise<string>

  constructor(@Inject(AUTH_CONFIG) private readonly config: Pick<AuthConfig, 'issuer' | 'backchannel' | 'sessionReaderSecret'>) {}

  private url(path: string) {
    return new URL(path, this.config.backchannel ?? this.config.issuer.origin)
  }

  private async fetch(path: string, options: RequestInit) {
    return fetch(this.url(path), {
      ...options,
      headers: { Host: this.config.issuer.host, ...options.headers },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
  }

  private accessToken() {
    if (this.token && this.token.expiresAt > Date.now()) return Promise.resolve(this.token.value)
    this.tokenRequest ??= this.requestToken().finally(() => { this.tokenRequest = undefined })
    return this.tokenRequest
  }

  private async requestToken() {
    const response = await this.fetch(this.config.issuer.pathname + '/protocol/openid-connect/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: SESSION_READER_CLIENT_ID,
        client_secret: this.config.sessionReaderSecret,
      }),
    })
    if (!response.ok) throw new Error('Identity provider declined the session reader.')
    const body = object(await response.json())
    if (typeof body.access_token !== 'string' || !body.access_token ||
        typeof body.expires_in !== 'number' || !Number.isFinite(body.expires_in) || body.expires_in <= 0) {
      throw new Error('Unexpected identity provider token response.')
    }
    this.token = { value: body.access_token, expiresAt: Date.now() + Math.max(0, body.expires_in - 10) * 1000 }
    return body.access_token
  }

  private async get(path: string, allowMissing = false) {
    const token = await this.accessToken()
    let response = await this.fetch(path, { headers: { Authorization: `Bearer ${token}` } })
    if (response.status === 401) {
      if (this.token?.value === token) this.token = undefined
      const refreshed = await this.accessToken()
      response = await this.fetch(path, { headers: { Authorization: `Bearer ${refreshed}` } })
    }
    if (allowMissing && response.status === 404) return null
    if (response.status === 403) throw new ReaderPermissionError()
    if (!response.ok) throw new Error('Identity provider directory lookup failed.')
    const body: unknown = await response.json()
    if (body === null) throw new Error('Unexpected identity provider response.')
    return body
  }

  async read(subject: string, sid: string): Promise<IdentityResult> {
    return this.readIdentity(subject, sid)
  }

  async readRecipient(subject: string, clientId: string) {
    return this.readIdentity(subject, undefined, clientId)
  }

  private async readIdentity(subject: string, sid?: string, clientId?: string): Promise<IdentityResult> {
    const realm = this.config.issuer.pathname.replace(/\/realms\/room-booking$/, '/admin/realms/room-booking')
    const path = `${realm}/users/${pathId(subject)}`
    const result = await this.get(path, true)
    if (result === null) return { status: 'denied' }
    const profile = object(result)
    if (profile.id !== subject || typeof profile.enabled !== 'boolean') {
      throw new Error('Unexpected identity provider user response.')
    }
    if (!profile.enabled) return { status: 'denied' }

    if (sid !== undefined) {
      const sessions = await this.get(path + '/sessions', true)
      if (sessions === null) return { status: 'denied' }
      const online = records(sessions)
      for (const entry of online) {
        if (typeof entry.id !== 'string' || !entry.id || entry.userId !== subject ||
            Object.values(object(entry.clients)).some(value => typeof value !== 'string')) {
          throw new Error('Unexpected identity provider session response.')
        }
      }
      const current = online.find(entry => entry.id === sid)
      if (!current) return { status: 'session-missing' }
      const clientIds = Object.entries(object(current.clients))
        .filter(([, name]) => name === CLIENT_ID)
        .map(([id]) => id)
      if (clientIds.length > 1) throw new Error('Unexpected identity provider session clients.')
      if (!clientIds.length) return { status: 'session-missing' }

      clientId = clientIds[0]
    } else {
      if (!clientId) throw new Error('Missing application client identifier.')
      const client = object(await this.get(`${realm}/clients/${pathId(clientId)}`))
      if (client.id !== clientId || client.clientId !== CLIENT_ID || typeof client.enabled !== 'boolean') {
        throw new Error('Unexpected application client response.')
      }
      if (!client.enabled || profile.serviceAccountClientId) return { status: 'denied' }
    }

    const mapping = path + '/role-mappings/clients/' + pathId(clientId)
    const direct = await this.get(mapping, true)
    const effective = await this.get(mapping + '/composite', true)
    if (direct === null || effective === null) {
      if (sid === undefined) throw new Error('Missing application role response.')
      return { status: 'denied' }
    }
    const directRoles = roleNames(direct)
    const effectiveRoles = roleNames(effective)
    if (!directRoles || !effectiveRoles || accessRole(directRoles) !== accessRole(effectiveRoles)) {
      return { status: 'denied' }
    }
    const names = [profile.firstName, profile.lastName].filter((value): value is string =>
      typeof value === 'string' && value.trim().length > 0).map(value => value.trim())
    const displayName = names.join(' ') || (typeof profile.username === 'string' && profile.username.trim())
    if (!displayName) throw new Error('Unexpected identity provider display name.')
    // Missing legacy profile metadata does not establish a verified mailbox or
    // prove that credential actions have completed.
    const actions = profile.requiredActions
    if (sid === undefined && (typeof profile.emailVerified !== 'boolean' || !Array.isArray(actions))) {
      throw new Error('Incomplete identity provider recipient profile.')
    }
    if (actions !== undefined && (!Array.isArray(actions) || actions.some(action => typeof action !== 'string'))) {
      throw new Error('Unexpected identity provider required actions.')
    }
    return {
      status: 'valid', clientId, roles: directRoles, displayName,
      ...(typeof profile.email === 'string' ? { email: profile.email } : {}),
      emailVerified: typeof profile.emailVerified === 'boolean' && Array.isArray(actions)
        ? profile.emailVerified
        : undefined,
      requiredActions: actions as string[] | undefined ?? [],
    }
  }
}
