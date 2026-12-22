import { Inject, Injectable } from '@nestjs/common'
import { AUTH_CONFIG, CLIENT_ID, DIRECTORY_WRITER_CLIENT_ID, type AuthConfig } from '../auth/auth-config'
import { accessRole, applicationRoles, type AppRole } from '../auth/roles'

export interface DirectoryUser {
  subject: string
  username: string
  firstName: string | null
  lastName: string | null
  email: string | null
  emailVerified: boolean
  enabled: boolean
  role: AppRole | null
  directRoles: string[]
  effectiveRoles: string[]
  requiredActions: string[]
  marker: string | null
  protected: boolean
}

export interface DirectoryCreation {
  username: string
  firstName: string
  lastName: string
  email: string
  marker: string
}

export interface DirectoryPatch {
  firstName?: string
  lastName?: string
  email?: string
  emailVerified?: false
  requiredActions?: string[]
  enabled?: boolean
}

export class DirectoryProviderError extends Error {
  constructor(readonly kind: 'conflict' | 'rejected' | 'unavailable' | 'ambiguous', readonly status?: number) {
    super('Keycloak directory request ' + kind + '.')
  }
}
type ProviderRecord = Record<string, unknown>
type Mapping = { id: string; name: string; composite: boolean; clientRole: boolean; containerId: string }
const markerAttribute = 'roomBookingOperation'

function object(value: unknown): ProviderRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new DirectoryProviderError('unavailable')
  return value as ProviderRecord
}
function records(value: unknown) {
  if (!Array.isArray(value)) throw new DirectoryProviderError('unavailable')
  return value.map(object)
}
function text(value: unknown) {
  if (typeof value !== 'string' || !value) throw new DirectoryProviderError('unavailable')
  return value
}
function nullableText(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  return text(value)
}
function strings(value: unknown): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new DirectoryProviderError('unavailable')
  return value as string[]
}
function flag(value: unknown) {
  if (typeof value !== 'boolean') throw new DirectoryProviderError('unavailable')
  return value
}
function pathId(value: string) {
  if (!value || value === '.' || value === '..') throw new DirectoryProviderError('rejected')
  return encodeURIComponent(value)
}

@Injectable()
export class KeycloakDirectory {
  private token?: { value: string; expiresAt: number }
  private tokenRequest?: Promise<string>
  private clientUuid?: Promise<string>
  private readonly realm: string

  constructor(@Inject(AUTH_CONFIG) private readonly config: AuthConfig) {
    this.realm = config.issuer.pathname.replace(/\/realms\/room-booking$/, '/admin/realms/room-booking')
  }

  private async fetch(path: string, options: RequestInit) {
    const url = new URL(path, this.config.backchannel ?? this.config.issuer.origin)
    return fetch(url, {
      ...options, headers: { Host: this.config.issuer.host, ...options.headers },
      redirect: 'error', signal: AbortSignal.timeout(5000),
    })
  }

  private accessToken() {
    if (!this.config.directoryEnabled) return Promise.reject(new DirectoryProviderError('unavailable'))
    if (this.token && this.token.expiresAt > Date.now()) return Promise.resolve(this.token.value)
    this.tokenRequest ??= this.requestToken().finally(() => { this.tokenRequest = undefined })
    return this.tokenRequest
  }

  private async requestToken() {
    try {
      const response = await this.fetch(this.config.issuer.pathname + '/protocol/openid-connect/token', {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'client_credentials', client_id: DIRECTORY_WRITER_CLIENT_ID,
          client_secret: this.config.directoryWriterSecret,
        }),
      })
      if (!response.ok) throw new DirectoryProviderError('unavailable', response.status)
      const body = object(await response.json())
      const value = text(body.access_token)
      if (typeof body.expires_in !== 'number' || !Number.isFinite(body.expires_in) || body.expires_in <= 0) {
        throw new DirectoryProviderError('unavailable')
      }
      this.token = { value, expiresAt: Date.now() + Math.max(0, body.expires_in - 10) * 1000 }
      return value
    } catch (error) {
      if (error instanceof DirectoryProviderError) throw error
      throw new DirectoryProviderError('unavailable')
    }
  }

  // Retry only safe reads, apart from one explicit 401 token-refresh response.
  private async request(path: string, method = 'GET', body?: unknown, allowMissing = false): Promise<Response | null> {
    const read = method === 'GET'
    let refreshed = false
    for (let attempt = 0; ; attempt++) {
      const token = await this.accessToken()
      let response: Response
      try {
        response = await this.fetch(this.realm + path, {
          method,
          headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
      } catch {
        if (read && attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 60 * 2 ** attempt + Math.random() * 30))
          continue
        }
        throw new DirectoryProviderError(read ? 'unavailable' : 'ambiguous')
      }
      if (response.status === 401 && !refreshed) {
        if (this.token?.value === token) this.token = undefined
        refreshed = true
        continue
      }
      if (allowMissing && response.status === 404) return null
      if (response.ok) return response
      if (read) {
        if (attempt < 2 && (response.status >= 500 || response.status === 429)) {
          const header = response.headers.get('Retry-After')
          const retryAfter = header === null ? 0 : Number(header) * 1000
          // Respect Retry-After without extending a single operation indefinitely.
          if (Number.isFinite(retryAfter) && retryAfter <= 5000) {
            await new Promise(resolve => setTimeout(resolve, Math.max(retryAfter, 60 * 2 ** attempt + Math.random() * 30)))
            continue
          }
        }
        throw new DirectoryProviderError('unavailable', response.status)
      }
      if (response.status === 409) throw new DirectoryProviderError('conflict', response.status)
      if (response.status >= 500 || response.status === 408) throw new DirectoryProviderError('ambiguous', response.status)
      throw new DirectoryProviderError('rejected', response.status)
    }
  }

  private async json(path: string, allowMissing = false) {
    const response = await this.request(path, 'GET', undefined, allowMissing)
    if (!response) return null
    try {
      const body: unknown = await response.json()
      if (body === null) throw new DirectoryProviderError('unavailable')
      return body
    } catch {
      throw new DirectoryProviderError('unavailable')
    }
  }

  private applicationClient() {
    this.clientUuid ??= (async () => {
      const clients = records(await this.json('/clients?' + new URLSearchParams({ clientId: CLIENT_ID })))
      const matching = clients.filter(client => client.clientId === CLIENT_ID)
      if (matching.length !== 1) throw new DirectoryProviderError('unavailable')
      return text(matching[0].id)
    })().catch(error => { this.clientUuid = undefined; throw error })
    return this.clientUuid
  }

  private usersPath(subject: string) { return '/users/' + pathId(subject) }

  private async mappingPath(subject: string) {
    return this.usersPath(subject) + '/role-mappings/clients/' + pathId(await this.applicationClient())
  }

  private async mappings(subject: string, effective: boolean): Promise<Mapping[]> {
    const client = await this.applicationClient()
    const path = await this.mappingPath(subject)
    return records(await this.json(path + (effective ? '/composite' : ''))).map(item => {
      const mapping = {
        id: text(item.id), name: text(item.name), composite: flag(item.composite),
        clientRole: flag(item.clientRole), containerId: text(item.containerId),
      }
      if (!mapping.clientRole || mapping.containerId !== client) throw new DirectoryProviderError('unavailable')
      return mapping
    })
  }

  private async normalize(profile: ProviderRecord): Promise<DirectoryUser> {
    const subject = text(profile.id)
    const username = text(profile.username)
    const protectedUser = typeof profile.serviceAccountClientId === 'string' || username.startsWith('service-account-') ||
      (profile.access !== undefined && object(profile.access).manage === false)
    const markerValues = profile.attributes === undefined ? undefined : object(profile.attributes)[markerAttribute]
    const marker = markerValues === undefined ? null : strings(markerValues)[0] ?? null
    const direct = protectedUser ? [] : await this.mappings(subject, false)
    const effective = protectedUser ? [] : await this.mappings(subject, true)
    const directRoles = direct.map(role => role.name).sort()
    const effectiveRoles = effective.map(role => role.name).sort()
    const allowed = applicationRoles(directRoles)
    const role = !protectedUser && allowed && ![...direct, ...effective].some(mapping => mapping.composite) &&
      JSON.stringify(directRoles) === JSON.stringify(effectiveRoles)
      ? accessRole(allowed) : null
    return {
      subject, username, firstName: nullableText(profile.firstName), lastName: nullableText(profile.lastName),
      email: nullableText(profile.email), emailVerified: flag(profile.emailVerified), enabled: flag(profile.enabled),
      role, directRoles, effectiveRoles, requiredActions: strings(profile.requiredActions ?? []),
      marker, protected: protectedUser,
    }
  }

  async get(subject: string): Promise<DirectoryUser | null> {
    const profile = await this.json(this.usersPath(subject), true)
    if (profile === null) return null
    const result = object(profile)
    if (result.id !== subject) throw new DirectoryProviderError('unavailable')
    return this.normalize(result)
  }

  private async search(filters: Record<string, string>, accept: (profile: ProviderRecord) => boolean) {
    const all: DirectoryUser[] = []
    const seen = new Set<string>()
    for (let first = 0; ; first += 100) {
      const page = records(await this.json('/users?' + new URLSearchParams({
        first: String(first), max: '100', briefRepresentation: 'false', ...filters,
      })))
      for (const profile of page) {
        const subject = text(profile.id)
        if (seen.has(subject)) throw new DirectoryProviderError('unavailable')
        seen.add(subject)
        if (accept(profile)) {
          const current = await this.get(subject)
          if (!current) throw new DirectoryProviderError('unavailable')
          all.push(current)
        }
      }
      if (page.length < 100) return all
    }
  }

  async list(): Promise<DirectoryUser[]> {
    const users = await this.search({}, profile => typeof profile.serviceAccountClientId !== 'string')
    return users.filter(user => user.role !== null && !user.protected)
  }

  findByUsername(username: string) {
    return this.search({ username, exact: 'true' },
      profile => typeof profile.username === 'string' && profile.username.toLowerCase() === username.toLowerCase())
  }

  findByEmail(email: string) {
    return this.search({ email, exact: 'true' },
      profile => typeof profile.email === 'string' && profile.email.toLowerCase() === email.toLowerCase())
  }

  async createDisabled(input: DirectoryCreation) {
    const response = await this.request('/users', 'POST', {
      username: input.username, firstName: input.firstName, lastName: input.lastName, email: input.email,
      enabled: false, emailVerified: false, requiredActions: ['VERIFY_EMAIL', 'UPDATE_PASSWORD'],
      attributes: { [markerAttribute]: [input.marker] },
    })
    const location = response?.headers.get('Location')
    if (!location) throw new DirectoryProviderError('ambiguous')
    const path = new URL(location, this.config.issuer.origin).pathname
    if (!path.startsWith(this.realm + '/users/')) throw new DirectoryProviderError('ambiguous')
    const id = path.slice((this.realm + '/users/').length)
    if (!id || id.includes('/')) throw new DirectoryProviderError('ambiguous')
    return id
  }

  private async managed(subject: string, allowIncomplete = false) {
    const user = await this.get(subject)
    if (!user || user.protected ||
        (!user.role && !(allowIncomplete && user.marker && !user.enabled && !user.directRoles.length && !user.effectiveRoles.length))) {
      throw new DirectoryProviderError('rejected')
    }
    return user
  }

  async assignRole(subject: string, role: AppRole, assigned: boolean) {
    if (role !== 'employee' && role !== 'administrator') throw new DirectoryProviderError('rejected')
    // The sole roleless write is assigning employee to a disabled provisioning identity.
    await this.managed(subject, role === 'employee' && assigned)
    if (role === 'employee' && !assigned) throw new DirectoryProviderError('rejected')
    const rolePath = '/clients/' + pathId(await this.applicationClient()) + '/roles/' + role
    const representation = object(await this.json(rolePath))
    if (representation.name !== role || representation.composite !== false ||
      representation.clientRole !== true || representation.containerId !== await this.applicationClient()) {
      throw new DirectoryProviderError('unavailable')
    }
    await this.request(await this.mappingPath(subject), assigned ? 'POST' : 'DELETE', [{
      id: text(representation.id), name: role, composite: false, clientRole: true, containerId: representation.containerId,
    }])
  }

  async update(subject: string, patch: DirectoryPatch) {
    await this.managed(subject)
    // Explicitly select fields to prevent the management adapter from becoming a proxy.
    const allowed: DirectoryPatch = {}
    if (patch.firstName !== undefined) allowed.firstName = patch.firstName
    if (patch.lastName !== undefined) allowed.lastName = patch.lastName
    if (patch.email !== undefined) allowed.email = patch.email
    if (patch.emailVerified === false) allowed.emailVerified = false
    if (patch.requiredActions !== undefined) allowed.requiredActions = patch.requiredActions
    if (patch.enabled !== undefined) allowed.enabled = patch.enabled
    if (!Object.keys(allowed).length) throw new DirectoryProviderError('rejected')
    await this.request(this.usersPath(subject), 'PUT', allowed)
  }

  async logout(subject: string) {
    await this.managed(subject)
    await this.request(this.usersPath(subject) + '/logout', 'POST')
  }

  async sessions(subject: string): Promise<string[]> {
    await this.managed(subject)
    return records(await this.json(this.usersPath(subject) + '/sessions')).map(entry => {
      if (entry.userId !== subject) throw new DirectoryProviderError('unavailable')
      return text(entry.id)
    })
  }

  async credentialEmail(subject: string, purpose: 'setup' | 'reset') {
    const user = await this.managed(subject)
    if (user.role !== 'employee' || !user.enabled || !user.email ||
        (purpose === 'reset' && !user.emailVerified) ||
        (purpose !== 'setup' && purpose !== 'reset')) throw new DirectoryProviderError('rejected')
    await this.request(this.usersPath(subject) + '/execute-actions-email?lifespan=900', 'PUT',
      purpose === 'setup' ? ['VERIFY_EMAIL', 'UPDATE_PASSWORD'] : ['UPDATE_PASSWORD'])
  }
}
