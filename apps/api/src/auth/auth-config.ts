export const SESSION_COOKIE = 'room_booking.sid'
export const SESSION_LIFETIME_MS = 8 * 60 * 60 * 1000
export const LOGIN_LIFETIME_MS = 10 * 60 * 1000
export const CLIENT_ID = 'room-booking-app'
export const DIRECTORY_WRITER_CLIENT_ID = 'room-booking-directory-writer'
export const SESSION_READER_CLIENT_ID = 'room-booking-session-reader'
export const ROLE_CLAIM = 'room_booking_roles'

export interface AuthConfig {
  origin: string
  issuer: URL
  backchannel?: URL
  clientSecret: string
  sessionReaderSecret: string
  directoryEnabled?: boolean
  directoryWriterSecret: string
  operationKey: string
  sessionSecret: string
}

export const AUTH_CONFIG = Symbol('AUTH_CONFIG')

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required to start the API.`)
  return value
}

function httpUrl(value: string) {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Authentication URLs must use HTTP(S), without credentials, query or fragment.')
  }
  return url
}

export function readIdentityConfig() {
  const app = httpUrl(process.env.APP_ORIGIN ?? 'http://localhost:5173')
  const issuer = httpUrl(process.env.KEYCLOAK_ISSUER ?? 'http://localhost:8080/realms/room-booking')
  const backchannel = process.env.KEYCLOAK_BACKCHANNEL_ORIGIN
    ? httpUrl(process.env.KEYCLOAK_BACKCHANNEL_ORIGIN)
    : undefined
  const sessionSecret = required('SESSION_SECRET')

  if (app.pathname !== '/' || (backchannel && backchannel.pathname !== '/')) {
    throw new Error('APP_ORIGIN and KEYCLOAK_BACKCHANNEL_ORIGIN must be origins.')
  }
  if (issuer.pathname.startsWith('//') || !issuer.pathname.endsWith('/realms/room-booking')) {
    throw new Error('KEYCLOAK_ISSUER must identify the room-booking realm.')
  }
  for (const url of [app, issuer]) {
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new Error('Public authentication URLs require HTTPS outside loopback development.')
    }
  }
  if (sessionSecret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters.')
  return { origin: app.origin, issuer, backchannel, sessionSecret, sessionReaderSecret: required('KEYCLOAK_SESSION_READER_SECRET') }
}

export function readAuthConfig(): AuthConfig {
  const identity = readIdentityConfig()
  const directoryEnabled = (process.env.KEYCLOAK_DIRECTORY_ENABLED ?? 'true') === 'true'
  const operationKey = directoryEnabled ? required('KEYCLOAK_OPERATION_KEY') : process.env.KEYCLOAK_OPERATION_KEY ?? ''
  if (operationKey && (Buffer.from(operationKey, 'base64').length !== 32 || Buffer.from(operationKey, 'base64').toString('base64') !== operationKey)) {
    throw new Error('KEYCLOAK_OPERATION_KEY must be a base64-encoded 32-byte key.')
  }
  const clientSecret = required('KEYCLOAK_CLIENT_SECRET')
  const directoryWriterSecret = directoryEnabled ? required('KEYCLOAK_DIRECTORY_WRITER_SECRET') : ''
  if (directoryEnabled && [clientSecret, identity.sessionReaderSecret].includes(directoryWriterSecret)) {
    throw new Error('The directory writer requires a separate client secret.')
  }
  return { ...identity, clientSecret, directoryEnabled, directoryWriterSecret, operationKey }
}
