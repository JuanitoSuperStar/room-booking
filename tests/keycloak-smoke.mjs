import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import pg from 'pg'

const issuer = `http://localhost:${process.env.KEYCLOAK_PORT ?? 8080}/realms/room-booking`
const callback = `http://localhost:${process.env.APP_PORT ?? 3000}/api/auth/callback`
const clientId = 'room-booking-app'
const clientSecret = process.env.KEYCLOAK_CLIENT_SECRET ?? 'room_booking_client_dev'
const employees = [
  ['employee-one', process.env.KEYCLOAK_EMPLOYEE_ONE_PASSWORD ?? 'employee_one_dev'],
  ['employee-two', process.env.KEYCLOAK_EMPLOYEE_TWO_PASSWORD ?? 'employee_two_dev'],
]

async function request(url, options = {}) {
  return fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(15_000) })
}

const discovery = await request(`${issuer}/.well-known/openid-configuration`)
assert.equal(discovery.status, 200, 'The demo realm must be discoverable')
const oidc = await discovery.json()
assert.equal(oidc.issuer, issuer)
assert.equal(oidc.authorization_endpoint, `${issuer}/protocol/openid-connect/auth`)
assert.equal(oidc.token_endpoint, `${issuer}/protocol/openid-connect/token`)
assert.equal(oidc.userinfo_endpoint, `${issuer}/protocol/openid-connect/userinfo`)

async function signIn(username, password) {
  const verifier = randomBytes(32).toString('base64url')
  const state = randomBytes(32).toString('base64url')
  const authUrl = new URL(oidc.authorization_endpoint)
  authUrl.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callback,
    response_type: 'code',
    scope: 'openid',
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  })

  const login = await request(authUrl)
  assert.equal(login.status, 200, 'Keycloak must serve the sign-in form')
  const html = await login.text()
  const form = html.match(/<form\b[^>]*\bid="kc-form-login"[^>]*>/i)?.[0]
  const action = form?.match(/\baction="([^"]+)"/i)?.[1]
  assert.ok(action, 'The sign-in form must have an action')
  const actionUrl = new URL(action.replaceAll('&amp;', '&'), issuer)
  assert.equal(actionUrl.origin, authUrl.origin, 'The form must submit to Keycloak')
  const cookie = login.headers.getSetCookie().map((value) => value.split(';', 1)[0]).join('; ')

  const signInResponse = await request(actionUrl, {
    method: 'POST',
    headers: { cookie },
    body: new URLSearchParams({ username, password }),
  })
  assert.ok([302, 303].includes(signInResponse.status), `${username} must complete sign-in`)
  const redirect = new URL(signInResponse.headers.get('location'))
  assert.equal(redirect.origin + redirect.pathname, callback)
  assert.equal(redirect.searchParams.get('state'), state)
  const code = redirect.searchParams.get('code')
  assert.ok(code, `${username} must receive an authorization code`)

  const tokenResponse = await request(oidc.token_endpoint, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: callback,
      code,
      code_verifier: verifier,
    }),
  })
  assert.equal(tokenResponse.status, 200, 'The confidential client must exchange the code')
  const { access_token: accessToken } = await tokenResponse.json()
  assert.ok(accessToken, 'Keycloak must issue an access token')
  const claims = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString())
  assert.ok(claims.resource_access?.[clientId]?.roles?.includes('employee'))

  const userInfo = await request(oidc.userinfo_endpoint, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  assert.equal(userInfo.status, 200, 'Keycloak must accept the access token')
  const profile = await userInfo.json()
  assert.equal(profile.preferred_username, username)
  assert.ok(profile.sub, 'The account must have an OIDC subject')
  return profile.sub
}

const subjects = await Promise.all(employees.map(([username, password]) => signIn(username, password)))
assert.equal(new Set(subjects).size, employees.length)

const database = new pg.Client({
  host: '127.0.0.1',
  port: Number(process.env.POSTGRES_PORT ?? 5432),
  database: 'keycloak',
  user: 'keycloak',
  password: process.env.KEYCLOAK_DB_PASSWORD ?? 'keycloak_db_dev',
  connectionTimeoutMillis: 5_000,
})
await database.connect()
try {
  const { rows } = await database.query(
    `SELECT current_database() AS database,
            has_database_privilege(current_user, 'room_booking', 'CONNECT') AS can_connect_to_app_db,
            EXISTS (
              SELECT FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user
            ) AS owns_tables`,
  )
  assert.deepEqual(rows, [{ database: 'keycloak', can_connect_to_app_db: false, owns_tables: true }])
} finally {
  await database.end()
}

console.log(JSON.stringify({ issuer, subjects }))
