import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import pg from 'pg'
import { keycloakLoginAction } from './keycloak-login-form.mjs'

const origin = `http://localhost:${process.env.APP_PORT ?? 3000}`
const keycloak = `http://localhost:${process.env.KEYCLOAK_PORT ?? 8080}`
const issuer = `${keycloak}/realms/room-booking`
const cookieName = 'room_booking.sid'
const accounts = [
  ['employee-one', process.env.KEYCLOAK_EMPLOYEE_ONE_PASSWORD ?? 'employee_one_dev'],
  ['employee-two', process.env.KEYCLOAK_EMPLOYEE_TWO_PASSWORD ?? 'employee_two_dev'],
]

function request(url, options = {}) {
  return fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(15_000) })
}

function browser() {
  const cookies = new Map()
  return {
    cookie(name) {
      return cookies.get(origin)?.get(name)
    },
    async visit(url, options = {}) {
      const { origin: targetOrigin } = new URL(url)
      const jar = cookies.get(targetOrigin) ?? new Map()
      cookies.set(targetOrigin, jar)
      const headers = new Headers(options.headers)
      if (jar.size) headers.set('cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '))
      const response = await request(url, { ...options, headers })
      for (const cookie of response.headers.getSetCookie()) {
        const [entry] = cookie.split(';', 1)
        const separator = entry.indexOf('=')
        const name = entry.slice(0, separator)
        const value = entry.slice(separator + 1)
        if (value) jar.set(name, value)
        else jar.delete(name)
      }
      return response
    },
  }
}

function redirect(response, base) {
  assert.ok([302, 303].includes(response.status), `Expected redirect, received ${response.status}`)
  const location = response.headers.get('location')
  assert.ok(location)
  return new URL(location, base)
}

function me(client) {
  return client.visit(`${origin}/api/auth/me`)
}

async function startLogin(client) {
  const start = await client.visit(`${origin}/api/auth/login`, {
    method: 'POST', headers: { Origin: origin },
  })
  assert.equal(start.status, 303)
  assert.match(start.headers.get('set-cookie') ?? '', /HttpOnly.*SameSite=Lax/i)
  const url = redirect(start, origin)
  assert.equal(url.origin, keycloak)
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.ok(url.searchParams.get('state'))
  assert.ok(url.searchParams.get('nonce'))
  const login = await client.visit(url)
  return keycloakLoginAction(login, issuer)
}

async function submit(client, action, username, password) {
  return client.visit(action, {
    method: 'POST',
    headers: { Origin: keycloak },
    body: new URLSearchParams({ username, password }),
  })
}

async function signIn(client, username, password) {
  const action = await startLogin(client)
  const before = client.cookie(cookieName)
  const callback = redirect(await submit(client, action, username, password), keycloak)
  assert.equal(callback.origin + callback.pathname, `${origin}/api/auth/callback`)
  assert.equal((await request(callback)).status, 400, 'A callback needs its original session')
  const signedIn = await client.visit(callback)
  if (signedIn.status !== 302) {
    assert.fail(`Expected sign-in redirect for ${username}, received ${signedIn.status}: ${await signedIn.text()}`)
  }
  assert.equal(redirect(signedIn, origin).href, origin + '/')
  assert.notEqual(client.cookie(cookieName), before, 'Sign-in rotates the session cookie')
  assert.equal((await client.visit(callback)).status, 400, 'A callback can only be used once')
  const profile = await me(client)
  assert.equal(profile.status, 200)
  const { employeeId } = await profile.json()
  assert.match(employeeId, /^[a-f\d-]{36}$/i)
  return employeeId
}

async function signOut(client) {
  const oldCookie = client.cookie(cookieName)
  const url = `${origin}/api/auth/logout`
  assert.equal((await client.visit(url, {
    method: 'POST', headers: { Origin: 'http://other.example.test' },
  })).status, 403)
  assert.equal((await me(client)).status, 200, 'Rejected logout preserves the session')

  const logout = await client.visit(url, { method: 'POST', headers: { Origin: origin } })
  assert.equal(logout.status, 303)
  assert.equal(client.cookie(cookieName), undefined, 'Logout clears the browser cookie')
  const endSession = redirect(logout, origin)
  assert.equal(endSession.origin, keycloak)
  assert.equal(endSession.pathname, '/realms/room-booking/protocol/openid-connect/logout')
  assert.equal((await request(`${origin}/api/auth/me`, {
    headers: { Cookie: `${cookieName}=${oldCookie}` },
  })).status, 401, 'Logout deletes the server session')
  assert.equal((await me(client)).status, 401)
  assert.equal(redirect(await client.visit(endSession), keycloak).href, origin + '/')
}

async function makeUnprivilegedUser() {
  const creds = await request(`${keycloak}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: process.env.KEYCLOAK_ADMIN_USERNAME ?? 'admin',
      password: process.env.KEYCLOAK_ADMIN_PASSWORD ?? 'keycloak_admin_dev',
    }),
  })
  assert.equal(creds.status, 200)
  const { access_token: token } = await creds.json()
  const endpoint = `${keycloak}/admin/realms/room-booking/users`
  const username = `no-access-${randomUUID()}`
  const password = randomUUID()
  const response = await request(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username, enabled: true, firstName: 'Test', lastName: 'Employee',
      email: `${username}@example.test`, emailVerified: true,
      credentials: [{ type: 'password', value: password, temporary: false }],
    }),
  })
  assert.equal(response.status, 201)
  const user = new URL(response.headers.get('location'), endpoint)
  return {
    username,
    password,
    subject: user.pathname.split('/').at(-1),
    async remove() {
      const response = await request(user, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
      assert.equal(response.status, 204)
    },
  }
}

test('AC-01 signs both employees in and out and reuses distinct local identities', async () => {
  const client = browser()
  assert.equal((await me(client)).status, 401)
  const employeeOne = await signIn(client, ...accounts[0])
  const repeat = await client.visit(`${origin}/api/auth/login`, { method: 'POST', headers: { Origin: origin } })
  assert.equal(repeat.status, 303)
  assert.equal(redirect(repeat, origin).href, origin + '/')
  await signOut(client)
  const employeeTwo = await signIn(client, ...accounts[1])
  assert.notEqual(employeeOne, employeeTwo)
  await signOut(client)
  assert.equal(await signIn(client, ...accounts[0]), employeeOne)
  await signOut(client)
})

test('invalid credentials and users without the employee role cannot access the app', async (t) => {
  const invalid = browser()
  const action = await startLogin(invalid)
  const rejected = await submit(invalid, action, accounts[0][0], 'incorrect-test-password')
  await keycloakLoginAction(rejected, issuer)
  assert.equal((await me(invalid)).status, 401)

  const noRole = await makeUnprivilegedUser()
  t.after(() => noRole.remove())
  const client = browser()
  const noRoleAction = await startLogin(client)
  const callback = redirect(await submit(client, noRoleAction, noRole.username, noRole.password), keycloak)
  assert.equal((await client.visit(callback)).status, 403)
  assert.equal((await me(client)).status, 401)

  const database = new pg.Client({
    host: '127.0.0.1',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: 'room_booking',
    user: 'room_booking_app',
    password: process.env.APP_DB_PASSWORD ?? 'room_booking_app_dev',
  })
  await database.connect()
  try {
    const { rows } = await database.query(
      'SELECT id FROM employees WHERE oidc_issuer = $1 AND oidc_subject = $2',
      [issuer, noRole.subject],
    )
    assert.deepEqual(rows, [], 'A denied account cannot create an employee')
  } finally {
    await database.end()
  }
})
