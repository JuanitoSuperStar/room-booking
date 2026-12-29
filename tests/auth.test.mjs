import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { test } from 'node:test'
import { deleteFixtureRooms, deleteFixtureSeries } from './room-fixtures.mjs'
import pg from 'pg'
import { keycloakLoginAction } from './keycloak-login-form.mjs'

import { request, browser, redirect, me, startLogin, submit, signIn, signInAdministrator, assertProfile,
  origin, keycloak, issuer, cookieName } from './directory-browser.mjs'

const adminAccess = `${origin}/api/admin/access`
const accounts = [
  ['employee-one', process.env.KEYCLOAK_EMPLOYEE_ONE_PASSWORD ?? 'employee_one_dev'],
  ['employee-two', process.env.KEYCLOAK_EMPLOYEE_TWO_PASSWORD ?? 'employee_two_dev'],
]

async function malformedRequest(client, url = adminAccess, body = '{') {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(url, {
      method: 'GET', headers: {
        Cookie: `${cookieName}=${client.cookie(cookieName)}`,
        'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)),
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
    outgoing.end(body)
  })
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
  assert.deepEqual(await malformedRequest(client), {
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
  if (process.env.KEYCLOAK_DIRECTORY_ENABLED === 'false') {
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
  assert.deepEqual(await malformedRequest(client), {
    status: 400, cache: 'no-store', body: { code: 'INVALID_REQUEST', message: 'The administration request is invalid.' },
  })
  await signOut(client)
})

test('reporting requires a current explicit administrator grant and returns aggregate data only', async t => {
  const user = await disposableUser(t, ['employee', 'administrator'])
  const admin = browser(), employee = browser()
  const profile = await signInAdministrator(admin, user.username, user.password, 'Report fixture')
  const employeeId = await signIn(employee, ...accounts[0])
  const db = new pg.Client({
    host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432), database: 'room_booking',
    user: 'room_booking', password: process.env.POSTGRES_PASSWORD ?? 'room_booking_dev',
  })
  await db.connect()
  const roomId = 'test-' + randomUUID()
  t.after(async () => {
    try {
      await db.query('DELETE FROM bookings WHERE room_id=$1', [roomId])
      await deleteFixtureRooms(db, [roomId])
    } finally { await db.end() }
  })
  await db.query("INSERT INTO rooms(id,name) VALUES ($1,'Original label')", [roomId])
  await db.query(`INSERT INTO room_closures(room_id,date,start_minute,end_minute,kind,reason)
    VALUES ($1,'2030-01-07',720,840,'maintenance','Private closure reason')`, [roomId])
  await db.query("UPDATE rooms SET name='Renamed room',version=version+1 WHERE id=$1", [roomId])
  const reserve = async (start, end) => {
    const { rows: [booking] } = await db.query(`INSERT INTO bookings(room_id,employee_id,starts_at,ends_at,title)
      VALUES ($1,$2,$3,$4,'Private report fixture') RETURNING id`, [roomId, employeeId,
      '2030-01-07T' + start + ':00-04:00', '2030-01-07T' + end + ':00-04:00'])
    return booking.id
  }
  const bookingId = await reserve('08:00', '09:00')
  const { rows: [actor] } = await db.query('SELECT access_generation FROM employees WHERE id=$1', [profile.employeeId])
  const grant = enabled => db.query('CALL public.set_report_access($1,$2,$3)', [profile.employeeId, actor.access_generation, enabled])
  const url = origin + '/api/admin/reports/utilization?from=2030-01-07&to=2030-01-07&roomId=' + roomId
  async function check(client, status, path = url) {
    const response = await client.visit(path)
    assert.equal(response.status, status, path)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return response.json()
  }
  await check(browser(), 401)
  await check(employee, 403)
  await check(admin, 403)
  await grant(true)
  const expected = { ...profile, permissions: [...profile.permissions, 'reports:read'] }
  assert.deepEqual(await (await me(admin)).json(), expected)
  assert.deepEqual(await (await admin.visit(adminAccess)).json(), expected)
  await check(employee, 403)
  const report = await check(admin, 200)
  assert.deepEqual(Object.keys(report).sort(), ['expiresAt', 'from', 'hours', 'observedAt', 'reportId', 'rooms', 'scope', 'to', 'total', 'weekdays'])
  assert.equal(report.rooms.length, 1)
  assert.equal(report.rooms[0].id, roomId)
  assert.equal(report.rooms[0].name, 'Renamed room')
  assert.deepEqual(report.total.future, { openMinutes: 480, reservedMinutes: 60, retainedMinutes: 0, utilization: 0.125, missing: [] })
  await reserve('09:00', '10:00')
  assert.equal((await check(admin, 200)).total.future.reservedMinutes, 120)
  assert.deepEqual(Object.keys(report.rooms[0]).sort(), ['cancellations', 'elapsed', 'future', 'id', 'name'])
  for (const bucket of [report.total.elapsed, report.total.future, report.rooms[0].elapsed, report.rooms[0].future]) {
    assert.deepEqual(Object.keys(bucket).sort(), ['missing', 'openMinutes', 'reservedMinutes', 'retainedMinutes', 'utilization'])
  }
  const csvUrl = origin + '/api/admin/reports/utilization.csv?reportId=' + report.reportId
  const csv = await admin.visit(csvUrl)
  assert.equal(csv.status, 200)
  assert.equal(csv.headers.get('cache-control'), 'no-store')
  assert.match(csv.headers.get('content-type'), /^text\/csv/)
  assert.match(csv.headers.get('content-disposition'), /^attachment;/)
  const contents = await csv.text()
  assert.ok(contents.includes(report.observedAt))
  assert.ok(contents.includes(report.rooms[0].name))
  assert.ok(contents.includes('"480.00","60.00","0.00","12.50"'))
  assert.ok(!contents.includes('"480.00","120.00"'))
  for (const privateValue of [profile.employeeId, employeeId, bookingId, 'Private report fixture', 'Private closure reason', 'Original label']) {
    assert.ok(!contents.includes(privateValue))
    assert.ok(!JSON.stringify(report).includes(privateValue))
  }
  const unknown = csvUrl.replace(report.reportId, randomUUID())
  await check(admin, 410, unknown)
  await check(employee, 403, unknown)
  await check(browser(), 401, csvUrl)
  await check(admin, 400, url + '&roomId=' + roomId)
  await check(admin, 400, url + '&roomId=unknown-room')
  await grant(false)
  await check(admin, 403, csvUrl)
  await check(admin, 403, unknown)
  await check(admin, 403)
  assert.deepEqual(await (await me(admin)).json(), profile)
  await signOut(admin)
  await signOut(employee)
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
  const catalog = await list.json()
  const demoIds = ['room-andes', 'room-sajama', 'room-tunari']
  assert.deepEqual(catalog.filter(room => demoIds.includes(room.id)), [
    { id: 'room-andes', name: 'Andes', location: null, capacity: null, amenities: [] },
    { id: 'room-sajama', name: 'Sajama', location: null, capacity: null, amenities: [] },
    { id: 'room-tunari', name: 'Tunari', location: null, capacity: null, amenities: [] },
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
      await deleteFixtureRooms(database, [room, otherRoom])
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
    assert.deepEqual(await response.json(), { code: 'INVALID_ROOM_QUERY', message: 'Room filters or date are invalid.' })
  }
  const missingDate = await client.visit(`${origin}/api/rooms/${room}/availability`)
  assert.equal(missingDate.status, 400)
  const missingRoom = await client.visit(path('missing-room', weekend))
  assert.equal(missingRoom.status, 404)
  assert.equal(missingRoom.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await missingRoom.json(), { code: 'ROOM_NOT_FOUND', message: 'Room not found.' })

  const response = await client.visit(path(room, day))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const schedule = await response.json()
  assert.deepEqual(Object.keys(schedule).sort(), ['date', 'openWindows', 'openingHours', 'roomId', 'slots', 'timeZone'])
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
  assert.deepEqual(closed, { roomId: room, date: weekend, timeZone: 'America/La_Paz', openingHours: null, openWindows: [], slots: [] })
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
      await deleteFixtureRooms(admin, [roomId, otherRoomId])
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
    { ...input, roomId: '' }, { ...input, date: '2030-02-30' }, { ...input, date: '2020-01-06' },
    { ...input, startTime: '10:15' }, { ...input, startTime: '10:00\n' },
    { ...input, durationMinutes: 45 }, { ...input, durationMinutes: '60' },
  ]) {
    const invalidResponse = await post(first, invalid)
    assert.equal(invalidResponse.status, 400, `Invalid input should be rejected: ${JSON.stringify(invalid)}`)
    await assertError(invalidResponse, 400, 'INVALID_BOOKING')
  }
  for (const closed of [{ date: weekend }, { startTime: '07:30' }, { startTime: '18:00' }, { startTime: '17:30' }]) {
    await assertError(await post(first, { ...input, ...closed }), 409, 'ROOM_CLOSED')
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
      await admin.query('DELETE FROM domain_commands WHERE target_id IN (SELECT id::text FROM bookings WHERE room_id IN ($1,$2))', [roomId, otherRoomId])
      await admin.query('DELETE FROM bookings WHERE room_id IN ($1, $2)', [roomId, otherRoomId])
      await deleteFixtureRooms(admin, [roomId, otherRoomId])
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

  const history = endpoint + '/history'
  for (const url of [history, history + '/rooms', endpoint + '/' + ownLate.id]) {
    for (const body of ['{', ' '.repeat(102401)]) {
      for (const [client, status, code] of [[browser(), 401, 'AUTHENTICATION_REQUIRED'], [first, 400, 'INVALID_BOOKING']]) {
        const result = await malformedRequest(client, url, body)
        assert.equal(result.status, status)
        assert.equal(result.cache, 'no-store')
        assert.equal(result.body.code, code)
      }
    }
  }
  for (const [client, status] of [[browser(), 401], [first, 400]]) {
    const response = await client.visit(endpoint + '/%ff', { method: 'HEAD' })
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
  }
  await error(await browser().visit(history), 401, 'AUTHENTICATION_REQUIRED')
  for (const query of ['page=0', 'pageSize=101', 'status=bad', 'page=1&page=2', 'from=2030-02-30', 'to=2020-01-01&from=2021-01-01', 'employeeId=x']) {
    await error(await first.visit(history + '?' + query), 400, 'INVALID_BOOKING')
  }
  const page = await (await first.visit(history + '?roomId=' + roomId + '&pageSize=1')).json()
  assert.equal(page.total, 3)
  assert.equal(page.items[0].id, canceledId)
  assert.equal(page.items[0].status, 'canceled')
  assert.deepEqual(page.items[0].allowedActions, [])
  const upcoming = await (await first.visit(history + '?roomId=' + roomId + '&status=upcoming&from=' + date + '&to=' + date)).json()
  assert.deepEqual(upcoming.items.map(item => item.id), [ownLate.id])
  assert.deepEqual(upcoming.items[0].allowedActions, ['cancel', 'reschedule'])
  const detail = await (await first.visit(endpoint + '/' + pastId)).json()
  assert.equal(detail.status, 'in_progress')
  assert.equal(detail.events[0].current.roomName, 'Management room')
  assert.ok(!JSON.stringify(detail).includes(firstEmployee))
  const foreign = await error(await second.visit(endpoint + '/' + ownLate.id), 404, 'BOOKING_NOT_FOUND')
  assert.deepEqual(await error(await second.visit(endpoint + '/' + randomUUID()), 404, 'BOOKING_NOT_FOUND'), foreign)
  const calendar = id => endpoint + '/' + id + '/calendar.ics'
  await error(await browser().visit(calendar(ownLate.id)), 401, 'AUTHENTICATION_REQUIRED')
  await error(await browser().visit(calendar('%ff')), 401, 'AUTHENTICATION_REQUIRED')
  await error(await first.visit(calendar('%ff')), 400, 'INVALID_BOOKING')
  const canceledExport = await first.visit(calendar(canceledId))
  assert.equal(canceledExport.headers.get('content-disposition'), null)
  assert.match(canceledExport.headers.get('content-type'), /^application\/json/)
  await error(canceledExport, 409, 'ACTION_UNAVAILABLE')
  assert.deepEqual(await error(await second.visit(calendar(ownLate.id)), 404, 'BOOKING_NOT_FOUND'), foreign)
  await error(await first.visit(calendar(randomUUID())), 404, 'BOOKING_NOT_FOUND')
  for (const query of ['?includeTitle=false', '?includeTitle=true&includeTitle=true', '?title=true']) {
    await error(await first.visit(calendar(ownLate.id) + query), 400, 'INVALID_BOOKING')
  }
  const download = await first.visit(calendar(ownLate.id))
  assert.equal(download.status, 200)
  assert.equal(download.headers.get('cache-control'), 'private, no-store')
  assert.equal(download.headers.get('content-type'), 'text/calendar; charset=utf-8')
  assert.equal(download.headers.get('content-disposition'), 'attachment; filename="room-booking.ics"')
  const file = await download.text()
  assert.match(file, /SUMMARY:Room booking\r\n/)
  assert.ok(!file.includes(firstEmployee) && !file.includes(ownLate.title))
  const titled = await first.visit(calendar(ownLate.id) + '?includeTitle=true')
  assert.match(await titled.text(), /SUMMARY:Private management meeting\r\n/)
  const options = await (await second.visit(history + '/rooms')).json()
  assert.ok(options.some(room => room.id === roomId))
  assert.ok(!options.some(room => room.id === otherRoomId))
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

  const movable = await create(first, roomId, '14:00', 'Private reschedule')
  const move = (client, patch = {}, key = randomUUID(), id = movable.id) => client.visit(endpoint + '/' + id + '/reschedule', {
    method: 'PUT', headers: { Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ version: 1, roomId, date, startTime: '14:00', durationMinutes: 60, ...patch }),
  })
  await error(await move(browser()), 401, 'AUTHENTICATION_REQUIRED')
  await error(await move(second), 404, 'BOOKING_NOT_FOUND')
  await error(await move(first, { title: 'Changed' }), 400, 'INVALID_BOOKING')
  await error(await move(first, {}, 'bad-key'), 400, 'INVALID_BOOKING')
  await error(await move(first, { durationMinutes: 30 }), 400, 'INVALID_BOOKING')
  await error(await move(first, { startTime: '07:30' }), 409, 'ROOM_CLOSED')
  await error(await move(first, { startTime: '11:00' }), 409, 'BOOKING_CONFLICT')
  await error(await move(first, {}, randomUUID(), pastId), 409, 'BOOKING_STARTED')
  await error(await move(first, { version: 2 }, randomUUID(), canceledId), 409, 'ACTION_UNAVAILABLE')
  assert.equal((await list(first)).find(b => b.id === movable.id).endTime, '14:30')
  const key = randomUUID()
  const firstMove = await move(first, {}, key)
  assert.equal(firstMove.status, 200)
  const moved = await firstMove.json()
  assert.equal(moved.version, 2)
  assert.equal(moved.title, movable.title)
  assert.equal(moved.endTime, '15:00')
  await error(await move(first, { startTime: '15:00' }, key), 409, 'IDEMPOTENCY_CONFLICT')
  await error(await move(first), 409, 'STALE_BOOKING')
  const updates = await Promise.all(['15:00', '16:00'].map(startTime => move(first, { version: 2, startTime, roomId: otherRoomId })))
  assert.deepEqual(updates.map(response => response.status).sort(), [200, 409])
  assert.equal((await updates.find(response => response.status === 409).json()).code, 'STALE_BOOKING')
  assert.deepEqual(await (await move(first, {}, key)).json(), moved)
  const details = await (await first.visit(endpoint + '/' + movable.id)).json()
  assert.equal(details.version, 3)
  assert.deepEqual(details.events.map(event => event.type), ['BOOKING_CONFIRMED', 'BOOKING_RESCHEDULED', 'BOOKING_RESCHEDULED'])
  assert.equal(details.events[2].previous.endTime, '15:00')
  assert.equal(details.events[2].current.roomId, otherRoomId)
  const inbox = await (await first.visit(origin + '/api/notifications')).json()
  const changes = inbox.items.filter(item => item.bookingId === movable.id)
  assert.equal(changes.length, 3)
  assert.equal(changes[0].previous.endTime, '15:00')
  assert.equal(changes[1].previous.endTime, '14:30')
  assert.equal(changes[2].endTime, '14:30')
  assert.ok(!JSON.stringify(changes).includes(movable.title))
  const receipts = await admin.query('SELECT receipt FROM domain_commands WHERE target_id=$1', [movable.id])
  assert.equal(receipts.rowCount, 2)
  assert.ok(receipts.rows.every(row => !Object.hasOwn(row.receipt, 'title')))

  const runtime = new pg.Client({
    host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432), database: 'room_booking',
    user: 'room_booking_app', password: process.env.APP_DB_PASSWORD ?? 'room_booking_app_dev',
  })
  await runtime.connect()
  try {
    await assert.rejects(runtime.query('SELECT title FROM bookings'), { code: '42501' })
    await assert.rejects(runtime.query('SELECT * FROM booking_events'), { code: '42501' })
    await assert.rejects(runtime.query('SELECT public.booking_history_rows($1,now())', [firstEmployee]), { code: '42501' })
    await assert.rejects(runtime.query('SELECT employee_id FROM bookings'), { code: '42501' })
    await assert.rejects(runtime.query('UPDATE bookings SET canceled_at = NULL WHERE id = $1', [ownLate.id]), { code: '42501' })
    await assert.rejects(runtime.query('DELETE FROM bookings WHERE id = $1', [ownLate.id]), { code: '42501' })
    const { rows } = await runtime.query(`SELECT
      has_function_privilege(current_user, 'public.employee_upcoming_bookings(uuid)', 'EXECUTE') AS list_allowed,
      has_function_privilege(current_user, 'public.cancel_employee_booking(jsonb,uuid)', 'EXECUTE') AS cancel_allowed`)
    assert.deepEqual(rows, [{ list_allowed: true, cancel_allowed: true }])
    assert.equal((await runtime.query("SELECT to_regprocedure('public.cancel_employee_booking(uuid,uuid)') AS legacy")).rows[0].legacy, null)
    await assert.rejects(runtime.query("INSERT INTO bookings(room_id,employee_id,starts_at,ends_at) VALUES ($1,$2,now(),now()+interval '30 minutes')", [roomId, firstEmployee.employeeId]), { code: '42501' })
  } finally {
    await runtime.end()
  }
  const { rows } = await admin.query(`
    SELECT p.proname, p.prosecdef, p.proconfig,
           NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_revoked
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('employee_upcoming_bookings', 'cancel_employee_booking',
      'employee_booking_history', 'employee_history_rooms', 'employee_booking_detail', 'reschedule_employee_booking')
    ORDER BY p.proname
  `)
  assert.equal(rows.length, 6)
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
      await deleteFixtureRooms(admin, [roomId])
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
    createdAt: ownEvent.createdAt, readAt: null, roomId, roomLocation: null, roomName: 'Notifications room',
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

test('room management binds impact to the actor, room and current reservations, preserving historical snapshots', async t => {
  const user = await disposableUser(t, ['employee', 'administrator'])
  const admin = browser(), employee = browser()
  const { employeeId: adminId } = await signInAdministrator(admin, user.username, user.password, 'Room fixture')
  const employeeId = await signIn(employee, ...accounts[0])
  const db = new pg.Client({
    host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432), database: 'room_booking',
    user: 'room_booking', password: process.env.POSTGRES_PASSWORD ?? 'room_booking_dev',
  })
  await db.connect()
  const name = 'Room ' + randomUUID()
  const root = origin + '/api/admin/rooms'
  let id
  t.after(async () => {
    try {
      await db.query('ROLLBACK')
      await db.query('DELETE FROM domain_audit WHERE actor_id=$1', [adminId])
      await db.query('DELETE FROM domain_commands WHERE actor_id=$1', [adminId])
      await db.query('DELETE FROM bookings WHERE room_id=$1', [id])
      await deleteFixtureRooms(db, [id])
    } finally { await db.end() }
  })
  async function call(client, url, status, code, options) {
    const response = await client.visit(url, options)
    assert.equal(response.status, status, url)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    if (status === 204) return
    const body = await response.json()
    if (code) assert.equal(body.code, code)
    return body
  }
  const write = (method, data, key = randomUUID()) => ({
    method, headers: { Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(data),
  })
  const create = { name, location: 'West 3', capacity: 12, amenities: ['wifi', 'display'] }
  const request = write('POST', create)
  await call(browser(), root, 401, 'AUTHENTICATION_REQUIRED', request)
  await call(employee, root, 403, 'ADMIN_REQUIRED')
  await call(employee, root + '/%ff', 403, 'ADMIN_REQUIRED')
  await call(employee, root, 403, 'ADMIN_REQUIRED', request)
  await call(admin, root, 403, 'INVALID_ORIGIN', { ...request, headers: { ...request.headers, Origin: 'https://invalid.example' } })
  await call(admin, root, 400, 'INVALID_REQUEST', write('POST', { ...create, active: true }))
  await call(admin, root, 400, 'INVALID_REQUEST', { ...request, body: '{"name":"A","name":"B"}' })
  await call(admin, root, 400, 'INVALID_REQUEST', write('POST', { ...create, amenities: ['wifi', 'wifi'] }))
  await call(admin, root + '?status=active&status=inactive', 400, 'INVALID_REQUEST')
  await call(employee, origin + '/api/rooms?minCapacity=0', 400, 'INVALID_ROOM_QUERY')
  const [response, replay] = await Promise.all([admin.visit(root, request), admin.visit(root, request)])
  assert.equal(response.status, 201)
  const room = await response.json()
  id = room.id
  assert.equal(replay.status, 201)
  assert.deepEqual(await replay.json(), room)
  assert.equal(response.headers.get('location'), '/api/admin/rooms/' + id)
  const url = root + '/' + id
  assert.deepEqual(room, { ...create, amenities: ['display','wifi'], id, version: 1, active: true })
  assert.deepEqual(await call(admin, root, 201, null, request), room)
  await call(admin, root, 409, 'IDEMPOTENCY_CONFLICT', write('POST', { ...create, capacity: 16 }, request.headers['Idempotency-Key']))
  const catalog = origin + '/api/rooms?q=' + encodeURIComponent(name.toLowerCase())
  const filtered = await call(employee, catalog + '&location=WEST&minCapacity=12&amenity=display&amenity=wifi', 200)
  assert.deepEqual(filtered, [{ ...create, amenities: ['display','wifi'], id }])
  assert.deepEqual(await call(employee, catalog + '&minCapacity=13', 200), [])
  assert.deepEqual(await call(employee, catalog + '&amenity=whiteboard', 200), [])
  assert.equal((await call(admin, root + '?q=' + encodeURIComponent(name) + '&pageSize=1&page=2', 200)).total, 1)
  const date = '2030-01-07'
  const slot = { roomId: id, date, startTime: '10:00', durationMinutes: 60, title: 'Private room test' }
  const book = data => write('POST', data)
  const preview = async version => {
    const options = write('POST', { version, command: 'status', change: { active: false, reason: 'Room repairs' } })
    delete options.headers['Idempotency-Key']
    return call(admin, url + '/impact', 200, null, options)
  }
  const disable = impact => write('PUT', { version: impact.version, active: false, reason: 'Room repairs', impactToken: impact.impactToken })
  const empty = await preview(1)
  assert.equal(empty.affectedCount, 0)
  const booking = await call(employee, origin + '/api/bookings', 201, null, book(slot))
  await call(admin, url + '/status', 409, 'IMPACT_CHANGED', disable(empty))
  const edit = write('PATCH', { version: 1, name: name + ' East', capacity: 14 })
  const edited = await call(admin, url, 200, null, edit)
  assert.equal(edited.version, 2)
  await call(admin, url, 409, 'STALE_ROOM', write('PATCH', { version: 1, name: 'Stale name' }))
  const impact = await preview(2)
  assert.deepEqual(impact.affectedRanges, [{ date, startTime: '10:00', endTime: '11:00' }])
  assert.equal(impact.affectedCount, 1)
  assert.equal(impact.impactToken.includes(booking.id), false)
  assert.equal((await call(admin, url, 200)).futureBookingCount, 1)
  await call(admin, url + '/status', 409, 'IMPACT_CHANGED', write('PUT', {
    version: 2, active: false, reason: 'Another reason', impactToken: impact.impactToken,
  }))
  const status = disable(impact)
  const inactive = await call(admin, url + '/status', 200, null, status)
  assert.equal(inactive.active, false)
  assert.deepEqual(await call(admin, url + '/status', 200, null, status), inactive)
  assert.deepEqual(await call(employee, catalog, 200), [])
  const availability = origin + '/api/rooms/' + id + '/availability?date=' + date
  await call(employee, availability, 404, 'ROOM_NOT_FOUND')
  await call(employee, origin + '/api/bookings', 409, 'ROOM_INACTIVE', book({ ...slot, startTime: '11:00' }))
  assert.equal((await call(employee, origin + '/api/bookings', 200)).find(b => b.id === booking.id).roomName, name)
  const inbox = () => call(employee, origin + '/api/notifications', 200)
  assert.equal((await inbox()).items.find(n => n.bookingId === booking.id).roomName, name)
  const enabled = await call(admin, url + '/status', 200, null, write('PUT', { version: 3, active: true, reason: 'Work complete' }))
  assert.equal(enabled.active, true)
  assert.equal((await call(employee, availability, 200)).slots.find(s => s.startTime === '10:00').status, 'occupied')
  await call(employee, origin + '/api/bookings/' + booking.id, 204, null, { method: 'DELETE', headers: { Origin: origin } })
  const events = (await inbox()).items.filter(n => n.bookingId === booking.id)
  assert.equal(events.length, 2)
  assert.ok(events.every(n => n.roomName === name))
  const race = await preview(4)
  const [reserve, deactivate] = await Promise.all([
    employee.visit(origin + '/api/bookings', book(slot)), admin.visit(url + '/status', disable(race)),
  ])
  assert.ok((reserve.status === 201 && deactivate.status === 409) || (reserve.status === 409 && deactivate.status === 200))
  if (reserve.status === 201) assert.equal((await deactivate.json()).code, 'IMPACT_CHANGED')
  else assert.equal((await reserve.json()).code, 'ROOM_INACTIVE')
  const audit = (await db.query('SELECT action,affected_count,reason FROM domain_audit WHERE actor_id=$1 ORDER BY created_at', [adminId])).rows
  assert.deepEqual(audit.slice(0,4).map(row => row.action), ['create','edit','deactivate','activate'])
  assert.equal(audit[2].affected_count, 1)
  assert.equal(audit[2].reason, 'Room repairs')
  assert.equal(audit.length, deactivate.status === 200 ? 5 : 4)
  const runtime = new pg.Client({ host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432), database: 'room_booking',
    user: 'room_booking_app', password: process.env.APP_DB_PASSWORD ?? 'room_booking_app_dev' })
  await runtime.connect()
  try {
    for (const sql of ['UPDATE rooms SET active=false', 'DELETE FROM rooms', 'SELECT id FROM bookings', 'SELECT * FROM domain_commands',
      'SELECT * FROM room_closures','SELECT * FROM room_weekly_windows',
      "SELECT public.room_day_policy('room-andes',current_date)", 'SELECT * FROM domain_audit','SELECT * FROM booking_events', "SELECT public.room_impact_data('room-andes',now())"]) {
      await assert.rejects(runtime.query(sql), { code: '42501' })
    }
  } finally { await runtime.end() }
  await db.query('BEGIN')
  await db.query('SELECT id FROM rooms WHERE id=$1 FOR UPDATE', [id])
  const held = write('PATCH', { version: deactivate.status === 200 ? 5 : 4, capacity: 16 })
  await call(admin, url, 503, 'TEMPORARILY_UNAVAILABLE', held)
  await db.query('ROLLBACK')
  assert.equal((await call(admin, url, 200, null, held)).capacity, 16)
  const range = url + '/schedule?from=2030-01-07&to=2030-01-13'
  const closures = url + '/closures'
  const dayAvailability = day => origin + '/api/rooms/' + id + '/availability?date=' + day
  const read = () => call(admin, range, 200)
  await call(employee, range, 403, 'ADMIN_REQUIRED')
  await call(admin, range + '&to=2030-01-13', 400, 'INVALID_REQUEST')
  await call(admin, url + '/schedule?from=2030-01-01&to=2031-01-02', 400, 'INVALID_REQUEST')
  const initial = await read()
  assert.equal(initial.weekly.length, 7)
  assert.deepEqual(initial.weekly[5].windows, [])
  const scheduleImpact = (version, command, change, status = 200, code) => {
    const options = write('POST', { version, command, change })
    delete options.headers['Idempotency-Key']
    return call(admin, url + '/impact', status, code, options)
  }
  const confirm = (method, impact, change) => write(method, { version: impact.version, ...change, impactToken: impact.impactToken })
  if (deactivate.status === 200) {
    await call(admin, url + '/status', 200, null, write('PUT', { version: initial.version, active: true, reason: 'Repairs completed' }))
  }
  const { version } = await read()
  const saturday = '2030-01-12'
  const weekly = initial.weekly.map(day => ({ ...day, windows: day.weekday !== 6 ? day.windows : [
    { startTime: '23:00', endTime: '24:00' }, { startTime: '00:00', endTime: '00:30' }, { startTime: '00:30', endTime: '01:00' },
  ] }))
  const hours = { weekly, reason: 'Weekend support' }
  for (const bad of [weekly.slice(1), [...weekly.slice(1), weekly[1]], weekly.map(day => ({ ...day, windows: [
    { startTime: '08:00', endTime: '09:00' }, { startTime: '08:30', endTime: '10:00' },
  ] }))]) await scheduleImpact(version, 'weekly', { ...hours, weekly: bad }, 400, 'INVALID_REQUEST')
  const opening = await scheduleImpact(version, 'weekly', hours)
  const save = confirm('PUT', opening, hours)
  const updated = await call(admin, url + '/weekly', 200, null, save)
  assert.deepEqual(updated.weekly[5].windows, [{ startTime: '00:00', endTime: '01:00' }, { startTime: '23:00', endTime: '24:00' }])
  assert.deepEqual(await call(admin, url + '/weekly', 200, null, save), updated)
  await call(admin, url + '/weekly', 409, 'STALE_ROOM', confirm('PUT', opening, hours))
  const day = await call(employee, dayAvailability(saturday), 200)
  assert.deepEqual(day.openWindows, updated.weekly[5].windows)
  assert.equal(day.slots[2].status, 'closed')
  const weekendSlot = { ...slot, date: saturday, startTime: '23:00' }
  const reserveAt = (data, status, code) => call(employee, origin + '/api/bookings', status, code, book(data))
  await reserveAt({ ...weekendSlot, startTime: '00:30' }, 409, 'ROOM_CLOSED')
  await reserveAt({ ...weekendSlot, startTime: '23:30' }, 400, 'INVALID_BOOKING')
  const holiday = { date: saturday, kind: 'holiday', startTime: '00:00', endTime: '24:00', reason: 'Office holiday' }
  const firstPreview = await scheduleImpact(updated.version, 'closure_create', holiday)
  assert.equal(firstPreview.affectedCount, 0)
  const late = await reserveAt(weekendSlot, 201)
  assert.equal(late.endTime, '24:00')
  await call(admin, closures, 409, 'IMPACT_CHANGED', confirm('POST', firstPreview, holiday))
  const affected = await scheduleImpact(updated.version, 'closure_create', holiday)
  assert.deepEqual(affected.affectedRanges, [{ date: saturday, startTime: '23:00', endTime: '24:00' }])
  await call(admin, closures, 409, 'IMPACT_CHANGED', confirm('POST', affected, { ...holiday, reason: 'Changed reason' }))
  const createClosure = confirm('POST', affected, holiday)
  const created = await call(admin, closures, 201, null, createClosure)
  const target = closures + '/' + created.closure.id
  assert.deepEqual(await call(admin, target, 200), created)
  assert.deepEqual(await call(admin, closures, 201, null, createClosure), created)
  await call(employee, target, 403, 'ADMIN_REQUIRED')
  await call(admin, root + '/room-andes/closures/' + created.closure.id, 404, 'CLOSURE_NOT_FOUND')
  const closedDay = await call(employee, dayAvailability(saturday), 200)
  assert.deepEqual(closedDay.openWindows, [])
  assert.equal(closedDay.slots.at(-1).status, 'occupied')
  assert.ok(!JSON.stringify(closedDay).includes(holiday.reason))
  await scheduleImpact(created.version, 'closure_create', holiday, 409, 'CLOSURE_CONFLICT')
  await call(employee, origin + '/api/bookings/' + late.id, 204, null, { method: 'DELETE', headers: { Origin: origin } })
  assert.deepEqual((await call(employee, dayAvailability(saturday), 200)).slots, [])
  const maintenance = { ...holiday, kind: 'maintenance', startTime: '00:30', endTime: '01:00', reason: 'Display replacement' }
  const update = await scheduleImpact(created.version, 'closure_update', { ...maintenance, closureId: created.closure.id })
  const changed = await call(admin, target, 200, null, confirm('PUT', update, maintenance))
  assert.equal(changed.closure.kind, 'maintenance')
  await reserveAt({ ...weekendSlot, startTime: '00:00' }, 409, 'ROOM_CLOSED')
  await reserveAt({ ...weekendSlot, startTime: '00:00', durationMinutes: 30 }, 201)
  const remove = { reason: 'Work completed' }
  const deletion = await scheduleImpact(changed.version, 'closure_delete', { ...remove, closureId: created.closure.id })
  const removed = await call(admin, target, 200, null, confirm('DELETE', deletion, remove))
  assert.equal(removed.closureId, created.closure.id)
  await call(admin, target, 404, 'CLOSURE_NOT_FOUND')
  const racePreview = await scheduleImpact(removed.version, 'closure_create', holiday)
  const [newBooking, newClosure] = await Promise.all([
    employee.visit(origin + '/api/bookings', book(weekendSlot)), admin.visit(closures, confirm('POST', racePreview, holiday)),
  ])
  assert.ok(newBooking.status === 201 && newClosure.status === 409 || newBooking.status === 409 && newClosure.status === 201)
  const rejected = await (newBooking.status === 201 ? newClosure : newBooking).json()
  assert.equal(rejected.code, newBooking.status === 201 ? 'IMPACT_CHANGED' : 'ROOM_CLOSED')
  const history = await db.query("SELECT action, affected_count FROM domain_audit WHERE target_kind='schedule' AND target_id=$1 ORDER BY created_at", [id])
  assert.deepEqual(history.rows.slice(0, 4).map(row => row.action), ['weekly', 'closure_create', 'closure_update', 'closure_delete'])
  assert.equal(history.rows[1].affected_count, 1)
  const overview = origin + '/api/admin/bookings'
  const auditPath = origin + '/api/admin/audit'
  const adminTarget = overview + '/' + booking.id
  for (const path of [overview, adminTarget, auditPath, overview + '/%ff']) {
    await call(browser(), path, 401, 'AUTHENTICATION_REQUIRED')
    await call(employee, path, 403, 'ADMIN_REQUIRED')
  }
  await call(admin, overview + '?status=canceled&status=upcoming', 400, 'INVALID_REQUEST')
  await call(admin, auditPath + '?area=user&from=2030-02-30', 400, 'INVALID_REQUEST')
  await call(admin, overview + '/' + randomUUID(), 404, 'BOOKING_NOT_FOUND')
  const filteredBookings = await call(admin, overview + '?roomId=' + id + '&employeeId=' + employeeId +
    '&status=canceled&from=' + date + '&to=' + date + '&page=1&pageSize=1', 200)
  assert.equal(filteredBookings.total, 1)
  const item = await call(admin, adminTarget, 200)
  assert.deepEqual(filteredBookings.items, [item])
  assert.equal(item.roomName, name)
  assert.ok(!Object.hasOwn(item, 'title'))
  const cancelUrl = adminTarget + '/cancel'
  const command = { version: item.version, reason: 'Room access restricted' }
  const requestCancel = write('POST', command)
  await call(employee, cancelUrl, 403, 'ADMIN_REQUIRED', requestCancel)
  await call(admin, cancelUrl, 403, 'INVALID_ORIGIN', { ...requestCancel, headers: { ...requestCancel.headers, Origin: 'https://invalid.example' } })
  await call(admin, cancelUrl + '?extra=1', 400, 'INVALID_REQUEST', requestCancel)
  await call(admin, cancelUrl, 400, 'INVALID_REQUEST', { ...requestCancel, body: '{"version":1,"version":2,"reason":"Room access restricted"}' })
  await call(admin, cancelUrl, 409, 'ACTION_UNAVAILABLE', requestCancel)
  const future = await call(employee, origin + '/api/bookings', 201, null, book({ ...slot, startTime: '15:00' }))
  const moveTarget = overview + '/' + future.id + '/cancel'
  const cancel = write('POST', { ...command, version: 1 })
  await call(admin, moveTarget, 409, 'STALE_BOOKING', write('POST', { ...command, version: 2 }))
  const canceled = await call(admin, moveTarget, 200, null, cancel)
  assert.equal(canceled.status, 'canceled')
  assert.equal(canceled.version, 2)
  assert.ok(!Object.hasOwn(canceled, 'title'))
  assert.deepEqual(await call(admin, moveTarget, 200, null, cancel), canceled)
  await call(admin, moveTarget, 409, 'IDEMPOTENCY_CONFLICT', write('POST', { version: 1, reason: 'Different reason' }, cancel.headers['Idempotency-Key']))
  const feed = await call(admin, auditPath + '?area=booking&action=cancel&actorId=' + adminId + '&targetId=' + future.id + '&outcome=completed', 200)
  assert.equal(feed.total, 1)
  assert.equal(feed.items[0].reason, command.reason)
  assert.equal(feed.items[0].summary.afterStatus, 'canceled')
  assert.ok(!JSON.stringify(feed).includes(slot.title))
  const notifications = (await inbox()).items.filter(n => n.bookingId === future.id)
  assert.equal(notifications.length, 2)
  assert.equal(notifications[0].canceledByAdministration, true)
  assert.ok(!JSON.stringify(notifications).includes(command.reason))
  const disabledOwner = await disposableUser(t, ['employee'])
  const targetClient = browser()
  await signIn(targetClient, disabledOwner.username, disabledOwner.password)
  const targetBooking = await call(targetClient, origin + '/api/bookings', 201, null, book({ ...slot, startTime: '16:00' }))
  assert.equal((await adminRequest('/users/' + disabledOwner.subject, {
    method: 'PUT', body: JSON.stringify({ enabled: false }),
  })).status, 204)
  await call(targetClient, origin + '/api/bookings', 401, 'AUTHENTICATION_REQUIRED')
  const currentRoom = await call(admin, url, 200)
  await call(admin, url + '/status', 200, null, disable(await preview(currentRoom.version)))
  const inactiveCancel = await call(admin, overview + '/' + targetBooking.id + '/cancel', 200, null, write('POST', { ...command, version: 1 }))
  assert.equal(inactiveCancel.status, 'canceled')
  const auditFixture = randomUUID()
  await db.query("INSERT INTO management_audit(id,operation_id,actor_id,target_id,action,event,reason,details) VALUES ($1,$2,$3,NULL,'create','intent','Private note',$4)", [auditFixture, randomUUID(), adminId, { email: 'private@example.test' }])
  try {
    const management = await call(admin, auditPath + '?area=user&actorId=' + adminId + '&outcome=intent', 200)
    const record = management.items.find(event => event.id === auditFixture)
    assert.equal(record.targetId, null)
    assert.equal(record.reason, null)
    assert.ok(!JSON.stringify(record).includes('private@example.test'))
  } finally {
    await db.query('DELETE FROM management_audit WHERE id=$1', [auditFixture])
  }
  await signOut(admin)
  await signOut(employee)
})

test('email preferences are private, versioned and reject invalid replacement requests', async t => {
  const first = browser(), second = browser()
  const owner = await disposableUser(t, ['employee'])
  const other = await disposableUser(t, ['employee'])
  await signIn(first, owner.username, owner.password)
  const otherId = await signIn(second, other.username, other.password)
  const url = origin + '/api/notifications/preferences'
  const defaults = { version: 1, confirmation: true, cancellation: true, reschedule: true, reminder: false, reminderMinutes: 30 }
  const put = (body, headers = {}) => ({
    method: 'PUT', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  async function check(response, status, code) {
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    const body = await response.json()
    if (code) assert.equal(body.code, code)
    return body
  }
  await check(await browser().visit(url), 401, 'AUTHENTICATION_REQUIRED')
  await check(await browser().visit(url, put('{')), 401, 'AUTHENTICATION_REQUIRED')
  assert.deepEqual(await check(await first.visit(url), 200), defaults)
  await check(await first.visit(url + '?employeeId=' + otherId), 400, 'INVALID_PREFERENCES')
  await check(await first.visit(url, put(defaults, { Origin: 'http://other.example.test' })), 403, 'INVALID_ORIGIN')
  for (const body of [
    { ...defaults, employeeId: otherId }, { ...defaults, email: 'other@example.test' },
    { ...defaults, confirmation: 1 }, { ...defaults, reminderMinutes: 20 }, { ...defaults, version: 0 },
    { ...defaults, version: 1.5 }, { ...defaults, reminder: undefined }, [],
    JSON.stringify(defaults).replace('"version":1', '"version":1,"version":1'), '{',
  ]) await check(await first.visit(url, put(body)), 400, 'INVALID_PREFERENCES')
  await check(await first.visit(url, put(defaults, { 'Content-Type': 'text/plain' })), 400, 'INVALID_PREFERENCES')
  const changes = [{ ...defaults, reminder: true, reminderMinutes: 60 }, { ...defaults, reschedule: false }]
  const results = await Promise.all(changes.map(input => first.visit(url, put(input))))
  const winner = results.findIndex(response => response.status === 200)
  assert.notEqual(winner, -1)
  const saved = { ...changes[winner], version: 2 }
  assert.deepEqual(await check(results[winner], 200), saved)
  await check(results[1 - winner], 409, 'STALE_PREFERENCES')
  assert.deepEqual(await check(await first.visit(url, put(changes[winner])), 200), saved)
  assert.deepEqual(await check(await first.visit(url, put(saved)), 200), saved)
  assert.deepEqual(await check(await second.visit(url), 200), defaults)
  await signOut(first)
  await signIn(first, owner.username, owner.password)
  assert.deepEqual(await check(await first.visit(url), 200), saved)
  await signOut(first)
  await signOut(second)
})

test('weekly preview requires a verified session, exact origin and JSON', async () => {
  const client = browser()
  const url = origin + '/api/booking-series/preview'
  const input = { roomId: 'room-andes', firstDate: '2030-01-07', endDate: '2030-02-11', startTime: '10:00', durationMinutes: 60 }
  const send = async (status, body = JSON.stringify(input), headers = {}) => {
    const response = await client.visit(url, { method: 'POST', body, headers: { Origin: origin, 'Content-Type': 'application/json', ...headers } })
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return response.json()
  }
  await send(401)
  await signIn(client, ...accounts[0])
  await send(403, undefined, { Origin: 'https://wrong.example' })
  await send(400, undefined, { 'Content-Type': 'text/plain' })
  await send(400, '{')
  await send(400, JSON.stringify(input).replace('{', '{"roomId":"duplicate",'))
  await send(400, JSON.stringify({ ...input, owner: 'other' }))
  await send(404, JSON.stringify({ ...input, roomId: 'unknown-room' }))
  const result = await send(200)
  assert.deepEqual(Object.keys(result).sort(), ['dates', 'expiresAt', 'previewId'])
  assert.equal(result.dates.length, 6)
  assert.equal(result.dates.at(-1).date, input.endDate)
  assert.match(result.previewId, /^[0-9a-f-]{36}$/)
  await signOut(client)
  await send(401)
})

test('weekly confirmation is gated and replays a private atomic receipt when enabled', async t => {
  const client = browser()
  const employeeId = await signIn(client, ...accounts[0])
  const db = new pg.Client({
    host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432), database: 'room_booking',
    user: 'room_booking', password: process.env.POSTGRES_PASSWORD ?? 'room_booking_dev',
  })
  await db.connect()
  const roomId = 'test-' + randomUUID()
  const key = randomUUID()
  let previewId
  t.after(async () => {
    try {
      const { rows } = await db.query("SELECT id FROM booking_series WHERE pattern->>'roomId'=$1", [roomId])
      for (const row of rows) await deleteFixtureSeries(db, row.id)
      await db.query('DELETE FROM domain_commands WHERE actor_id=$1 AND operation_id=$2', [employeeId, key])
      await db.query('DELETE FROM series_previews WHERE id=$1', [previewId])
      await db.query('DELETE FROM expired_series_previews WHERE id=$1', [previewId])
      await db.query('DELETE FROM bookings WHERE room_id=$1', [roomId])
      await deleteFixtureRooms(db, [roomId])
    } finally { await db.end() }
  })
  await db.query("INSERT INTO rooms(id,name) VALUES ($1,'Series fixture')", [roomId])
  const url = origin + '/api/booking-series'
  const post = async (path, payload, status, extra = {}) => {
    const response = await client.visit(url + path, { method: 'POST', body: JSON.stringify(payload),
      headers: { Origin: origin, 'Content-Type': 'application/json', ...extra } })
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return response.json()
  }
  const preview = await post('/preview', {
    roomId, firstDate: '2030-01-07', endDate: '2030-01-21', startTime: '10:00', durationMinutes: 60,
  }, 200)
  previewId = preview.previewId
  const payload = { previewId, excludedDates: ['2030-01-14'] }
  const headers = { 'Idempotency-Key': key }
  await post('', payload, 403, { ...headers, Origin: 'https://wrong.example' })
  if (process.env.BOOKING_SERIES_ENABLED === 'true') {
    await post('', payload, 400)
    await post('', { ...payload, excludedDates: ['2030-01-14', '2030-01-14'] }, 400, headers)
    const result = await post('', payload, 201, headers)
    assert.deepEqual(result.bookings.map(row => row.originalDate), ['2030-01-07', '2030-01-21'])
    assert.deepEqual(await post('', payload, 201, headers), result)
    assert.equal((await post('', { ...payload, excludedDates: [] }, 409, headers)).code, 'IDEMPOTENCY_CONFLICT')
    assert.equal((await post('', payload, 409, { 'Idempotency-Key': randomUUID() })).code, 'PREVIEW_EXPIRED')
  } else {
    await post('', payload, 503, headers)
    assert.equal((await db.query('SELECT id FROM bookings WHERE room_id=$1', [roomId])).rowCount, 0)
  }
  await signOut(client)
  await post('', payload, 401, headers)
})
