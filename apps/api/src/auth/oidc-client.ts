import { Inject, Injectable } from '@nestjs/common'
import { AUTH_CONFIG, CLIENT_ID, type AuthConfig } from './auth-config'

async function discover(config: AuthConfig) {
  const oidc = await import('openid-client')
  const client = await oidc.discovery(config.issuer, CLIENT_ID, config.clientSecret, undefined, {
    timeout: 10,
    execute: config.issuer.protocol === 'http:' ? [oidc.allowInsecureRequests] : [],
    async [oidc.customFetch](url, options) {
      const target = new URL(url)
      if (target.origin !== config.issuer.origin || !target.pathname.startsWith(config.issuer.pathname + '/')) {
        throw new Error('Unexpected Keycloak backchannel URL.')
      }
      const destination = config.backchannel ? new URL(target.pathname + target.search, config.backchannel) : target
      const body = options.body instanceof Uint8Array ? Uint8Array.from(options.body) : options.body
      return fetch(destination, { ...options, body, redirect: 'error' })
    },
  })
  oidc.enableNonRepudiationChecks(client)
  return { oidc, client }
}

@Injectable()
export class OidcClient {
  private connection?: ReturnType<typeof discover>

  constructor(@Inject(AUTH_CONFIG) private readonly config: AuthConfig) {}

  connect() {
    this.connection ??= discover(this.config).catch((error: unknown) => {
      this.connection = undefined
      throw error
    })
    return this.connection
  }
}
