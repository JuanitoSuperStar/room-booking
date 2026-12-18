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
