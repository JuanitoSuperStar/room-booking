import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import pg from 'pg'
import { keycloakLoginAction } from './keycloak-login-form.mjs'

const issuer = `http://localhost:${process.env.KEYCLOAK_PORT ?? 8080}/realms/room-booking`
const callback = `http://localhost:${process.env.APP_PORT ?? 3000}/api/auth/callback`
const clientId = 'room-booking-app'
const clientSecret = process.env.KEYCLOAK_CLIENT_SECRET ?? 'room_booking_client_dev'
const signedInSessionIds = new Map()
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
  const actionUrl = await keycloakLoginAction(login, issuer)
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
  signedInSessionIds.set(profile.sub, claims.sid)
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

// Before the configuration job runs, the existing-volume smoke checks only
// V1 identity preservation. The opt-in check verifies the configured reader.
if (process.argv.includes('--session-reader')) {
  const base = new URL(issuer).origin
  const realm = '/admin/realms/room-booking'
  async function token(realmName, parameters) {
    const response = await request(`${base}/realms/${realmName}/protocol/openid-connect/token`, {
      method: 'POST', body: new URLSearchParams(parameters),
    })
    assert.equal(response.status, 200)
    return (await response.json()).access_token
  }
  const reader = await token('room-booking', {
    grant_type: 'client_credentials',
    client_id: 'room-booking-session-reader',
    client_secret: process.env.KEYCLOAK_SESSION_READER_SECRET ?? 'room_booking_session_reader_dev',
  })
  const administrator = await token('master', {
    grant_type: 'password', client_id: 'admin-cli',
    username: process.env.KEYCLOAK_ADMIN_USERNAME ?? 'admin',
    password: process.env.KEYCLOAK_ADMIN_PASSWORD ?? 'keycloak_admin_dev',
  })
  const adminRequest = (path, accessToken, method = 'GET', body) => request(base + realm + path, {
    method, headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  async function read(path, accessToken = reader) {
    const response = await adminRequest(path, accessToken)
    assert.equal(response.status, 200, `Read ${path}`)
    return response.json()
  }
  const subject = subjects[0]
  const user = await read(`/users/${subject}`)
  assert.equal(user.id, subject)
  const sessions = await read(`/users/${subject}/sessions`)
  const session = sessions.find((entry) => entry.id === signedInSessionIds.get(subject))
  assert.ok(session, 'The signed sid identifies an online Keycloak session')
  assert.equal(session.userId, subject)
  const application = Object.entries(session.clients).filter(([, client]) => client === clientId)
  assert.equal(application.length, 1)
  const [clientUuid] = application[0]
  const rolesPath = `/clients/${clientUuid}/roles`
  const applicationRoles = await read(rolesPath, administrator)
  const employee = applicationRoles.find(({ name }) => name === 'employee')
  const adminRole = applicationRoles.find(({ name }) => name === 'administrator')
  assert.ok(employee && adminRole && !employee.composite && !adminRole.composite)
  const mapPath = (id) => `/users/${id}/role-mappings/clients/${clientUuid}`
  for (const extension of ['', '/composite']) {
    assert.deepEqual((await read(mapPath(subject) + extension)).map(({ name }) => name), ['employee'])
  }

  const suffix = randomBytes(6).toString('hex')
  const username = `reader-check-${suffix}`
  const created = await adminRequest('/users', administrator, 'POST', {
    username, firstName: 'Reader', lastName: 'Check',
    email: `${username}@example.test`, emailVerified: true, enabled: true,
  })
  assert.equal(created.status, 201)
  const id = new URL(created.headers.get('location')).pathname.split('/').at(-1)
  try {
    assert.equal((await adminRequest(mapPath(id), administrator, 'POST', [employee])).status, 204)
    // Only the temporary user is targeted by negative requests. Any unexpected
    // grant is a test failure, even if the attempted mutation was harmless.
    assert.equal((await adminRequest(`/users/${id}`, reader, 'PUT', { enabled: false })).status, 403)
    assert.equal((await adminRequest(mapPath(id), reader, 'POST', [adminRole])).status, 403)
    assert.equal((await adminRequest(`/users/${id}/reset-password`, reader, 'PUT', {
      type: 'password', value: 'reader-check-invalid-write',
    })).status, 403)
    const driftName = `reader-drift-${suffix}`
    const drift = await adminRequest(rolesPath, administrator, 'POST', { name: driftName })
    assert.equal(drift.status, 201)
    try {
      const role = await read(`${rolesPath}/${driftName}`, administrator)
      assert.equal((await adminRequest(mapPath(id), administrator, 'POST', [role])).status, 204)
      for (const extension of ['', '/composite']) {
        assert.deepEqual(new Set((await read(mapPath(id) + extension)).map(({ name }) => name)),
          new Set(['employee', driftName]))
      }
      assert.equal((await adminRequest(mapPath(id), administrator, 'DELETE', [role, employee])).status, 204)
      for (const extension of ['', '/composite']) {
        assert.deepEqual(await read(mapPath(id) + extension), [])
      }
      assert.equal((await adminRequest(`/users/${id}`, administrator, 'PUT', { enabled: false })).status, 204)
      assert.equal((await read(`/users/${id}`)).enabled, false)
      assert.deepEqual(await read(`/users/${id}/sessions`), [])
    } finally {
      assert.equal((await adminRequest(`${rolesPath}/${driftName}`, administrator, 'DELETE')).status, 204)
    }
  } finally {
    assert.equal((await adminRequest(`/users/${id}`, administrator, 'DELETE')).status, 204)
  }
}

console.log(JSON.stringify({ issuer, subjects }))
