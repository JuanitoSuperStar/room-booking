import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { test } from 'node:test'
import pg from 'pg'
import { keycloakLoginAction } from './keycloak-login-form.mjs'

const origin = `http://localhost:${process.env.APP_PORT ?? 3000}`
const keycloak = `http://localhost:${process.env.KEYCLOAK_PORT ?? 8080}`
const issuer = `${keycloak}/realms/room-booking`
const cookieName = 'room_booking.sid'
const adminAccess = `${origin}/api/admin/access`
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

async function malformedAdminRequest(client) {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(adminAccess, {
      method: 'GET', headers: {
        Cookie: `${cookieName}=${client.cookie(cookieName)}`,
        'Content-Type': 'application/json', 'Content-Length': '1',
      },
    }, res => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { data += chunk })
      res.on('end', () => {
        try { resolve({ status: res.statusCode, cache: res.headers['cache-control'], body: JSON.parse(data) }) }
        catch (error) { reject(error) }
      })
    })
    outgoing.on('error', reject)
    outgoing.end('{')
  })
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
  assert.equal(url.searchParams.get('max_age'), '0')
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
  const { employeeId } = await assertProfile(client, false)
  return employeeId
}

async function assertProfile(client, administrator, displayName) {
  const response = await me(client)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const profile = await response.json()
  assert.match(profile.employeeId, /^[a-f\d-]{36}$/i)
  assert.equal(typeof profile.displayName, 'string')
  assert.ok(profile.displayName.trim())
  if (displayName) assert.equal(profile.displayName, displayName)
  assert.deepEqual(profile.roles, administrator ? ['employee', 'administrator'] : ['employee'])
  assert.deepEqual(profile.permissions, administrator ? ['users:read', 'users:manage'] : [])
  return profile
}

// A browser begins with the ordinary employee flow. Only after the app has
// confirmed the administrator role does it ask Keycloak for essential ACR 2.
async function signInAdministrator(client, username, password, label) {
  const action = await startLogin(client)
  const before = client.cookie(cookieName)
  const initialCallback = redirect(await submit(client, action, username, password), keycloak)
  assert.equal(initialCallback.origin + initialCallback.pathname, `${origin}/api/auth/callback`)
  const stepUp = await client.visit(initialCallback)
  assert.equal(stepUp.status, 303)
  const stepUpUrl = redirect(stepUp, origin)
  assert.equal(stepUpUrl.origin, keycloak)
  assert.equal(stepUpUrl.searchParams.get('max_age'), '0')
  assert.deepEqual(JSON.parse(stepUpUrl.searchParams.get('claims')), {
    id_token: { acr: { essential: true, values: ['2'] } },
  })
  assert.equal((await me(client)).status, 401, 'Password alone cannot create an administrator session')
  assert.equal((await client.visit(adminAccess)).status, 401)

  const login = await keycloakLoginAction(await client.visit(stepUpUrl), issuer)
  let enrollment = await submit(client, login, username, password)
  // Keycloak may redirect to the required-action URL before presenting the form.
  for (let i = 0; i < 4 && [302, 303].includes(enrollment.status); i++) {
    const next = redirect(enrollment, keycloak)
    assert.equal(next.origin, keycloak, 'Administrator verification must remain with Keycloak')
    enrollment = await client.visit(next)
  }
  assert.equal(enrollment.status, 200)
  const html = await enrollment.text()
  const form = html.match(/<form\b[^>]*\bid="kc-totp-settings-form"[^>]*>/i)?.[0]
  const target = form?.match(/\baction="([^"]+)"/i)?.[1]
  const secretInput = html.match(/<input\b[^>]*\bname="totpSecret"[^>]*>/i)?.[0]
  const secret = secretInput?.match(/\bvalue="([^"]+)"/i)?.[1]
  assert.ok(target && secret, 'Keycloak must present the OTP enrollment form')
  const otpAction = new URL(target.replaceAll('&amp;', '&'), keycloak)
  assert.equal(otpAction.origin, keycloak)
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
  const hash = createHmac('sha1', Buffer.from(secret, 'ascii')).update(counter).digest()
  const offset = hash.at(-1) & 15
  const totp = ((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0')
  let completion = await client.visit(otpAction, {
    method: 'POST', headers: { Origin: keycloak },
    body: new URLSearchParams({ totp, totpSecret: secret, userLabel: label }),
  })
  let callback = redirect(completion, keycloak)
  for (let i = 0; i < 4 && callback.origin === keycloak; i++) {
    completion = await client.visit(callback)
    callback = redirect(completion, keycloak)
  }
  assert.equal(callback.origin + callback.pathname, `${origin}/api/auth/callback`)
  assert.equal((await request(callback)).status, 400)
  const signedIn = await client.visit(callback)
  assert.equal(signedIn.status, 302, 'Keycloak OTP must complete administrator authentication')
  assert.equal(redirect(signedIn, origin).href, origin + '/')
  assert.notEqual(client.cookie(cookieName), before)
  assert.equal((await client.visit(callback)).status, 400)
  return assertProfile(client, true)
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

async function adminToken() {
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
  return token
}

async function adminRequest(path, options = {}) {
  const token = await adminToken()
  return request(`${keycloak}/admin/realms/room-booking${path}`, {
    ...options, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...options.headers },
  })
}

async function appClient() {
  const result = await adminRequest('/clients?clientId=room-booking-app')
  assert.equal(result.status, 200)
  const client = (await result.json()).find(item => item.clientId === 'room-booking-app')
  assert.ok(client)
  return client
}

async function changeRoles(subject, names, method = 'POST') {
  const client = await appClient()
  const rolesResponse = await adminRequest(`/clients/${client.id}/roles`)
  assert.equal(rolesResponse.status, 200)
  const roles = (await rolesResponse.json()).filter(role => names.includes(role.name))
  assert.equal(roles.length, names.length)
  const response = await adminRequest(`/users/${subject}/role-mappings/clients/${client.id}`, {
    method, body: JSON.stringify(roles),
  })
  assert.equal(response.status, 204)
}

async function makeUnprivilegedUser(roles = []) {
  const username = `session-test-${randomUUID()}`
  const password = randomUUID()
  const response = await adminRequest('/users', {
    method: 'POST',
    body: JSON.stringify({
      username, enabled: true, firstName: 'Test', lastName: 'Employee',
      email: `${username}@example.test`, emailVerified: true,
      credentials: [{ type: 'password', value: password, temporary: false }],
    }),
  })
  assert.equal(response.status, 201)
  const subject = new URL(response.headers.get('location'), keycloak).pathname.split('/').at(-1)
  if (roles.length) {
    try {
      await changeRoles(subject, roles)
    } catch (error) {
      await adminRequest(`/users/${subject}`, { method: 'DELETE' })
      throw error
    }
  }
  return {
    username,
    password,
    subject,
    async remove() {
      const response = await adminRequest(`/users/${subject}`, { method: 'DELETE' })
      assert.equal(response.status, 204)
    },
  }
}

test('AC-01 signs both employees in and out and reuses distinct local identities', async () => {
  const client = browser()
  assert.equal((await me(client)).status, 401)
  assert.equal((await client.visit(adminAccess)).status, 401)
  const employeeOne = await signIn(client, ...accounts[0])
  await assertProfile(client, false, 'Demo Employee One')
  const forbidden = await client.visit(adminAccess)
  assert.equal(forbidden.status, 403)
  assert.equal(forbidden.headers.get('cache-control'), 'no-store')
  assert.equal((await forbidden.json()).code, 'ADMIN_REQUIRED')
  const directoryForbidden = await client.visit(`${origin}/api/admin/users`)
  assert.equal(directoryForbidden.status, 403)
  assert.equal((await directoryForbidden.json()).code, 'ADMIN_REQUIRED')
  assert.deepEqual(await malformedAdminRequest(client), {
    status: 403, cache: 'no-store', body: { code: 'ADMIN_REQUIRED', message: 'Administrator access is required.' },
  })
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

async function credentials(subject) {
  const result = await adminRequest(`/users/${subject}/credentials`)
  assert.equal(result.status, 200)
  return result.json()
}

async function cleanFixtureIdentity(subject) {
  const database = new pg.Client({
    host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: 'room_booking', user: 'room_booking',
    password: process.env.POSTGRES_PASSWORD ?? 'room_booking_dev',
  })
  await database.connect()
  try {
    await database.query(`
      DELETE FROM app_sessions WHERE sess->>'employeeId' IN (
        SELECT id::text FROM employees WHERE oidc_issuer = $1 AND oidc_subject = $2
      )`, [issuer, subject])
    await database.query('DELETE FROM employees WHERE oidc_issuer = $1 AND oidc_subject = $2', [issuer, subject])
  } finally {
    await database.end()
  }
}

async function disposableUser(t, roles) {
  const user = await makeUnprivilegedUser(roles)
  t.after(async () => {
    try { await user.remove() } finally { await cleanFixtureIdentity(user.subject) }
  })
  return user
}

test('administrator sign-in requires Keycloak OTP and grants the protected access profile', async t => {
  const result = await adminRequest('/users?username=office-admin&exact=true')
  assert.equal(result.status, 200)
  const office = (await result.json()).find(user => user.username === 'office-admin')
  assert.ok(office, 'Development setup must provision the office administrator')
  const entries = await credentials(office.id)
  let user = { username: office.username, password: process.env.KEYCLOAK_OFFICE_ADMIN_PASSWORD ?? 'office_admin_dev', subject: office.id }
  if (entries.some(entry => entry.type === 'otp')) {
    // A previous authenticator may belong to the developer. Enroll a disposable
    // administrator instead of changing or removing that existing credential.
    user = await disposableUser(t, ['employee', 'administrator'])
  }
  const label = `session-test-${randomUUID()}`
  if (user.subject === office.id) {
    t.after(async () => {
      const enrolled = (await credentials(office.id)).filter(item => item.type === 'otp' && item.userLabel === label)
      for (const credential of enrolled) {
        assert.equal((await adminRequest(`/users/${office.id}/credentials/${credential.id}`, { method: 'DELETE' })).status, 204)
      }
    })
  }
  const client = browser()
  const profile = await signInAdministrator(client, user.username, user.password, label)
  if (user.subject === office.id) assert.equal(profile.displayName, 'Office Administrator')
  const access = await client.visit(adminAccess)
  assert.equal(access.status, 200)
  assert.equal(access.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await access.json(), profile)
  if (process.env.KEYCLOAK_DIRECTORY_ENABLED !== 'true') {
    const directory = await client.visit(`${origin}/api/admin/users`)
    assert.equal(directory.status, 503)
    assert.equal(directory.headers.get('cache-control'), 'no-store')
    assert.equal((await directory.json()).code, 'IDENTITY_UNAVAILABLE')
    const command = await client.visit(`${origin}/api/admin/users`, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ username: 'disabled-directory-fixture', firstName: 'Disabled', lastName: 'Directory', email: 'disabled-directory-fixture@example.test' }),
    })
    assert.equal(command.status, 503)
    assert.equal((await command.json()).code, 'IDENTITY_UNAVAILABLE')
  }
  const invalid = await client.visit(adminAccess + '?extra=true')
  assert.equal(invalid.status, 400)
  assert.equal((await invalid.json()).code, 'INVALID_REQUEST')
  assert.deepEqual(await malformedAdminRequest(client), {
    status: 400, cache: 'no-store', body: { code: 'INVALID_REQUEST', message: 'The administration request is invalid.' },
  })
  await signOut(client)
})

test('role removal, account disable and provider logout invalidate old local cookies', async t => {
  const roleUser = await disposableUser(t, ['employee'])
  const roleClients = [browser(), browser()]
  for (const client of roleClients) await signIn(client, roleUser.username, roleUser.password)
  const roleCookies = roleClients.map(client => client.cookie(cookieName))
  await changeRoles(roleUser.subject, ['employee'], 'DELETE')

  async function assertRevoked(cookie) {
    const paths = ['/api/auth/me', '/api/rooms', '/api/bookings', '/api/notifications', '/api/admin/access']
    const responses = await Promise.all(paths.map(path => request(origin + path, {
      headers: { Cookie: `${cookieName}=${cookie}` },
    })))
    assert.ok(responses.every(response => response.status === 401), 'A revoked cookie cannot access any protected API')
  }

  await Promise.all(roleCookies.map(assertRevoked))
  for (const client of roleClients) assert.equal((await me(client)).status, 401)

  const disabledUser = await disposableUser(t, ['employee'])
  const disabledClient = browser()
  await signIn(disabledClient, disabledUser.username, disabledUser.password)
  const disabledCookie = disabledClient.cookie(cookieName)
  assert.equal((await adminRequest(`/users/${disabledUser.subject}`, {
    method: 'PUT', body: JSON.stringify({ enabled: false }),
  })).status, 204)
  await assertRevoked(disabledCookie)

  const logoutUser = await disposableUser(t, ['employee'])
  const logoutClient = browser()
  const localId = await signIn(logoutClient, logoutUser.username, logoutUser.password)
  const oldCookie = logoutClient.cookie(cookieName)
  assert.equal((await adminRequest(`/users/${logoutUser.subject}/logout`, { method: 'POST' })).status, 204)
  await assertRevoked(oldCookie)
  assert.equal(await signIn(browser(), logoutUser.username, logoutUser.password), localId,
    'A fresh login preserves the stable employee identity after provider logout')
  await assertRevoked(oldCookie)
})

test('promotion and demotion revoke existing sessions without changing the employee identity', async t => {
  const user = await disposableUser(t, ['employee'])
  const employee = browser()
  const localId = await signIn(employee, user.username, user.password)
  const employeeCookie = employee.cookie(cookieName)
  await changeRoles(user.subject, ['administrator'])
  assert.equal((await employee.visit(adminAccess)).status, 401, 'An employee cookie cannot inherit new administrator powers')
  assert.equal((await me(employee)).status, 401)
  // The signed auth_time is second-granular, so the subsequent login must be
  // later than the just-reconciled access transition rather than in its second.
  await new Promise(resolve => setTimeout(resolve, 1100))
  const administrator = browser()
  const profile = await signInAdministrator(administrator, user.username, user.password, `session-test-${randomUUID()}`)
  assert.equal(profile.employeeId, localId)
  const adminCookie = administrator.cookie(cookieName)
  await changeRoles(user.subject, ['administrator'], 'DELETE')
  assert.equal((await administrator.visit(adminAccess)).status, 401, 'Demotion invalidates the old privileged session')
  for (const cookie of [employeeCookie, adminCookie]) {
    assert.equal((await request(`${origin}/api/auth/me`, { headers: { Cookie: `${cookieName}=${cookie}` } })).status, 401)
  }
})

test('an authorization attempt begun before a role transition cannot establish a newer session', async t => {
  const user = await disposableUser(t, ['employee'])
  const employee = browser()
  await signIn(employee, user.username, user.password)
  const delayed = browser()
  const action = await startLogin(delayed)
  const callback = redirect(await submit(delayed, action, user.username, user.password), keycloak)
  await changeRoles(user.subject, ['administrator'])
  assert.equal((await me(employee)).status, 401)
  assert.equal((await delayed.visit(callback)).status, 401)
  assert.equal((await me(delayed)).status, 401)
})

test('an inherited administrator mapping does not grant application administration', async t => {
  const user = await disposableUser(t, ['employee'])
  const employee = browser()
  await signIn(employee, user.username, user.password)
  const group = await adminRequest('/groups', { method: 'POST', body: JSON.stringify({ name: `session-test-${randomUUID()}` }) })
  assert.equal(group.status, 201)
  const groupId = new URL(group.headers.get('location'), keycloak).pathname.split('/').at(-1)
  t.after(async () => { assert.equal((await adminRequest(`/groups/${groupId}`, { method: 'DELETE' })).status, 204) })
  const client = await appClient()
  const role = await adminRequest(`/clients/${client.id}/roles/administrator`)
  assert.equal(role.status, 200)
  assert.equal((await adminRequest(`/groups/${groupId}/role-mappings/clients/${client.id}`, {
    method: 'POST', body: JSON.stringify([await role.json()]),
  })).status, 204)
  assert.equal((await adminRequest(`/users/${user.subject}/groups/${groupId}`, { method: 'PUT' })).status, 204)
  assert.equal((await employee.visit(adminAccess)).status, 401, 'Inherited role drift revokes the old employee session')
  const inherited = browser()
  const action = await startLogin(inherited)
  const callback = redirect(await submit(inherited, action, user.username, user.password), keycloak)
  assert.equal((await inherited.visit(callback)).status, 401)
  assert.equal((await me(inherited)).status, 401)
})

test('pending sessions are unusable and revocation wins against a waiting booking write', async t => {
  const user = await disposableUser(t, ['employee'])
  let client = browser()
  const employeeId = await signIn(client, user.username, user.password)
  const database = new pg.Client({
    host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: 'room_booking', user: 'room_booking',
    password: process.env.POSTGRES_PASSWORD ?? 'room_booking_dev',
  })
  await database.connect()
  let pending
  try {
    await database.query(`UPDATE app_sessions SET sess = jsonb_set(sess::jsonb, '{verified}', 'false'::jsonb)::json
      WHERE sess->>'employeeId' = $1`, [employeeId])
    assert.equal((await me(client)).status, 401, 'A saved but unfinished callback never authorizes access')
    client = browser()
    assert.equal(await signIn(client, user.username, user.password), employeeId)

    const monday = new Date()
    monday.setUTCDate(monday.getUTCDate() + 7)
    while (monday.getUTCDay() !== 1) monday.setUTCDate(monday.getUTCDate() + 1)
    const cookie = client.cookie(cookieName)
    await database.query('BEGIN')
    await database.query('SELECT id FROM employees WHERE id = $1 FOR UPDATE', [employeeId])
    pending = request(`${origin}/api/bookings`, {
      method: 'POST', headers: { Cookie: `${cookieName}=${cookie}`, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId: 'room-andes', date: monday.toISOString().slice(0, 10), startTime: '08:00', durationMinutes: 30 }),
    })
    const deadline = performance.now() + 5000
    let waiting = false
    while (performance.now() < deadline) {
      await database.query('SELECT pg_stat_clear_snapshot()')
      const { rows } = await database.query(`SELECT EXISTS (
        SELECT FROM pg_stat_activity WHERE usename = 'room_booking_app'
          AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
      ) AS waiting`)
      if (rows[0].waiting) { waiting = true; break }
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.ok(waiting, 'The protected booking transaction must wait for the employee access lock')
    await database.query(`UPDATE employees SET access_generation = access_generation + 1,
      access_changed_at = clock_timestamp(), access_blocked = true WHERE id = $1`, [employeeId])
    await database.query("DELETE FROM app_sessions WHERE sess->>'employeeId' = $1", [employeeId])
    await database.query('COMMIT')
    const result = await pending
    assert.equal(result.status, 401)
    assert.equal((await result.json()).code, 'AUTHENTICATION_REQUIRED')
    const { rows } = await database.query('SELECT id FROM bookings WHERE employee_id = $1', [employeeId])
    assert.deepEqual(rows, [], 'A stale generation cannot commit a booking or its notification')
    assert.equal((await me(client)).status, 401)
  } finally {
    await database.query('ROLLBACK')
    if (pending) await pending.catch(() => {})
    await database.query('DELETE FROM bookings WHERE employee_id = $1', [employeeId])
    await database.end()
  }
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
  const deniedBooking = await client.visit(`${origin}/api/bookings`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomId: 'room-andes', date: '2030-01-07', startTime: '10:00', durationMinutes: 60 }),
  })
  assert.equal(deniedBooking.status, 401)
  assert.equal((await deniedBooking.json()).code, 'AUTHENTICATION_REQUIRED')

  const administratorOnly = await makeUnprivilegedUser(['administrator'])
  t.after(() => administratorOnly.remove())
  const administratorClient = browser()
  const administratorAction = await startLogin(administratorClient)
  const administratorCallback = redirect(await submit(administratorClient, administratorAction,
    administratorOnly.username, administratorOnly.password), keycloak)
  assert.equal((await administratorClient.visit(administratorCallback)).status, 403)
  assert.equal((await me(administratorClient)).status, 401)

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
      'SELECT id FROM employees WHERE oidc_issuer = $1 AND oidc_subject = ANY($2::text[])',
      [issuer, [noRole.subject, administratorOnly.subject]],
    )
    assert.deepEqual(rows, [], 'A denied account cannot create an employee')
  } finally {
    await database.end()
  }
})

test('AC-02 returns private daily availability for an authenticated employee', async (t) => {
  const client = browser()
  const path = (room, date) => `${origin}/api/rooms/${room}/availability?date=${date}`
  assert.equal((await client.visit(`${origin}/api/rooms`)).status, 401)
  assert.equal((await client.visit(path('room-andes', '2030-01-07'))).status, 401)
  await signIn(client, ...accounts[0])

  const list = await client.visit(`${origin}/api/rooms`)
  assert.equal(list.status, 200)
  assert.deepEqual(await list.json(), [
    { id: 'room-andes', name: 'Andes' },
    { id: 'room-sajama', name: 'Sajama' },
    { id: 'room-tunari', name: 'Tunari' },
  ])

  const database = new pg.Client({
    host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: 'room_booking', user: 'room_booking',
    password: process.env.POSTGRES_PASSWORD ?? 'room_booking_dev',
  })
  await database.connect()
  const fixtureId = randomUUID()
  const room = `test-${fixtureId}`
  const otherRoom = room + '-other'
  t.after(async () => {
    try {
      await database.query('DELETE FROM bookings WHERE room_id IN ($1, $2)', [room, otherRoom])
      await database.query('DELETE FROM rooms WHERE id IN ($1, $2)', [room, otherRoom])
      await database.query('DELETE FROM employees WHERE id = $1', [fixtureId])
    } finally {
      await database.end()
    }
  })

  const monday = new Date()
  monday.setUTCDate(monday.getUTCDate() + 7)
  while (monday.getUTCDay() !== 1) monday.setUTCDate(monday.getUTCDate() + 1)
  const day = monday.toISOString().slice(0, 10)
  const saturday = new Date(monday)
  saturday.setUTCDate(saturday.getUTCDate() + 5)
  const weekend = saturday.toISOString().slice(0, 10)
  const elapsedDay = '2020-01-06'

  await database.query('INSERT INTO employees (id, oidc_issuer, oidc_subject) VALUES ($1, $2, $3)', [fixtureId, 'https://identity.example.test', fixtureId])
  await database.query("INSERT INTO rooms (id, name) VALUES ($1, 'Test room'), ($2, 'Test other room')", [room, otherRoom])
  await database.query(`
    INSERT INTO bookings (room_id, employee_id, starts_at, ends_at, title, canceled_at)
    VALUES ($1, $3, $4, $5, 'Private meeting', NULL),
           ($1, $3, $6, $7, 'Canceled meeting', CURRENT_TIMESTAMP),
           ($2, $3, $8, $9, 'Other room meeting', NULL),
           ($1, $3, $10, $11, 'Elapsed meeting', NULL)
  `, [
    room, otherRoom, fixtureId,
    `${day}T10:00:00-04:00`, `${day}T11:00:00-04:00`,
    `${day}T12:00:00-04:00`, `${day}T12:30:00-04:00`,
    `${day}T14:00:00-04:00`, `${day}T15:00:00-04:00`,
    `${elapsedDay}T10:00:00-04:00`, `${elapsedDay}T10:30:00-04:00`,
  ])

  for (const invalid of ['', '2026-02-30', '0000-01-01', '2030-1-7', '2030-01-07&date=2030-01-08']) {
    const response = await client.visit(path(room, invalid))
    assert.equal(response.status, 400)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await response.json(), { statusCode: 400, message: 'Date must be a valid YYYY-MM-DD calendar date.', error: 'Bad Request' })
  }
  const missingDate = await client.visit(`${origin}/api/rooms/${room}/availability`)
  assert.equal(missingDate.status, 400)
  const missingRoom = await client.visit(path('missing-room', weekend))
  assert.equal(missingRoom.status, 404)
  assert.equal(missingRoom.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await missingRoom.json(), { statusCode: 404, message: 'Room not found.', error: 'Not Found' })

  const response = await client.visit(path(room, day))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const schedule = await response.json()
  assert.deepEqual(Object.keys(schedule).sort(), ['date', 'openingHours', 'roomId', 'slots', 'timeZone'])
  assert.equal(schedule.roomId, room)
  assert.equal(schedule.date, day)
  assert.equal(schedule.timeZone, 'America/La_Paz')
  assert.deepEqual(schedule.openingHours, { startTime: '08:00', endTime: '18:00' })
  assert.equal(schedule.slots.length, 20)
  assert.deepEqual(schedule.slots[0], { startTime: '08:00', endTime: '08:30', status: 'available' })
  assert.deepEqual(schedule.slots.at(-1), { startTime: '17:30', endTime: '18:00', status: 'available' })
  assert.deepEqual(schedule.slots.filter(slot => slot.status === 'occupied').map(slot => slot.startTime), ['10:00', '10:30'])
  assert.ok(schedule.slots.every(slot => Object.keys(slot).sort().join(',') === 'endTime,startTime,status'))
  const other = await (await client.visit(path(otherRoom, day))).json()
  assert.deepEqual(other.slots.filter(slot => slot.status === 'occupied').map(slot => slot.startTime), ['14:00', '14:30'])
  const runtime = new pg.Client({
    host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: 'room_booking', user: 'room_booking_app',
    password: process.env.APP_DB_PASSWORD ?? 'room_booking_app_dev',
  })
  await runtime.connect()
  try {
    await assert.rejects(runtime.query('SELECT title, employee_id FROM bookings'), { code: '42501' })
  } finally {
    await runtime.end()
  }

  const closed = await (await client.visit(path(room, weekend))).json()
  assert.deepEqual(closed, { roomId: room, date: weekend, timeZone: 'America/La_Paz', openingHours: null, slots: [] })
  const elapsed = await (await client.visit(path(room, elapsedDay))).json()
  assert.equal(elapsed.slots.length, 20)
  assert.ok(elapsed.slots.every(slot => slot.status === 'past'))
  await signOut(client)
  assert.equal((await client.visit(path(room, day))).status, 401)
})

test('AC-03/04/05 creates employee-owned bookings and resolves overlaps atomically', async t => {
  const first = browser(), second = browser()
  const firstEmployee = await signIn(first, ...accounts[0])
  const secondEmployee = await signIn(second, ...accounts[1])
  const admin = new pg.Client({
    host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432), database: 'room_booking',
    user: 'room_booking', password: process.env.POSTGRES_PASSWORD ?? 'room_booking_dev',
  })
  await admin.connect()
  const roomId = `booking-test-${randomUUID()}`
  const otherRoomId = roomId + '-other'
  t.after(async () => {
    try {
      await admin.query('DELETE FROM bookings WHERE room_id IN ($1, $2)', [roomId, otherRoomId])
      await admin.query('DELETE FROM rooms WHERE id IN ($1, $2)', [roomId, otherRoomId])
    } finally {
      await admin.end()
    }
  })
  await admin.query("INSERT INTO rooms (id, name) VALUES ($1, 'Booking test room'), ($2, 'Other booking test room')", [roomId, otherRoomId])
  const monday = new Date()
  monday.setUTCDate(monday.getUTCDate() + 7)
  while (monday.getUTCDay() !== 1) monday.setUTCDate(monday.getUTCDate() + 1)
  const date = monday.toISOString().slice(0, 10)
  const saturday = new Date(monday)
  saturday.setUTCDate(saturday.getUTCDate() + 5)
  const weekend = saturday.toISOString().slice(0, 10)
  const input = { roomId, date, startTime: '10:00', durationMinutes: 60, title: 'Private planning' }
  const endpoint = origin + '/api/bookings'
  const post = (client, body, requestOrigin = origin) => client.visit(endpoint, {
    method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  async function assertError(response, status, code) {
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const body = await response.json()
    assert.deepEqual(Object.keys(body).sort(), ['code', 'message'])
    assert.equal(body.code, code)
    assert.ok(body.message)
  }
  await assertError(await post(browser(), input), 401, 'AUTHENTICATION_REQUIRED')
  await assertError(await post(first, input, 'http://other.example.test'), 403, 'INVALID_ORIGIN')
  await assertError(await first.visit(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }), 403, 'INVALID_ORIGIN')
  await assertError(await first.visit(endpoint, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'text/plain' }, body: JSON.stringify(input),
  }), 400, 'INVALID_BOOKING')
  await assertError(await first.visit(endpoint, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{"truncated"',
  }), 400, 'INVALID_BOOKING')

  for (const [client, requestOrigin, status, code] of [
    [browser(), origin, 401, 'AUTHENTICATION_REQUIRED'],
    [first, 'http://other.example.test', 403, 'INVALID_ORIGIN'],
    [first, origin, 400, 'INVALID_BOOKING'],
  ]) {
    await assertError(await client.visit(endpoint, {
      method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json; charset=bogus' },
      body: JSON.stringify(input),
    }), status, code)
  }

  for (const invalid of [
    null, [], {}, { ...input, employeeId: secondEmployee }, { ...input, id: randomUUID() },
    { ...input, title: null }, { ...input, title: 5 }, { ...input, title: 'bad\u0000title' },
    { ...input, roomId: '' }, { ...input, date: '2030-02-30' }, { ...input, date: weekend }, { ...input, date: '2020-01-06' },
    { ...input, startTime: '07:30' }, { ...input, startTime: '10:15' }, { ...input, startTime: '10:00\n' },
    { ...input, startTime: '18:00', durationMinutes: 30 }, { ...input, startTime: '17:30' },
    { ...input, durationMinutes: 45 }, { ...input, durationMinutes: '60' },
  ]) {
    const invalidResponse = await post(first, invalid)
    assert.equal(invalidResponse.status, 400, `Invalid input should be rejected: ${JSON.stringify(invalid)}`)
    await assertError(invalidResponse, 400, 'INVALID_BOOKING')
  }
  await assertError(await post(first, { ...input, roomId: 'missing-room' }), 404, 'ROOM_NOT_FOUND')
  assert.equal((await admin.query('SELECT id FROM bookings WHERE room_id IN ($1, $2)', [roomId, otherRoomId])).rowCount, 0)

  const competing = { ...input, startTime: '10:30', title: 'Other private title' }
  const responses = await Promise.all([post(first, input), post(second, competing)])
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 409])
  const index = responses.findIndex(response => response.status === 201)
  const winner = [input, competing][index]
  const owner = [firstEmployee, secondEmployee][index]
  const booking = await responses[index].json()
  assert.match(booking.id, /^[a-f\d-]{36}$/i)
  const endTime = index === 0 ? '11:00' : '11:30'
  assert.deepEqual(booking, { id: booking.id, ...winner, endTime })
  await assertError(responses[1 - index], 409, 'BOOKING_CONFLICT')

  const { rows: [saved] } = await admin.query(`
    SELECT id, employee_id, title, starts_at, ends_at FROM bookings WHERE room_id = $1
  `, [roomId])
  assert.equal(saved.id, booking.id)
  assert.equal(saved.employee_id, owner)
  assert.equal(saved.title, winner.title)
  assert.equal(saved.starts_at.toISOString().slice(0, 16), `${date}T${index === 0 ? '14:00' : '14:30'}`)
  assert.equal(saved.ends_at.getTime() - saved.starts_at.getTime(), 60 * 60_000)

  const adjacent = await post(second, { roomId, date, startTime: endTime, durationMinutes: 30 })
  assert.equal(adjacent.status, 201)
  assert.equal((await adjacent.json()).title, null)
  const other = await post(first, { ...input, roomId: otherRoomId })
  assert.equal(other.status, 201)
  const closing = await post(first, { roomId, date, startTime: '17:30', durationMinutes: 30 })
  assert.equal(closing.status, 201)
  assert.equal((await closing.json()).endTime, '18:00')

  const schedule = await (await second.visit(`${origin}/api/rooms/${roomId}/availability?date=${date}`)).json()
  assert.ok(schedule.slots.some(slot => slot.startTime === winner.startTime && slot.status === 'occupied'))
  assert.ok(!JSON.stringify(schedule).includes(winner.title))
  assert.ok(!JSON.stringify(schedule).includes(owner))

  const runtime = new pg.Client({
    host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432), database: 'room_booking',
    user: 'room_booking_app', password: process.env.APP_DB_PASSWORD ?? 'room_booking_app_dev',
  })
  await runtime.connect()
  try {
    await assert.rejects(runtime.query('SELECT title FROM bookings'), { code: '42501' })
    await assert.rejects(runtime.query('SELECT employee_id FROM bookings'), { code: '42501' })
    await assert.rejects(runtime.query('DELETE FROM bookings WHERE id = $1', [booking.id]), { code: '42501' })
  } finally {
    await runtime.end()
  }
  await signOut(first)
  await signOut(second)
})

test('AC-06/07 lists private upcoming bookings and safely cancels only the owner’s future reservation', async t => {
  const first = browser(), second = browser()
  const firstEmployee = await signIn(first, ...accounts[0])
  const secondEmployee = await signIn(second, ...accounts[1])
  const admin = new pg.Client({
    host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432), database: 'room_booking',
    user: 'room_booking', password: process.env.POSTGRES_PASSWORD ?? 'room_booking_dev',
  })
  await admin.connect()
  const roomId = `management-test-${randomUUID()}`
  const otherRoomId = roomId + '-other'
  t.after(async () => {
    try {
      await admin.query('DELETE FROM bookings WHERE room_id IN ($1, $2)', [roomId, otherRoomId])
      await admin.query('DELETE FROM rooms WHERE id IN ($1, $2)', [roomId, otherRoomId])
    } finally {
      await admin.end()
    }
  })
  await admin.query("INSERT INTO rooms (id, name) VALUES ($1, 'Management room'), ($2, 'Second management room')", [roomId, otherRoomId])
  const monday = new Date()
  monday.setUTCDate(monday.getUTCDate() + 7)
  while (monday.getUTCDay() !== 1) monday.setUTCDate(monday.getUTCDate() + 1)
  const date = monday.toISOString().slice(0, 10)
  const endpoint = origin + '/api/bookings'

  async function create(client, room, startTime, title) {
    const response = await client.visit(endpoint, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId: room, date, startTime, durationMinutes: 30, ...(title === undefined ? {} : { title }) }),
    })
    assert.equal(response.status, 201)
    return response.json()
  }
  async function list(client) {
    const response = await client.visit(endpoint)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return response.json()
  }
  const cancel = (client, id, requestOrigin = origin, options = {}) => client.visit(endpoint + '/' + id, {
    method: 'DELETE', ...options, headers: { Origin: requestOrigin, ...options.headers },
  })
  async function error(response, status, code) {
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const body = await response.json()
    assert.deepEqual(Object.keys(body).sort(), ['code', 'message'])
    assert.equal(body.code, code)
    return body
  }
  const ownLate = await create(first, roomId, '11:00', 'Private management meeting')
  const ownEarly = await create(first, otherRoomId, '09:00')
  const other = await create(second, roomId, '10:00', 'Other employee meeting')
  const pastId = randomUUID(), canceledId = randomUUID()
  await admin.query(`
    WITH clock AS (SELECT clock_timestamp() - interval '1 minute' AS past)
    INSERT INTO bookings (id, room_id, employee_id, starts_at, ends_at, title, canceled_at)
    SELECT $1::uuid, $3::text, $4::uuid, past, past + interval '30 minutes', 'Elapsed booking', NULL::timestamptz FROM clock
    UNION ALL
    SELECT $2::uuid, $3::text, $4::uuid, ($5::date + time '17:00') AT TIME ZONE 'America/La_Paz',
           ($5::date + time '17:30') AT TIME ZONE 'America/La_Paz', 'Canceled booking', clock_timestamp()
  `, [pastId, canceledId, roomId, firstEmployee, date])

  const firstList = await list(first)
  const ownFixtures = firstList.filter(booking => [roomId, otherRoomId].includes(booking.roomId))
  assert.deepEqual(ownFixtures, [
    { ...ownEarly, roomName: 'Second management room' },
    { ...ownLate, roomName: 'Management room' },
  ])
  assert.ok(!firstList.some(booking => [other.id, pastId, canceledId].includes(booking.id)))
  const secondList = await list(second)
  assert.deepEqual(secondList.filter(booking => booking.roomId === roomId), [{ ...other, roomName: 'Management room' }])
  assert.ok(!secondList.some(booking => [ownEarly.id, ownLate.id, pastId, canceledId].includes(booking.id)))
  assert.ok(!JSON.stringify(firstList).includes(secondEmployee))

  await error(await browser().visit(endpoint), 401, 'AUTHENTICATION_REQUIRED')
  await error(await cancel(browser(), ownLate.id), 401, 'AUTHENTICATION_REQUIRED')
  await error(await first.visit(endpoint + '?employeeId=' + secondEmployee), 400, 'INVALID_BOOKING')
  await error(await cancel(first, 'invalid-id'), 400, 'INVALID_BOOKING')
  await error(await cancel(first, '%FF'), 400, 'INVALID_BOOKING')
  await error(await cancel(first, '%FF', 'http://other.example.test'), 403, 'INVALID_ORIGIN')
  await error(await cancel(first, ownLate.id, 'http://other.example.test'), 403, 'INVALID_ORIGIN')
  await error(await first.visit(endpoint + '/' + ownLate.id, { method: 'DELETE' }), 403, 'INVALID_ORIGIN')
  await error(await cancel(first, ownLate.id + '?employeeId=' + secondEmployee), 400, 'INVALID_BOOKING')
  for (const body of ['{}', '{"broken"', 'arbitrary text']) {
    await error(await cancel(first, ownLate.id, origin, { headers: { 'Content-Type': 'application/json' }, body }), 400, 'INVALID_BOOKING')
  }
  const missing = await error(await cancel(first, randomUUID()), 404, 'BOOKING_NOT_FOUND')
  for (const foreignId of [ownLate.id, pastId, canceledId]) {
    assert.deepEqual(await error(await cancel(second, foreignId), 404, 'BOOKING_NOT_FOUND'), missing)
  }
  assert.deepEqual(await error(await cancel(first, other.id), 404, 'BOOKING_NOT_FOUND'), missing)
  await error(await cancel(first, pastId), 409, 'BOOKING_STARTED')
  assert.equal((await admin.query('SELECT canceled_at FROM bookings WHERE id = $1', [pastId])).rows[0].canceled_at, null)
  assert.equal((await admin.query('SELECT canceled_at FROM bookings WHERE id = $1', [ownLate.id])).rows[0].canceled_at, null)

  const repeated = await Promise.all([cancel(first, ownLate.id), cancel(first, ownLate.id)])
  for (const response of repeated) {
    assert.equal(response.status, 204)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(await response.text(), '')
  }
  assert.equal((await cancel(first, canceledId)).status, 204)
  const { rows: [saved] } = await admin.query('SELECT canceled_at, starts_at FROM bookings WHERE id = $1', [ownLate.id])
  assert.ok(saved.canceled_at instanceof Date && saved.canceled_at < saved.starts_at)
  assert.ok(!(await list(first)).some(booking => booking.id === ownLate.id))
  assert.deepEqual(await error(await cancel(second, ownLate.id), 404, 'BOOKING_NOT_FOUND'), missing)

  const availabilityUrl = `${origin}/api/rooms/${roomId}/availability?date=${date}`
  let schedule = await (await second.visit(availabilityUrl)).json()
  assert.equal(schedule.slots.find(slot => slot.startTime === '11:00').status, 'available')
  const replacement = await create(second, roomId, '11:00')
  assert.notEqual(replacement.id, ownLate.id)
  schedule = await (await first.visit(availabilityUrl)).json()
  assert.equal(schedule.slots.find(slot => slot.startTime === '11:00').status, 'occupied')

  const runtime = new pg.Client({
    host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432), database: 'room_booking',
    user: 'room_booking_app', password: process.env.APP_DB_PASSWORD ?? 'room_booking_app_dev',
  })
  await runtime.connect()
  try {
    await assert.rejects(runtime.query('SELECT title FROM bookings'), { code: '42501' })
    await assert.rejects(runtime.query('SELECT employee_id FROM bookings'), { code: '42501' })
    await assert.rejects(runtime.query('UPDATE bookings SET canceled_at = NULL WHERE id = $1', [ownLate.id]), { code: '42501' })
    await assert.rejects(runtime.query('DELETE FROM bookings WHERE id = $1', [ownLate.id]), { code: '42501' })
    const { rows } = await runtime.query(`SELECT
      has_function_privilege(current_user, 'public.employee_upcoming_bookings(uuid)', 'EXECUTE') AS list_allowed,
      has_function_privilege(current_user, 'public.cancel_employee_booking(uuid,uuid)', 'EXECUTE') AS cancel_allowed`)
    assert.deepEqual(rows, [{ list_allowed: true, cancel_allowed: true }])
  } finally {
    await runtime.end()
  }
  const { rows } = await admin.query(`
    SELECT p.proname, p.prosecdef, p.proconfig,
           NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_revoked
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('employee_upcoming_bookings', 'cancel_employee_booking')
    ORDER BY p.proname
  `)
  assert.equal(rows.length, 2)
  assert.ok(rows.every(row => row.prosecdef && row.public_revoked && row.proconfig.includes('search_path=pg_catalog, pg_temp')))
  await signOut(first)
  await error(await first.visit(endpoint), 401, 'AUTHENTICATION_REQUIRED')
  await error(await cancel(first, ownEarly.id), 401, 'AUTHENTICATION_REQUIRED')
  await signOut(second)
})

test('the notification inbox is private, persistent and updated exactly once per successful booking action', async t => {
  const first = browser(), second = browser()
  const firstEmployee = await signIn(first, ...accounts[0])
  const secondEmployee = await signIn(second, ...accounts[1])
  const admin = new pg.Client({
    host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432), database: 'room_booking',
    user: 'room_booking', password: process.env.POSTGRES_PASSWORD ?? 'room_booking_dev',
  })
  await admin.connect()
  const roomId = `notifications-test-${randomUUID()}`
  t.after(async () => {
    try {
      await admin.query('DELETE FROM bookings WHERE room_id = $1', [roomId])
      await admin.query('DELETE FROM rooms WHERE id = $1', [roomId])
    } finally {
      await admin.end()
    }
  })
  await admin.query("INSERT INTO rooms (id, name) VALUES ($1, 'Notifications room')", [roomId])
  const monday = new Date()
  monday.setUTCDate(monday.getUTCDate() + 7)
  while (monday.getUTCDay() !== 1) monday.setUTCDate(monday.getUTCDate() + 1)
  const date = monday.toISOString().slice(0, 10)
  const bookingEndpoint = origin + '/api/bookings'
  const endpoint = origin + '/api/notifications'
  const create = (client, startTime) => client.visit(bookingEndpoint, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomId, date, startTime, durationMinutes: 30, title: 'A private title' }),
  })
  const cancel = (client, id) => client.visit(bookingEndpoint + '/' + id, {
    method: 'DELETE', headers: { Origin: origin },
  })
  const mark = (client, path, requestOrigin = origin, options = {}) => client.visit(endpoint + path, {
    method: 'PATCH', ...options, headers: { Origin: requestOrigin, ...options.headers },
  })
  async function list(client) {
    const response = await client.visit(endpoint)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const result = await response.json()
    assert.equal(result.unreadCount, result.items.filter(item => item.readAt === null).length)
    return result
  }
  async function error(response, status, code) {
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const body = await response.json()
    assert.deepEqual(Object.keys(body).sort(), ['code', 'message'])
    assert.equal(body.code, code)
    return body
  }
  async function noContent(response) {
    assert.equal(response.status, 204)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(await response.text(), '')
  }

  const firstBefore = await list(first), secondBefore = await list(second)
  const created = await create(first, '10:00')
  assert.equal(created.status, 201)
  const ownBooking = await created.json()
  const foreign = await create(second, '11:00')
  assert.equal(foreign.status, 201)
  const otherBooking = await foreign.json()

  await error(await create(second, '10:00'), 409, 'BOOKING_CONFLICT')
  let own = await list(first), other = await list(second)
  const ownEvent = own.items.find(item => item.bookingId === ownBooking.id)
  const otherEvent = other.items.find(item => item.bookingId === otherBooking.id)
  assert.deepEqual(ownEvent, {
    id: ownEvent.id, bookingId: ownBooking.id, type: 'BOOKING_CONFIRMED',
    createdAt: ownEvent.createdAt, readAt: null, roomName: 'Notifications room',
    date, startTime: '10:00', endTime: '10:30',
  })
  assert.equal(own.unreadCount, firstBefore.unreadCount + 1)
  assert.equal(other.unreadCount, secondBefore.unreadCount + 1)
  assert.ok(!own.items.some(item => item.bookingId === otherBooking.id))
  assert.ok(!other.items.some(item => item.bookingId === ownBooking.id))
  assert.ok(!JSON.stringify(ownEvent).includes('A private title'))
  assert.ok(!JSON.stringify(own).includes(secondEmployee))
  assert.ok(!JSON.stringify(other).includes(firstEmployee))

  const path = '/' + ownEvent.id + '/read'
  const otherPath = '/' + otherEvent.id + '/read'
  await error(await browser().visit(endpoint), 401, 'AUTHENTICATION_REQUIRED')
  await error(await mark(browser(), path), 401, 'AUTHENTICATION_REQUIRED')
  await error(await mark(browser(), '/read-all'), 401, 'AUTHENTICATION_REQUIRED')
  await error(await first.visit(endpoint + '?employeeId=' + secondEmployee), 400, 'INVALID_NOTIFICATION')
  await error(await mark(first, '/invalid/read'), 400, 'INVALID_NOTIFICATION')
  await error(await mark(first, '/%FF/read'), 400, 'INVALID_NOTIFICATION')
  await error(await mark(first, path, 'http://other.example.test'), 403, 'INVALID_ORIGIN')
  await error(await first.visit(endpoint + '/read-all', { method: 'PATCH' }), 403, 'INVALID_ORIGIN')
  await error(await mark(first, '/read-all?employeeId=' + secondEmployee), 400, 'INVALID_NOTIFICATION')
  for (const body of ['{}', '{"broken"']) {
    await error(await mark(first, path, origin, { headers: { 'Content-Type': 'application/json' }, body }), 400, 'INVALID_NOTIFICATION')
  }
  const missing = await error(await mark(first, '/' + randomUUID() + '/read'), 404, 'NOTIFICATION_NOT_FOUND')
  assert.deepEqual(await error(await mark(first, otherPath), 404, 'NOTIFICATION_NOT_FOUND'), missing)
  assert.deepEqual(await error(await mark(second, path), 404, 'NOTIFICATION_NOT_FOUND'), missing)

  await noContent(await mark(first, path))
  const readAt = (await list(first)).items.find(item => item.id === ownEvent.id).readAt
  assert.ok(readAt)
  await Promise.all([mark(first, path), mark(first, path)]).then(responses => Promise.all(responses.map(noContent)))
  assert.equal((await list(first)).items.find(item => item.id === ownEvent.id).readAt, readAt)
  assert.equal((await list(second)).items.find(item => item.id === otherEvent.id).readAt, null)

  await error(await cancel(second, ownBooking.id), 404, 'BOOKING_NOT_FOUND')
  await Promise.all([cancel(first, ownBooking.id), cancel(first, ownBooking.id)]).then(responses => Promise.all(responses.map(noContent)))
  own = await list(first)
  const ownEvents = own.items.filter(item => item.bookingId === ownBooking.id)
  assert.deepEqual(ownEvents.map(item => item.type), ['BOOKING_CANCELED', 'BOOKING_CONFIRMED'])
  assert.equal(ownEvents[0].readAt, null)
  assert.equal(ownEvents[1].readAt, readAt)
  assert.equal(own.unreadCount, firstBefore.unreadCount + 1)
  assert.equal((await list(second)).unreadCount, secondBefore.unreadCount + 1)

  // Avoid marking pre-existing unread records when a developer runs this suite on a populated volume.
  if (firstBefore.unreadCount === 0) {
    await noContent(await mark(first, '/read-all'))
    const afterAll = await list(first)
    assert.equal(afterAll.unreadCount, 0)
    assert.ok(afterAll.items.every(item => item.readAt))
    await noContent(await mark(first, '/read-all'))
    assert.deepEqual(await list(first), afterAll)
  } else {
    t.diagnostic('Bulk marking is exercised on a fresh test volume; preserving existing unread records in this environment.')
    await noContent(await mark(first, '/' + ownEvents[0].id + '/read'))
  }
  assert.equal((await list(second)).items.find(item => item.id === otherEvent.id).readAt, null)

  const runtime = new pg.Client({
    host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432), database: 'room_booking',
    user: 'room_booking_app', password: process.env.APP_DB_PASSWORD ?? 'room_booking_app_dev',
  })
  await runtime.connect()
  try {
    await assert.rejects(runtime.query('SELECT * FROM notifications'), { code: '42501' })
    await assert.rejects(runtime.query('UPDATE notifications SET read_at = now()'), { code: '42501' })
    await assert.rejects(runtime.query('DELETE FROM notifications'), { code: '42501' })
    await assert.rejects(runtime.query("INSERT INTO notifications (booking_id,event_type) VALUES ($1,'BOOKING_CONFIRMED')", [ownBooking.id]), { code: '42501' })
    const { rows: [privileges] } = await runtime.query(`SELECT
      has_function_privilege(current_user, 'public.employee_notifications(uuid)', 'EXECUTE') AS list_allowed,
      has_function_privilege(current_user, 'public.read_employee_notification(uuid,uuid)', 'EXECUTE') AS read_allowed,
      has_function_privilege(current_user, 'public.read_all_employee_notifications(uuid)', 'EXECUTE') AS all_allowed,
      has_function_privilege(current_user, 'public.record_booking_notification()', 'EXECUTE') AS trigger_allowed`)
    assert.deepEqual(privileges, { list_allowed: true, read_allowed: true, all_allowed: true, trigger_allowed: false })
  } finally {
    await runtime.end()
  }
  const { rows } = await admin.query(`
    SELECT p.prosecdef, p.proconfig,
           NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_revoked
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN
      ('employee_notifications','read_employee_notification','read_all_employee_notifications','record_booking_notification')`)
  assert.equal(rows.length, 4)
  assert.ok(rows.every(row => row.prosecdef && row.public_revoked && row.proconfig.includes('search_path=pg_catalog, pg_temp')))
  const persisted = await list(first)
  await signOut(first)
  await error(await first.visit(endpoint), 401, 'AUTHENTICATION_REQUIRED')
  await signIn(first, ...accounts[0])
  assert.deepEqual(await list(first), persisted)
  await signOut(first)
  await signOut(second)
})
