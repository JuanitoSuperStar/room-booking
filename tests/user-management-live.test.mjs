import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { deleteFixtureRooms, deleteFixtureSeries } from './room-fixtures.mjs'
import { Pool } from 'pg'
import { request, browser, redirect, signIn, signInAdministrator, startLogin, submit, assertProfile,
  origin, keycloak, issuer } from './directory-browser.mjs'
import { keycloakLoginAction } from './keycloak-login-form.mjs'

const mailpit = `http://localhost:${process.env.MAILPIT_PORT ?? 8025}`
const provider = `${issuer}/room-booking-directory`
const adminPath = `${keycloak}/admin/realms/room-booking`
const directory = `${origin}/api/admin/users`

async function responseJson(response, status) {
  const raw = await response.text()
  // Providers can respond with credential links in other HTTP calls. Avoid dumping their contents.
  assert.equal(response.status, status, `Expected HTTP ${status}, received ${response.status} at ${new URL(response.url).pathname}${response.url.startsWith(origin) ? ` (${raw.slice(0, 250)})` : ''}`)
  return JSON.parse(raw)
}

async function token(realm, params) {
  const response = await request(`${keycloak}/realms/${realm}/protocol/openid-connect/token`, {
    method: 'POST', body: new URLSearchParams(params),
  })
  return (await responseJson(response, 200)).access_token
}

function serviceToken(id, secret) {
  return token('room-booking', { grant_type: 'client_credentials', client_id: id, client_secret: secret })
}

function operatorToken() {
  return token('master', { grant_type: 'password', client_id: 'admin-cli',
    username: process.env.KEYCLOAK_ADMIN_USERNAME ?? 'admin', password: process.env.KEYCLOAK_ADMIN_PASSWORD ?? 'keycloak_admin_dev' })
}

function authorized(base, path, auth, method = 'GET', body) {
  return request(base + path, { method, headers: {
    ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
  }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
}

async function browserAccessToken(user, clientId, callback, clientSecret) {
  const verifier = randomBytes(32).toString('base64url')
  const state = randomUUID()
  const url = new URL(`${issuer}/protocol/openid-connect/auth`)
  url.search = new URLSearchParams({ client_id: clientId, redirect_uri: callback, response_type: 'code', scope: 'openid', state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })
  const client = browser()
  const action = await keycloakLoginAction(await client.visit(url), issuer)
  const result = redirect(await submit(client, action, user.username, user.password), keycloak)
  assert.equal(result.searchParams.get('state'), state)
  assert.ok(result.searchParams.get('code'))
  return token('room-booking', { grant_type: 'authorization_code', client_id: clientId,
    ...(clientSecret ? { client_secret: clientSecret } : {}), redirect_uri: callback,
    code: result.searchParams.get('code'), code_verifier: verifier })
}

function database() {
  return new Pool({ host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT ?? 5432), database: 'room_booking',
    user: 'room_booking', password: process.env.POSTGRES_PASSWORD ?? 'room_booking_dev', connectionTimeoutMillis: 5000 })
}

async function fixtureOwner(t) {
  const prefix = `directory-live-${randomUUID().replaceAll('-', '').slice(0, 24)}`
  const db = database()
  const subjects = new Set()
  const groups = new Set()
  const userIds = new Set()
  const rooms = new Set()
  const messages = new Set()
  const operator = async (path, method, body) => authorized(adminPath, path, await operatorToken(), method, body)
  async function find(username) {
    return (await responseJson(await operator(`/users?username=${encodeURIComponent(username)}&exact=true`), 200))
      .find(user => user.username === username)
  }
  async function roles(clientId, subject, names) {
    const client = (await responseJson(await operator(`/clients?clientId=${encodeURIComponent(clientId)}`), 200)).find(item => item.clientId === clientId)
    assert.ok(client)
    const available = await responseJson(await operator(`/clients/${client.id}/roles`), 200)
    const wanted = available.filter(role => names.includes(role.name))
    assert.equal(wanted.length, names.length)
    assert.equal((await operator(`/users/${subject}/role-mappings/clients/${client.id}`, 'POST', wanted)).status, 204)
    return { client, wanted }
  }
  async function user(label, assigned = ['employee']) {
    const username = `${prefix}-${label}`
    const password = randomUUID()
    const email = `${username}@example.test`
    const response = await operator('/users', 'POST', { username, email, enabled: true, emailVerified: true,
      firstName: 'Directory', lastName: label, credentials: [{ type: 'password', value: password, temporary: false }] })
    assert.equal(response.status, 201)
    const subject = new URL(response.headers.get('location'), keycloak).pathname.split('/').at(-1)
    subjects.add(subject)
    if (assigned.length) await roles('room-booking-app', subject, assigned)
    return { username, subject, password, email }
  }
  async function trackCreated(username) {
    const profile = await find(username)
    if (profile) subjects.add(profile.id)
    return profile
  }
  t.after(async () => {
    // Recover exact-prefix users even after an interrupted create. Only this test's fixtures are removed.
    try {
      const profiles = await responseJson(await operator(`/users?username=${encodeURIComponent(prefix)}&max=100`), 200)
      for (const profile of profiles) if (profile.username.startsWith(prefix + '-')) subjects.add(profile.id)
      for (const subject of subjects) {
        const response = await operator(`/users/${subject}`, 'DELETE')
        assert.ok([204, 404].includes(response.status))
      }
      for (const group of groups) assert.ok([204, 404].includes((await operator(`/groups/${group}`, 'DELETE')).status))
      if (subjects.size) {
        const { rows } = await db.query('SELECT id FROM employees WHERE oidc_issuer = $1 AND oidc_subject = ANY($2::text[])', [issuer, [...subjects]])
        for (const row of rows) userIds.add(row.id)
      }
      if (userIds.size) {
        const ids = [...userIds]
        await db.query(`UPDATE management_coordination SET active_operation = NULL WHERE active_operation IN
          (SELECT internal_id FROM management_operations WHERE actor_id = ANY($1::uuid[]))`, [ids])
        await db.query(`DELETE FROM management_audit WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($1::uuid[])`, [ids])
        await db.query(`DELETE FROM management_operations WHERE actor_id = ANY($1::uuid[])`, [ids])
        await db.query(`DELETE FROM app_sessions WHERE sess->>'employeeId' = ANY($1::text[])`, [ids])
        const series = await db.query('SELECT id FROM booking_series WHERE employee_id=ANY($1::uuid[])', [ids])
        for (const row of series.rows) await deleteFixtureSeries(db, row.id)
        await db.query("DELETE FROM domain_commands WHERE actor_id=ANY($1::uuid[]) AND action IN ('series.confirm','series.cancel','booking.reschedule')", [ids])
        await db.query(`DELETE FROM bookings WHERE employee_id = ANY($1::uuid[])`, [ids])
        await db.query(`DELETE FROM employees WHERE id = ANY($1::uuid[])`, [ids])
      }
      if (rooms.size) await deleteFixtureRooms(db, [...rooms])
      for (const id of messages) await request(`${mailpit}/api/v1/message/${encodeURIComponent(id)}`, { method: 'DELETE' })
    } finally { await db.end() }
  })
  return { db, prefix, operator, user, roles, find, trackCreated, userIds, rooms, groups, messages }
}

function mutation(client, path, method, body, { key = randomUUID(), requestOrigin = origin } = {}) {
  return client.visit(directory + path, { method, headers: { Origin: requestOrigin, 'Idempotency-Key': key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

async function error(response, status, code) {
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const body = await responseJson(response, status)
  assert.equal(body.code, code)
}

async function detail(client, id) {
  const response = await client.visit(`${directory}/${id}`)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  return responseJson(response, 200)
}

async function findDirectoryUser(client, username) {
  const list = await responseJson(await client.visit(`${directory}?q=${encodeURIComponent(username)}&page=1&pageSize=20`), 200)
  assert.equal(list.total, 1)
  assert.equal(list.items[0].username, username)
  return list.items[0]
}

async function waitMessage(fixtures, email, previousIds = new Set()) {
  const query = new URLSearchParams({ query: `to:${email}` })
  for (let attempt = 0; attempt < 40; attempt++) {
    const inbox = await responseJson(await request(`${mailpit}/api/v1/search?${query}`), 200)
    const first = (inbox.messages ?? []).find(message => !previousIds.has(message.ID) && message.To.some(to => to.Address === email))
    if (first) {
      fixtures.messages.add(first.ID)
      return responseJson(await request(`${mailpit}/api/v1/message/${first.ID}`), 200)
    }
    await delay(250)
  }
  assert.fail('Expected a Keycloak action email in Mailpit')
}

function actionLink(message) {
  const links = [...(message.HTML ?? '').matchAll(/href="([^"]+)"/gi)].map(match => match[1].replaceAll('&amp;', '&'))
  if (message.Text) links.push(...message.Text.match(/https?:\/\/[^\s<>]+/g) ?? [])
  const link = links.find(value => value.startsWith(`${issuer}/login-actions/action-token?`))
  assert.ok(link, 'Mailpit should receive a Keycloak action link in the configured realm')
  return new URL(link)
}

function assertCredentialLinkLifetime(message) {
  const key = actionLink(message).searchParams.get('key')
  const claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url'))
  const remaining = claims.exp - Math.floor(Date.now() / 1000)
  assert.ok(Number.isFinite(remaining) && remaining > 0 && remaining <= 901,
    'A delivered credential action must have a bounded 15-minute lifetime')
}

function keycloakAction(html, formId) {
  const form = [...html.matchAll(/<form\b[^>]*>/gi)].find(match => match[0].includes(`id="${formId}"`))?.[0]
  const action = form?.match(/\baction="([^"]+)"/i)?.[1]
  if (!action) return null
  const url = new URL(action.replaceAll('&amp;', '&'), keycloak)
  assert.equal(url.origin, keycloak)
  return url
}

function actionContinuation(html) {
  return [...html.matchAll(/href="([^"]+)"/gi)].map(match => new URL(match[1].replaceAll('&amp;', '&'), keycloak))
    .find(url => url.origin === keycloak && url.pathname.startsWith(`${new URL(issuer).pathname}/login-actions/`))
}

async function finishPasswordEmail(message, password) {
  const client = browser()
  let response = await client.visit(actionLink(message))
  let changed = false
  for (let attempt = 0; attempt < 12; attempt++) {
    if ([302, 303].includes(response.status)) {
      const next = redirect(response, keycloak)
      if (next.origin !== keycloak) break
      response = await client.visit(next)
      continue
    }
    assert.equal(response.status, 200, 'Keycloak action email flow must stay valid')
    const html = await response.text()
    const passwordForm = keycloakAction(html, 'kc-passwd-update-form')
    if (passwordForm) {
      assert.ok(!changed, 'Password update must be accepted once')
      changed = true
      response = await client.visit(passwordForm, { method: 'POST', headers: { Origin: keycloak },
        body: new URLSearchParams({ 'password-new': password, 'password-confirm': password }) })
      continue
    }
    const next = actionContinuation(html)
    if (!next || changed) break
    response = await client.visit(next)
  }
  assert.ok(changed, 'User must set their own password using the delivered Keycloak action')
}

async function verifyReplacement(fixtures, user, email) {
  const client = browser()
  let response = await submit(client, await startLogin(client), user.username, user.password)
  for (let i = 0; i < 8 && [302, 303].includes(response.status); i++) {
    const next = redirect(response, keycloak)
    assert.equal(next.origin, keycloak, 'Address verification must precede application sign-in')
    response = await client.visit(next)
  }
  assert.equal(response.status, 200)
  const message = await waitMessage(fixtures, email)
  response = await client.visit(actionLink(message))
  for (let i = 0; i < 8; i++) {
    if ([302, 303].includes(response.status)) {
      const next = redirect(response, keycloak)
      if (next.origin === origin) {
        assert.equal(next.pathname, '/api/auth/callback')
        assert.equal((await client.visit(next)).status, 302)
        break
      }
      assert.equal(next.origin, keycloak)
      response = await client.visit(next)
      continue
    }
    assert.equal(response.status, 200)
    const next = actionContinuation(await response.text())
    if (!next) break
    response = await client.visit(next)
  }
  const verified = await fixtures.find(user.username)
  assert.equal(verified.emailVerified, true)
  assert.ok(!verified.requiredActions.includes('VERIFY_EMAIL'))
}

async function revocation(client) {
  for (const path of ['/api/auth/me', '/api/rooms', '/api/bookings', '/api/notifications', '/api/admin/access']) {
    assert.equal((await client.visit(origin + path)).status, 401, `Old application session still reached ${path}`)
  }
}

// Allow fresh authentication to be strictly newer than the provider transition,
// including Keycloak's second-resolution authentication timestamp.
async function nextSecond() { await delay(1050) }

test('directory writer is limited to the explicit realm extension', { timeout: 120_000 }, async t => {
  const fixtures = await fixtureOwner(t)
  const office = await fixtures.user('office')
  const unrelated = await fixtures.user('unrelated', [])
  const realmOperator = await fixtures.user('operator')
  const management = await fixtures.roles('realm-management', realmOperator.subject, ['view-users'])
  const inheritedOperator = await fixtures.user('inherited-operator')
  const inheritedEmployee = await fixtures.user('inherited-employee')
  const groupResponse = await fixtures.operator('/groups', 'POST', { name: `${fixtures.prefix}-operators` })
  assert.equal(groupResponse.status, 201)
  const group = new URL(groupResponse.headers.get('location'), keycloak).pathname.split('/').at(-1)
  fixtures.groups.add(group)
  assert.equal((await fixtures.operator(`/groups/${group}/role-mappings/clients/${management.client.id}`, 'POST', management.wanted)).status, 204)
  assert.equal((await fixtures.operator(`/users/${inheritedOperator.subject}/groups/${group}`, 'PUT')).status, 204)
  const parentResponse = await fixtures.operator('/groups', 'POST', { name: `${fixtures.prefix}-inherited` })
  assert.equal(parentResponse.status, 201)
  const parent = new URL(parentResponse.headers.get('location'), keycloak).pathname.split('/').at(-1)
  fixtures.groups.add(parent)
  const appClient = (await responseJson(await fixtures.operator('/clients?clientId=room-booking-app'), 200))[0]
  const employeeRole = await responseJson(await fixtures.operator(`/clients/${appClient.id}/roles/employee`), 200)
  assert.equal((await fixtures.operator(`/groups/${parent}/role-mappings/clients/${appClient.id}`, 'POST', [employeeRole])).status, 204)
  const childResponse = await fixtures.operator(`/groups/${parent}/children`, 'POST', { name: 'child' })
  assert.equal(childResponse.status, 201)
  const child = new URL(childResponse.headers.get('location'), keycloak).pathname.split('/').at(-1)
  assert.equal((await fixtures.operator(`/users/${inheritedEmployee.subject}/groups/${child}`, 'PUT')).status, 204)
  const administrator = await fixtures.user('admin', ['employee', 'administrator'])
  const writerSecret = process.env.KEYCLOAK_DIRECTORY_WRITER_SECRET ?? 'room_booking_directory_writer_dev'
  const writer = await serviceToken('room-booking-directory-writer', writerSecret)
  const claims = JSON.parse(Buffer.from(writer.split('.')[1], 'base64url'))
  assert.ok(!claims.resource_access?.['realm-management']?.roles?.length, 'Writer token must have no realm-management role')
  assert.equal(claims.azp, 'room-booking-directory-writer')
  assert.ok([claims.aud].flat().includes('room-booking-directory-writer'))
  assert.deepEqual(claims.resource_access?.['room-booking-directory-writer']?.roles, ['directory-access'])
  const reader = await serviceToken('room-booking-session-reader', process.env.KEYCLOAK_SESSION_READER_SECRET ?? 'room_booking_session_reader_dev')
  const employeeToken = await browserAccessToken(office, 'room-booking-app', `${origin}/api/auth/callback`,
    process.env.KEYCLOAK_CLIENT_SECRET ?? 'room_booking_client_dev')
  const master = await operatorToken()
  const writerRequest = (path, method, body) => authorized(provider, path, writer, method, body)

  for (const auth of [undefined, reader, employeeToken, master]) {
    assert.ok([401, 403].includes((await authorized(provider, '/users', auth)).status), 'Only the directory writer may use the extension')
    assert.ok([401, 403].includes((await authorized(provider, `/users/${office.subject}`, auth, 'PUT', { firstName: 'Unauthorised' })).status))
  }
  const parts = writer.split('.')
  const forged = `${parts[0]}.${parts[1]}.${parts[2][0] === 'A' ? 'B' : 'A'}${parts[2].slice(1)}`
  assert.ok([401, 403].includes((await authorized(provider, '/users', forged)).status), 'An invalid bearer signature is denied')
  assert.equal((await authorized(`${keycloak}/realms/master/room-booking-directory`, '/users', writer)).status, 404)
  assert.deepEqual((await responseJson(await writerRequest(`/users/${office.subject}`), 200)).directRoles, ['employee'])
  const collision = await responseJson(await writerRequest(`/users?username=${encodeURIComponent(unrelated.username)}`), 200)
  assert.equal(collision.length, 1)
  assert.equal(collision[0].protected, true)
  assert.notEqual(collision[0].subject, unrelated.subject)
  assert.equal(collision[0].username, unrelated.username)
  assert.equal(collision[0].email, null)
  assert.equal(collision[0].firstName, null)
  assert.equal(collision[0].role, null)
  assert.equal((await writerRequest(`/users?username=${encodeURIComponent(unrelated.username)}&email=${encodeURIComponent(unrelated.email)}`)).status, 400)
  // The raw Admin API must deny both reads and privileged writes by the writer.
  const adminRequests = [
    ['/users', 'GET'], [`/users/${office.subject}`, 'GET'], [`/users/${office.subject}/credentials`, 'GET'],
    [`/users/${office.subject}`, 'PUT', { firstName: 'Unauthorised' }],
    [`/users/${office.subject}/reset-password`, 'PUT', { type: 'password', value: randomUUID(), temporary: false }],
    [`/users/${office.subject}/impersonation`, 'POST'], [`/users/${office.subject}/logout`, 'POST'],
    [`/users/${office.subject}/execute-actions-email`, 'PUT', ['UPDATE_PASSWORD']],
    [`/users/${office.subject}/role-mappings/clients/${management.client.id}`, 'POST', management.wanted],
    [`/users/${office.subject}`, 'DELETE'],
  ]
  for (const [path, method, body] of adminRequests) {
    const response = await authorized(adminPath, path, writer, method, body)
    assert.ok([401, 403].includes(response.status), `Raw Admin API ${method} ${path} must be denied (received ${response.status})`)
  }

  // Reader retains its approved read-only access and cannot mutate profiles.
  assert.equal((await authorized(adminPath, `/users/${office.subject}`, reader)).status, 200)
  assert.equal((await authorized(adminPath, `/users/${office.subject}`, reader, 'PUT', { firstName: 'Unauthorised' })).status, 403)

  const writerClient = (await responseJson(await fixtures.operator('/clients?clientId=room-booking-directory-writer'), 200))[0]
  const service = await responseJson(await fixtures.operator(`/clients/${writerClient.id}/service-account-user`), 200)
  for (const subject of [unrelated.subject, realmOperator.subject, inheritedOperator.subject, inheritedEmployee.subject, service.id]) {
    assert.equal((await writerRequest(`/users/${subject}`)).status, 404, 'Protected identities must stay outside the directory')
    assert.ok([403, 404].includes((await writerRequest(`/users/${subject}`, 'PUT', { enabled: false })).status))
    assert.ok([403, 404].includes((await writerRequest(`/users/${subject}/role`, 'PUT', { role: 'administrator', assigned: true })).status))
    assert.ok([403, 404].includes((await writerRequest(`/users/${subject}/logout`, 'POST')).status))
    assert.ok([403, 404].includes((await writerRequest(`/users/${subject}/credential-email`, 'POST', { purpose: 'reset' })).status))
  }
  const forbiddenFields = [
    { username: 'unauthorised' }, { credentials: [{ type: 'password', value: randomUUID() }] }, { emailVerified: true },
    { attributes: { roomBookingOperation: [randomUUID()] } }, { requiredActions: ['CONFIGURE_TOTP'] }, { realmRoles: ['admin'] },
    { groups: ['/admin'] },
  ]
  for (const fields of forbiddenFields) {
    assert.ok([400, 403].includes((await writerRequest(`/users/${office.subject}`, 'PUT', fields)).status), 'Unsupported provider fields must be rejected')
  }
  const illegalUsername = `${fixtures.prefix}-illegal`
  assert.ok([400, 403].includes((await writerRequest('/users', 'POST', {
    username: illegalUsername, firstName: 'Direct', lastName: 'Credential', email: `${illegalUsername}@example.test`,
    marker: randomUUID(), credentials: [{ type: 'password', value: randomUUID() }],
  })).status))
  assert.equal(await fixtures.find(illegalUsername), undefined)
  const marker = randomUUID()
  const provisionName = `${fixtures.prefix}-provisioning`
  const provision = { username: provisionName, firstName: 'Directory', lastName: 'Provisioning',
    email: `${provisionName}@example.test`, marker }
  const provisioned = await responseJson(await writerRequest('/users', 'POST', provision), 201)
  const pending = await fixtures.trackCreated(provisionName)
  assert.equal(pending.id, provisioned.subject)
  assert.equal(pending.enabled, false)
  assert.deepEqual(await responseJson(await fixtures.operator(`/users/${pending.id}/credentials`), 200), [])
  assert.equal((await writerRequest(`/users/${pending.id}`, 'PUT', { enabled: true })).status, 403)
  assert.equal((await writerRequest(`/users/${pending.id}/role`, 'PUT', { role: 'administrator', assigned: true })).status, 403)
  const duplicateMarker = `${fixtures.prefix}-marker-duplicate`
  assert.equal((await writerRequest('/users', 'POST', { ...provision, username: duplicateMarker,
    email: `${duplicateMarker}@example.test` })).status, 409)
  assert.equal(await fixtures.find(duplicateMarker), undefined)
  for (const role of ['realm-admin', 'manage-users', 'arbitrary-role']) {
    assert.ok([400, 403].includes((await writerRequest(`/users/${office.subject}/role`, 'PUT', { role, assigned: true })).status))
  }
  assert.ok([400, 403].includes((await writerRequest(`/users/${office.subject}/role`, 'PUT', { role: 'employee', assigned: false })).status))
  for (const [path, method, body] of [
    [`/users/${office.subject}/reset-password`, 'PUT', { type: 'password', value: randomUUID() }],
    [`/users/${office.subject}/credentials`, 'GET'], [`/users/${office.subject}`, 'DELETE'],
  ]) {
    assert.ok([400, 403, 404, 405].includes((await writerRequest(path, method, body)).status), 'No direct-password, credentials or deletion endpoint')
  }
  assert.ok([403, 404].includes((await writerRequest(`/users/${administrator.subject}/credential-email`, 'POST', { purpose: 'reset' })).status))
  assert.ok([400, 403].includes((await writerRequest(`/users/${office.subject}/credential-email`, 'POST',
    { purpose: 'reset', redirectUri: 'https://different.example.test' })).status))
  assert.equal((await writerRequest(`/users/${office.subject}/credential-email`, 'POST', { purpose: 'setup' })).status, 403)
  assert.ok([403, 404].includes((await writerRequest(`/users/${administrator.subject}`, 'PUT', { firstName: 'Unauthorised' })).status))
  for (const known of [office, unrelated, realmOperator, inheritedOperator, inheritedEmployee, administrator]) {
    const profile = await fixtures.find(known.username)
    assert.equal(profile.firstName, 'Directory')
    assert.equal(profile.enabled, true)
  }
  const profile = await fixtures.find(office.username)
  assert.equal(profile.emailVerified, true)
  assert.equal(profile.email, office.email)
  assert.equal((await responseJson(await writerRequest(`/users/${office.subject}`), 200)).role, 'employee')

  const accountToken = await browserAccessToken(office, 'account-console', `${issuer}/account/`)
  const account = `${issuer}/account`
  const accountProfile = await request(account, { headers: { Authorization: `Bearer ${accountToken}`, Accept: 'application/json' } })
  assert.equal(accountProfile.status, 200, 'The interactive account token must have genuine self-service access')
  const selfEdit = await request(account, { method: 'POST', headers: { Authorization: `Bearer ${accountToken}`,
    'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({
    username: `${office.username}-changed`, firstName: 'Directory', lastName: 'office', email: `${fixtures.prefix}-changed@example.test`,
  }) })
  assert.ok([200, 204, 400, 403].includes(selfEdit.status))
  assert.equal((await fixtures.find(office.username)).email, office.email, 'Self-service must not change identity or mailbox')

  assert.equal((await fixtures.operator(`/users/${office.subject}`, 'PUT', { enabled: false })).status, 204)
  assert.equal((await writerRequest(`/users/${office.subject}/credential-email`, 'POST', { purpose: 'reset' })).status, 403)
  assert.equal((await fixtures.operator(`/users/${office.subject}`, 'PUT', { enabled: true, emailVerified: false })).status, 204)
  assert.equal((await writerRequest(`/users/${office.subject}/credential-email`, 'POST', { purpose: 'reset' })).status, 403)
  assert.equal((await writerRequest(`/users/${office.subject}/role`, 'PUT', { role: 'administrator', assigned: true })).status, 403)
  assert.equal((await fixtures.operator(`/users/${office.subject}`, 'PUT', { emailVerified: true })).status, 204)

  // Keycloak must also reject an already-issued, correctly signed token after
  // the dedicated role is removed from the linked service account.
  const role = await responseJson(await fixtures.operator(`/clients/${writerClient.id}/roles/directory-access`), 200)
  const mapping = `/users/${service.id}/role-mappings/clients/${writerClient.id}`
  const liveToken = await serviceToken('room-booking-directory-writer', writerSecret)
  assert.equal((await authorized(provider, '/users?first=0&max=1', liveToken)).status, 200)
  try {
    assert.equal((await fixtures.operator(mapping, 'DELETE', [role])).status, 204)
    assert.ok([401, 403].includes((await authorized(provider, '/users', liveToken)).status))
    const roleless = await serviceToken('room-booking-directory-writer', writerSecret)
    assert.ok([401, 403].includes((await authorized(provider, '/users', roleless)).status))
  } finally {
    assert.equal((await fixtures.operator(mapping, 'POST', [role])).status, 204)
  }
  const restored = await serviceToken('room-booking-directory-writer', writerSecret)
  assert.equal((await authorized(provider, '/users?first=0&max=1', restored)).status, 200)

  const clientPath = `/clients/${writerClient.id}`
  try {
    assert.equal((await fixtures.operator(clientPath, 'PUT', { enabled: false })).status, 204)
    assert.ok([401, 403].includes((await authorized(provider, '/users', restored)).status))
    const disabledToken = await request(`${issuer}/protocol/openid-connect/token`, {
      method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'room-booking-directory-writer', client_secret: writerSecret }),
    })
    assert.ok([400, 401, 403].includes(disabledToken.status))
  } finally {
    assert.equal((await fixtures.operator(clientPath, 'PUT', { enabled: true })).status, 204)
  }
  const writerConfiguration = await responseJson(await fixtures.operator(clientPath), 200)
  const protocolMappers = await responseJson(await fixtures.operator(`${clientPath}/protocol-mappers/models`), 200)
  const audienceMapper = protocolMappers.find(mapper => mapper.name === 'Room Booking directory audience')
  assert.ok(audienceMapper)
  const audiencePath = `${clientPath}/protocol-mappers/models/${audienceMapper.id}`
  try {
    assert.equal((await fixtures.operator(audiencePath, 'PUT', { ...audienceMapper,
      config: { ...audienceMapper.config, 'included.client.audience': 'room-booking-app' } })).status, 204)
    const wrongAudience = await serviceToken('room-booking-directory-writer', writerSecret)
    const wrongClaims = JSON.parse(Buffer.from(wrongAudience.split('.')[1], 'base64url'))
    assert.ok(![wrongClaims.aud].flat().includes('room-booking-directory-writer'))
    assert.ok([401, 403].includes((await authorized(provider, '/users', wrongAudience)).status))
  } finally {
    assert.equal((await fixtures.operator(audiencePath, 'PUT', audienceMapper)).status, 204)
  }
  try {
    assert.equal((await fixtures.operator(clientPath, 'PUT', { attributes: { ...writerConfiguration.attributes,
      'access.token.lifespan': '1' } })).status, 204)
    const shortLife = await serviceToken('room-booking-directory-writer', writerSecret)
    const shortClaims = JSON.parse(Buffer.from(shortLife.split('.')[1], 'base64url'))
    assert.ok(shortClaims.exp - shortClaims.iat <= 1)
    await delay(2100)
    assert.ok([401, 403].includes((await authorized(provider, '/users', shortLife)).status))
  } finally {
    assert.equal((await fixtures.operator(clientPath, 'PUT', { attributes: writerConfiguration.attributes })).status, 204)
  }
  assert.equal((await authorized(provider, '/users?first=0&max=1', await serviceToken('room-booking-directory-writer', writerSecret))).status, 200)
})

test('real administrator API manages account lifecycle, preserves data and delivers Keycloak emails', { timeout: 180_000 }, async t => {
  const fixtures = await fixtureOwner(t)
  const actor = await fixtures.user('actor', ['employee', 'administrator'])
  const employee = await fixtures.user('employee')
  const target = await fixtures.user('target')
  const reset = await fixtures.user('reset')
  const admin = browser(), employeeBrowser = browser(), targetBrowser = browser()
  const actorProfile = await signInAdministrator(admin, actor.username, actor.password, 'Directory test OTP')
  fixtures.userIds.add(actorProfile.employeeId)
  await signIn(employeeBrowser, employee.username, employee.password)
  const targetId = await signIn(targetBrowser, target.username, target.password)
  fixtures.userIds.add(targetId)

  const username = `${fixtures.prefix}-new`
  const email = `${username}@example.test`
  const createBody = { username, firstName: 'New', lastName: 'Employee', email }
  await error(await browser().visit(directory), 401, 'AUTHENTICATION_REQUIRED')
  await error(await employeeBrowser.visit(directory), 403, 'ADMIN_REQUIRED')
  await error(await mutation(employeeBrowser, '', 'POST', createBody), 403, 'ADMIN_REQUIRED')
  await error(await mutation(admin, '', 'POST', createBody, { requestOrigin: 'http://different.example.test' }), 403, 'INVALID_ORIGIN')
  await error(await mutation(admin, '', 'POST', { ...createBody, password: randomUUID() }), 400, 'INVALID_REQUEST')
  await error(await mutation(admin, '', 'POST', { ...createBody, role: 'administrator' }), 400, 'INVALID_REQUEST')
  await error(await admin.visit(`${directory}/${randomUUID()}`), 404, 'USER_NOT_FOUND')

  const createKey = randomUUID()
  const createdResponse = await mutation(admin, '', 'POST', createBody, { key: createKey })
  const created = await responseJson(createdResponse, 201)
  assert.equal(created.state, 'completed')
  assert.equal(created.email, 'requested')
  assert.equal(createdResponse.headers.get('Location'), `/api/admin/users/${created.userId}`)
  fixtures.userIds.add(created.userId)
  const providerUser = await fixtures.trackCreated(username)
  assert.ok(providerUser)
  assert.equal(providerUser.enabled, true)
  assert.equal(providerUser.emailVerified, false)
  assert.ok(providerUser.requiredActions.includes('UPDATE_PASSWORD'))
  assert.ok(providerUser.requiredActions.includes('VERIFY_EMAIL'))
  assert.ok(providerUser.attributes.roomBookingOperation[0])
  assert.deepEqual(await responseJson(await fixtures.operator(`/users/${providerUser.id}/credentials`), 200), [])
  assert.equal((await findDirectoryUser(admin, username)).userId, created.userId)
  const search = await responseJson(await admin.visit(`${directory}?q=${encodeURIComponent(fixtures.prefix)}&role=employee&page=1&pageSize=1`), 200)
  assert.equal(search.items.length, 1)
  assert.ok(search.total >= 4)
  const nextPage = await responseJson(await admin.visit(`${directory}?q=${encodeURIComponent(fixtures.prefix)}&role=employee&page=2&pageSize=1`), 200)
  assert.notEqual(search.items[0].userId, nextPage.items[0].userId)
  assert.equal((await detail(admin, created.userId)).setupPending, true)
  assert.deepEqual(await responseJson(await mutation(admin, '', 'POST', createBody, { key: createKey }), 201), created)
  await error(await mutation(admin, '', 'POST', { ...createBody, firstName: 'Different' }, { key: createKey }), 409, 'IDEMPOTENCY_CONFLICT')
  await error(await mutation(admin, '', 'POST', createBody), 409, 'USERNAME_TAKEN')
  await error(await mutation(admin, '', 'POST', { ...createBody, username: `${username}-different` }), 409, 'EMAIL_TAKEN')
  const operation = await responseJson(await admin.visit(`${origin}/api/admin/operations/${createKey}`), 200)
  assert.equal(operation.state, 'completed')
  const setup = await waitMessage(fixtures, email)
  assertCredentialLinkLifetime(setup)
  const setupLink = actionLink(setup)
  assert.ok(!JSON.stringify(created).includes(setupLink.href))
  const newPassword = randomUUID()
  // A second setup request during the original invitation lifetime is denied.
  await error(await mutation(admin, `/${created.userId}/credential-email`, 'POST', { version: (await detail(admin, created.userId)).version,
    purpose: 'setup', reason: 'Test cooldown' }), 429, 'EMAIL_COOLDOWN')
  await finishPasswordEmail(setup, newPassword)
  await nextSecond()
  const newClient = browser()
  assert.equal(await signIn(newClient, username, newPassword), created.userId)
  const activeNew = await detail(admin, created.userId)
  assert.equal(activeNew.emailVerified, true)
  assert.equal(activeNew.setupPending, false)
  assert.equal(activeNew.role, 'employee')

  const self = await detail(admin, actorProfile.employeeId)
  assert.deepEqual(self.restrictions, ['SELF_PROTECTED'])
  await error(await mutation(admin, `/${self.userId}/status`, 'PUT', { enabled: false, version: self.version, reason: 'Disallowed self change' }), 403, 'SELF_PROTECTED')
  const prior = await detail(admin, targetId)
  const namePatch = { version: prior.version, firstName: 'Changed' }
  assert.equal((await responseJson(await mutation(admin, `/${targetId}/profile`, 'PATCH', namePatch), 200)).state, 'completed')
  assert.equal((await detail(admin, targetId)).firstName, 'Changed')
  await error(await mutation(admin, `/${targetId}/profile`, 'PATCH', namePatch), 409, 'STALE_USER')

  // History and occupancy are fixtures inserted by the database owner. Management
  // must keep past/future reservations, and the already-read notification state.
  const room = `${fixtures.prefix}-room`
  fixtures.rooms.add(room)
  await fixtures.db.query('INSERT INTO rooms (id,name) VALUES ($1,$2)', [room, 'Directory test room'])
  const { rows: bookings } = await fixtures.db.query(`INSERT INTO bookings (room_id, employee_id, starts_at, ends_at, title) VALUES
    ($1,$2,statement_timestamp() - interval '2 days',statement_timestamp() - interval '2 days' + interval '30 minutes','past private title'),
    ($1,$2,statement_timestamp() + interval '2 days',statement_timestamp() + interval '2 days' + interval '30 minutes','future private title') RETURNING id`, [room, targetId])
  await fixtures.db.query('UPDATE notifications SET read_at = clock_timestamp() WHERE booking_id = $1', [bookings[0].id])
  const persisted = async () => (await fixtures.db.query(`SELECT b.*, n.id AS notification_id, n.event_type, n.read_at FROM bookings b
     JOIN notifications n ON n.booking_id = b.id WHERE b.employee_id = $1 ORDER BY b.starts_at`, [targetId])).rows
  const beforeDisable = await persisted()
  const withBookings = await detail(admin, targetId)
  assert.equal(withBookings.futureBookingCount, 1)
  assert.ok(!JSON.stringify(withBookings).includes('private title'))
  const disable = { enabled: false, version: withBookings.version, reason: 'Deactivate disposable employee' }
  assert.equal((await responseJson(await mutation(admin, `/${targetId}/status`, 'PUT', disable), 200)).state, 'completed')
  await revocation(targetBrowser)
  let fresh = await detail(admin, targetId)
  assert.equal(fresh.enabled, false)
  assert.equal(fresh.futureBookingCount, 1)
  assert.deepEqual(await persisted(), beforeDisable)
  const disabledList = await responseJson(await admin.visit(`${directory}?q=${target.username}&status=disabled`), 200)
  assert.equal(disabledList.items[0].userId, targetId)
  assert.equal((await responseJson(await mutation(admin, `/${targetId}/status`, 'PUT', { enabled: true, version: fresh.version,
    reason: 'Reactivate disposable employee' }), 200)).state, 'completed')
  await nextSecond()
  assert.equal(await signIn(targetBrowser, target.username, target.password), targetId)
  const restored = await responseJson(await targetBrowser.visit(`${origin}/api/bookings`), 200)
  assert.ok(JSON.stringify(restored).includes(bookings[1].id))
  assert.deepEqual(await persisted(), beforeDisable)

  fresh = await detail(admin, targetId)
  assert.ok(fresh.allowedActions.includes('promote'))
  assert.equal((await responseJson(await mutation(admin, `/${targetId}/role`, 'PUT', { version: fresh.version, role: 'administrator', reason: 'Verified test manager' }), 200)).state, 'completed')
  await revocation(targetBrowser)
  await nextSecond()
  const targetAdmin = browser()
  assert.equal((await signInAdministrator(targetAdmin, target.username, target.password, 'Promoted OTP')).employeeId, targetId)
  fresh = await detail(admin, targetId)
  assert.equal(fresh.role, 'administrator')
  await error(await mutation(admin, `/${targetId}/credential-email`, 'POST', { version: fresh.version, purpose: 'reset', reason: 'Disallowed administrator reset' }), 403, 'PROTECTED_ACCOUNT')
  await error(await mutation(admin, `/${targetId}/profile`, 'PATCH', { version: fresh.version, firstName: 'Forbidden' }), 403, 'PROTECTED_ACCOUNT')
  assert.equal((await responseJson(await mutation(admin, `/${targetId}/role`, 'PUT', { version: fresh.version, role: 'employee', reason: 'Return to office role' }), 200)).state, 'completed')
  await revocation(targetAdmin)
  assert.equal((await detail(admin, targetId)).role, 'employee')
  await nextSecond()
  assert.equal(await signIn(targetBrowser, target.username, target.password), targetId)
  const changedEmail = `${fixtures.prefix}-replacement@example.test`
  fresh = await detail(admin, targetId)
  assert.equal((await responseJson(await mutation(admin, `/${targetId}/profile`, 'PATCH', { version: fresh.version, email: changedEmail,
    confirmEmailChange: true, reason: 'Verified office address correction' }), 200)).state, 'completed')
  await revocation(targetBrowser)
  fresh = await detail(admin, targetId)
  assert.equal(fresh.email, changedEmail)
  assert.equal(fresh.emailVerified, false)
  assert.ok(fresh.restrictions.includes('EMAIL_VERIFICATION_PENDING'))
  assert.ok((await fixtures.find(target.username)).requiredActions.includes('VERIFY_EMAIL'))
  assert.deepEqual(await persisted(), beforeDisable)

  await nextSecond()
  await verifyReplacement(fixtures, target, changedEmail)
  assert.equal(await signIn(browser(), target.username, target.password), targetId)
  const verifiedReplacement = await detail(admin, targetId)
  assert.equal(verifiedReplacement.emailVerified, true)
  assert.ok(!verifiedReplacement.restrictions.includes('EMAIL_VERIFICATION_PENDING'))

  const resetBrowser = browser()
  const resetId = await signIn(resetBrowser, reset.username, reset.password)
  fixtures.userIds.add(resetId)
  const resetBody = { version: (await detail(admin, resetId)).version, purpose: 'reset', reason: 'Employee requested reset' }
  const resetKey = randomUUID()
  const receipt = await responseJson(await mutation(admin, `/${resetId}/credential-email`, 'POST', resetBody, { key: resetKey }), 200)
  assert.equal(receipt.email, 'requested')
  assert.deepEqual(await responseJson(await mutation(admin, `/${resetId}/credential-email`, 'POST', resetBody, { key: resetKey }), 200), receipt)
  await error(await mutation(admin, `/${resetId}/credential-email`, 'POST', { ...resetBody, version: (await detail(admin, resetId)).version }), 429, 'EMAIL_COOLDOWN')
  assert.equal((await assertProfile(resetBrowser, false)).employeeId, resetId, 'Requesting a reset does not change credentials or automatically revoke sessions')
  const resetEmail = await waitMessage(fixtures, reset.email)
  assertCredentialLinkLifetime(resetEmail)
  const resetPassword = randomUUID()
  await finishPasswordEmail(resetEmail, resetPassword)
  await nextSecond()
  assert.equal(await signIn(browser(), reset.username, resetPassword), resetId)

  // The extension fixes its lifetime at 900 seconds. Use the operator's
  // built-in action endpoint with a short lifetime to verify Keycloak rejects
  // expired tokens without making the integration suite wait 15 minutes.
  const previousMessages = new Set(fixtures.messages)
  assert.equal((await fixtures.operator(`/users/${reset.subject}/execute-actions-email?lifespan=1`, 'PUT', ['UPDATE_PASSWORD'])).status, 204)
  const expiredMessage = await waitMessage(fixtures, reset.email, previousMessages)
  await delay(2000)
  const expiredClient = browser()
  let expiredResponse = await expiredClient.visit(actionLink(expiredMessage))
  for (let attempt = 0; attempt < 4 && [302, 303].includes(expiredResponse.status); attempt++) {
    const next = redirect(expiredResponse, keycloak)
    assert.equal(next.origin, keycloak)
    expiredResponse = await expiredClient.visit(next)
  }
  assert.ok([200, 400, 401].includes(expiredResponse.status))
  const expiredHtml = await expiredResponse.text()
  assert.equal(keycloakAction(expiredHtml, 'kc-passwd-update-form'), null)
  assert.match(expiredHtml, /expired|invalid/i)
  assert.equal(await signIn(browser(), reset.username, resetPassword), resetId)

  const { rows: audits } = await fixtures.db.query('SELECT event, action, details, outcome_code FROM management_audit WHERE actor_id = $1 ORDER BY created_at', [actorProfile.employeeId])
  assert.ok(audits.some(row => row.event === 'intent'))
  assert.ok(audits.some(row => row.event === 'completion'))
  assert.ok(audits.some(row => row.outcome_code === 'STALE_USER'))
  assert.ok(!JSON.stringify(audits).includes('@example.test'))
  assert.ok(!JSON.stringify(audits).includes(newPassword))
  assert.ok(!JSON.stringify(audits).includes(resetPassword))
})

test('booking mail reaches the verified owner after logout and never redirects old events', { timeout: 60_000 }, async t => {
  const fixtures = await fixtureOwner(t)
  const owner = await fixtures.user('mail-owner')
  const employee = browser()
  const id = await signIn(employee, owner.username, owner.password)
  fixtures.userIds.add(id)
  const roomId = fixtures.prefix + '-mail'
  fixtures.rooms.add(roomId)
  await fixtures.db.query("INSERT INTO rooms (id,name) VALUES ($1,'Mail test room')", [roomId])
  const path = origin + '/api/bookings'
  const write = (method, body, key = randomUUID()) => ({
    method, headers: { Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
  })
  const slot = { roomId, date: '2030-01-07', durationMinutes: 30, startTime: '09:00' }
  const create = () => employee.visit(path, write('POST', { ...slot, title: 'Private title' }))
  const booking = await responseJson(await create(), 201)
  assert.equal((await create()).status, 409)
  const move = write('PUT', { ...slot, version: 1, startTime: '10:00' })
  const movePath = path + '/' + booking.id + '/reschedule'
  assert.equal((await employee.visit(movePath, move)).status, 200)
  assert.equal((await employee.visit(movePath, move)).status, 200)
  assert.equal((await employee.visit(path + '/' + booking.id, { method: 'DELETE', headers: { Origin: origin } })).status, 204)
  const logout = await employee.visit(origin + '/api/auth/logout', { method: 'POST', headers: { Origin: origin } })
  assert.equal(logout.status, 303)
  await employee.visit(redirect(logout, origin))
  const messages = []
  for (let index = 0; index < 3; index++) {
    const message = await waitMessage(fixtures, owner.email, fixtures.messages)
    assert.ok(message.Text.includes(origin + '/notifications'))
    assert.ok(message.Text.includes('Mail test room'))
    assert.ok(!message.Text.includes('Private title'))
    messages.push(message)
  }
  assert.deepEqual(messages.map(message => message.Subject).sort(), ['Booking canceled', 'Booking confirmed', 'Booking rescheduled'])
  const moved = messages.find(message => message.Subject === 'Booking rescheduled')
  assert.ok(moved.Text.includes('09:00–09:30'))
  assert.ok(moved.Text.includes('10:00–10:30'))
  const jobs = async () => (await fixtures.db.query(`SELECT j.state FROM booking_email_jobs j
    JOIN booking_events ev ON ev.id=j.event_id WHERE j.employee_id=$1 ORDER BY ev.occurred_at,ev.version`, [id])).rows.map(row => row.state)
  const waitForStates = async expected => {
    for (let attempt = 0; attempt < 40; attempt++) {
      if (JSON.stringify(await jobs()) === JSON.stringify(expected)) return
      await delay(250)
    }
    assert.deepEqual(await jobs(), expected)
  }
  await waitForStates(['accepted', 'accepted', 'accepted'])
  // The worker must be able to send after the browser session has ended.
  await fixtures.db.query(`INSERT INTO bookings(room_id,employee_id,starts_at,ends_at)
    VALUES ($1,$2,'2030-01-07 10:30-04','2030-01-07 11:00-04')`, [roomId, id])
  const afterLogout = await waitMessage(fixtures, owner.email, fixtures.messages)
  assert.equal(afterLogout.Subject, 'Booking confirmed')
  await waitForStates(['accepted', 'accepted', 'accepted', 'accepted'])
  // Hold the next event until the replacement has been verified and bound.
  await fixtures.db.query('BEGIN')
  try {
    await fixtures.db.query(`INSERT INTO bookings(room_id,employee_id,starts_at,ends_at)
      VALUES ($1,$2,'2030-01-07 11:00-04','2030-01-07 11:30-04')`, [roomId, id])
    await fixtures.db.query("UPDATE booking_email_jobs SET due_at=clock_timestamp()+interval '1 hour' WHERE employee_id=$1 AND state='pending'", [id])
    await fixtures.db.query('COMMIT')
  } catch (error) {
    await fixtures.db.query('ROLLBACK')
    throw error
  }
  const replacement = fixtures.prefix + '-mail-new@example.test'
  const manager = await fixtures.user('mail-manager', ['employee', 'administrator'])
  const admin = browser()
  await signInAdministrator(admin, manager.username, manager.password, 'Booking mail admin')
  const profile = await detail(admin, id)
  const changed = await mutation(admin, `/${id}/profile`, 'PATCH', {
    version: profile.version, email: replacement, confirmEmailChange: true, reason: 'Verified mailbox replacement',
  })
  assert.equal((await responseJson(changed, 200)).state, 'completed')
  await nextSecond()
  await verifyReplacement(fixtures, owner, replacement)
  assert.equal(await signIn(browser(), owner.username, owner.password), id)
  await fixtures.db.query("UPDATE booking_email_jobs SET due_at=clock_timestamp() WHERE employee_id=$1 AND state='pending'", [id])
  await waitForStates(['accepted', 'accepted', 'accepted', 'accepted', 'suppressed'])
  const inbox = await responseJson(await request(mailpit + '/api/v1/search?' + new URLSearchParams({ query: 'to:' + replacement })), 200)
  assert.equal(inbox.messages.length, 1, 'Only the credential verification email reached the replacement')
  assert.ok(fixtures.messages.has(inbox.messages[0].ID))
  const next = await signIn(employee, owner.username, owner.password)
  assert.equal(next, id)
  const created = await responseJson(await employee.visit(path, write('POST', { ...slot, startTime: '12:00' })), 201)
  assert.equal((await waitMessage(fixtures, replacement, fixtures.messages)).Subject, 'Booking confirmed')
  const reason = 'Private cancellation reason'
  const cancelled = await admin.visit(`${origin}/api/admin/bookings/${created.id}/cancel`, write('POST', { version: 1, reason }))
  assert.equal(cancelled.status, 200)
  const canceledMessage = await waitMessage(fixtures, replacement, fixtures.messages)
  assert.equal(canceledMessage.Subject, 'Booking canceled')
  assert.match(canceledMessage.Text, /Canceled by administration/)
  assert.ok(!canceledMessage.Text.includes(reason))
  await waitForStates(['accepted', 'accepted', 'accepted', 'accepted', 'suppressed', 'accepted', 'accepted'])
})

test('a due reminder reaches only the opted-in owner without changing the inbox', { timeout: 60_000 }, async t => {
  const fixtures = await fixtureOwner(t)
  const employee = await fixtures.user('reminder-owner')
  const client = browser()
  const id = await signIn(client, employee.username, employee.password)
  const roomId = fixtures.prefix + '-reminder'
  fixtures.rooms.add(roomId)
  await fixtures.db.query("INSERT INTO rooms(id,name) VALUES ($1,'Reminder test room')", [roomId])
  const settings = { version: 1, confirmation: false, cancellation: false, reschedule: false, reminder: true, reminderMinutes: 15 }
  const preferenceUrl = origin + '/api/notifications/preferences'
  const save = body => client.visit(preferenceUrl, {
    method: 'PUT', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  assert.equal((await save(settings)).status, 200)
  const { rows: [booking] } = await fixtures.db.query(`INSERT INTO bookings(room_id,employee_id,starts_at,ends_at,title)
    SELECT $1,$2,start,start+interval '30 minutes','Private title'
    FROM (SELECT clock_timestamp()+interval '15 minutes 3 seconds' AS start) times
    RETURNING id`, [roomId, id])
  const readInbox = async () => responseJson(await client.visit(origin + '/api/notifications'), 200)
  const before = await readInbox()
  assert.equal(before.unreadCount, 1)
  const message = await waitMessage(fixtures, employee.email)
  assert.equal(message.Subject, 'Upcoming booking')
  assert.ok(message.Text.includes('Reminder test room'))
  assert.ok(message.Text.includes(origin + '/notifications'))
  assert.ok(!message.Text.includes('Private title'))
  assert.deepEqual(await readInbox(), before)
  const jobs = async () => (await fixtures.db.query(`SELECT j.state,j.channel FROM booking_email_jobs j
    JOIN booking_events ev ON ev.id=j.event_id WHERE ev.booking_id=$1`, [booking.id])).rows
  for (let attempt = 0; attempt < 20 && (await jobs())[0]?.state !== 'accepted'; attempt++) await delay(100)
  assert.deepEqual(await jobs(), [{ state: 'accepted', channel: 'reminder' }])
  assert.equal((await save({ ...settings, version: 2, reminderMinutes: 60 })).status, 200)
  assert.deepEqual(await jobs(), [{ state: 'accepted', channel: 'reminder' }])
})

test('grouped confirmation reaches only the series owner once with the selected dates', { timeout: 60_000 }, async t => {
  if (process.env.BOOKING_SERIES_ENABLED !== 'true') return t.skip('Series confirmation is disabled')
  const fixtures = await fixtureOwner(t)
  const owner = await fixtures.user('series-owner')
  const other = await fixtures.user('series-other')
  const client = browser(), stranger = browser()
  const id = await signIn(client, owner.username, owner.password)
  await signIn(stranger, other.username, other.password)
  const roomId = fixtures.prefix + '-series'
  fixtures.rooms.add(roomId)
  await fixtures.db.query("INSERT INTO rooms(id,name) VALUES ($1,'Series test room')", [roomId])
  const url = origin + '/api/booking-series'
  const post = (path, body, key = randomUUID()) => client.visit(url + path, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
  })
  const preview = await responseJson(await post('/preview', {
    roomId, firstDate: '2030-01-07', endDate: '2030-01-21', startTime: '10:00',
    durationMinutes: 60, title: 'Private series title',
  }), 200)
  const payload = { previewId: preview.previewId, excludedDates: ['2030-01-14'] }
  const key = randomUUID()
  const receipt = await responseJson(await post('', payload, key), 201)
  assert.deepEqual(await responseJson(await post('', payload, key), 201), receipt)
  const inbox = async browser => responseJson(await browser.visit(origin + '/api/notifications'), 200)
  const { items, unreadCount } = await inbox(client)
  assert.equal(unreadCount, 1)
  assert.equal(items.length, 1)
  assert.equal(items[0].type, 'SERIES_CONFIRMED')
  assert.deepEqual(items[0].dates, ['2030-01-07', '2030-01-21'])
  assert.equal(items[0].count, 2)
  assert.equal(items[0].bookingId, undefined)
  assert.equal(items[0].title, undefined)
  assert.deepEqual((await inbox(stranger)).items, [])
  const mark = (browser, path) => browser.visit(origin + '/api/notifications/' + path, { method: 'PATCH', headers: { Origin: origin } })
  assert.equal((await mark(stranger, items[0].id + '/read')).status, 404)
  assert.equal((await mark(client, 'read-all')).status, 204)
  assert.equal((await inbox(client)).unreadCount, 0)
  assert.equal((await mark(client, items[0].id + '/read')).status, 204)
  const message = await waitMessage(fixtures, owner.email)
  assert.equal(message.Subject, 'Booking series confirmed')
  assert.deepEqual(message.To.map(entry => entry.Address), [owner.email])
  assert.match(message.Text, /2 bookings/)
  assert.match(message.Text, /7 January 2030/)
  assert.match(message.Text, /21 January 2030/)
  assert.doesNotMatch(message.Text, /14 January 2030|Private series title/)
  const jobs = await fixtures.db.query('SELECT channel FROM booking_email_jobs WHERE employee_id=$1', [id])
  assert.deepEqual(jobs.rows, [{ channel: 'email' }])
  for (const email of [owner.email, other.email]) {
    const query = new URLSearchParams({ query: 'to:' + email })
    const result = await responseJson(await request(`${mailpit}/api/v1/search?${query}`), 200)
    const messages = (result.messages ?? []).filter(item => item.To.some(to => to.Address === email))
    for (const item of messages) fixtures.messages.add(item.ID)
    assert.equal(messages.length, email === owner.email ? 1 : 0)
  }
})

test('grouped cancellation waits for the changed member before sending one private message', { timeout: 60_000 }, async t => {
  if (process.env.BOOKING_SERIES_ENABLED !== 'true') return t.skip('Series confirmation is disabled')
  const fixtures = await fixtureOwner(t)
  const owner = await fixtures.user('cancel-owner'), other = await fixtures.user('cancel-stranger')
  const client = browser(), stranger = browser()
  const id = await signIn(client, owner.username, owner.password)
  await signIn(stranger, other.username, other.password)
  const roomId = fixtures.prefix + '-source', destination = fixtures.prefix + '-destination'
  fixtures.rooms.add(roomId)
  fixtures.rooms.add(destination)
  await fixtures.db.query("INSERT INTO rooms(id,name) VALUES ($1,'Source'),($2,'Destination')", [roomId, destination])
  const write = (body, key = randomUUID(), method = 'POST') => ({
    method, headers: { Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(body),
  })
  const url = origin + '/api/booking-series'
  const creation = await responseJson(await client.visit(url + '/preview', write({
    roomId, firstDate: '2030-01-07', endDate: '2030-01-21', startTime: '10:00', durationMinutes: 60, title: 'Private title',
  })), 200)
  const receipt = await responseJson(await client.visit(url, write({ previewId: creation.previewId, excludedDates: ['2030-01-14'] })), 201)
  const detail = url + '/' + receipt.seriesId
  assert.equal((await stranger.visit(detail)).status, 404)
  assert.equal((await stranger.visit(detail + '/cancel-preview', write({}))).status, 404)
  const stale = await responseJson(await client.visit(detail + '/cancel-preview', write({})), 200)
  assert.equal((await stranger.visit(detail + '/cancel', write({ previewId: stale.previewId }))).status, 404)
  assert.equal((await waitMessage(fixtures, owner.email, fixtures.messages)).Subject, 'Booking series confirmed')
  const moved = receipt.bookings.map(booking => booking.bookingId).sort().at(-1)
  const trigger = 'hold_' + randomUUID().replaceAll('-', '')
  // Hold only the fixture owner's next mail job at insertion, before a worker can claim it.
  await fixtures.db.query(`CREATE FUNCTION public.${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN NEW.due_at := clock_timestamp()+interval '1 hour'; RETURN NEW; END $$`)
  try {
    await fixtures.db.query(`CREATE TRIGGER ${trigger} BEFORE INSERT ON public.booking_email_jobs
      FOR EACH ROW WHEN (NEW.employee_id='${id}' AND NEW.channel='email') EXECUTE FUNCTION public.${trigger}()`)
    const response = await client.visit(origin + '/api/bookings/' + moved + '/reschedule', write({
      roomId: destination, version: 1, date: '2030-01-22', startTime: '11:00', durationMinutes: 30,
    }, randomUUID(), 'PUT'))
    assert.equal(response.status, 200)
  } finally {
    await fixtures.db.query(`DROP TRIGGER IF EXISTS ${trigger} ON public.booking_email_jobs`)
    await fixtures.db.query(`DROP FUNCTION public.${trigger}()`)
  }
  const invalid = await responseJson(await client.visit(detail + '/cancel', write({ previewId: stale.previewId })), 409)
  assert.equal(invalid.code, 'PREVIEW_CHANGED')
  const operation = await responseJson(await client.visit(detail + '/cancel-preview', write({})), 200)
  assert.equal(operation.revision, 2)
  assert.equal(operation.targets.find(row => row.bookingId === moved).roomId, destination)
  const cancel = write({ previewId: operation.previewId })
  const canceled = await responseJson(await client.visit(detail + '/cancel', cancel), 200)
  assert.equal(canceled.revision, 3)
  assert.deepEqual(await responseJson(await client.visit(detail + '/cancel', cancel), 200), canceled)
  const series = await responseJson(await client.visit(detail), 200)
  assert.equal(series.entries.filter(entry => entry.booking?.status === 'canceled').length, 2)
  assert.equal(series.entries[1].excluded, true)
  const inbox = await responseJson(await client.visit(origin + '/api/notifications'), 200)
  const group = inbox.items.filter(item => item.type === 'SERIES_CANCELED')
  assert.equal(group.length, 1)
  assert.equal(group[0].count, 2)
  assert.equal(group[0].occurrences.at(-1).roomName, 'Destination')
  assert.ok(!JSON.stringify(group).includes('Private title'))
  assert.equal(inbox.items.filter(item => item.type === 'BOOKING_CANCELED').length, 0)
  const jobs = async () => (await fixtures.db.query(`SELECT j.id,j.state,e.type FROM booking_email_jobs j
    JOIN booking_events e ON e.id=j.event_id WHERE j.employee_id=$1 ORDER BY e.occurred_at`, [id])).rows
  await delay(1500)
  const held = await jobs()
  assert.deepEqual(held.map(row => row.state), ['accepted', 'pending', 'pending'])
  await fixtures.db.query('UPDATE booking_email_jobs SET due_at=clock_timestamp() WHERE id=$1', [held[1].id])
  const query = new URLSearchParams({ query: 'to:' + owner.email })
  let messages = []
  for (let attempt = 0; attempt < 40; attempt++) {
    const result = await responseJson(await request(`${mailpit}/api/v1/search?${query}`), 200)
    messages = (result.messages ?? []).filter(item => item.To.some(to => to.Address === owner.email))
    for (const item of messages) fixtures.messages.add(item.ID)
    if (messages.length >= 3 && (await jobs()).every(row => row.state === 'accepted')) break
    await delay(250)
  }
  assert.deepEqual(messages.map(item => item.Subject).sort(), ['Booking rescheduled', 'Booking series canceled', 'Booking series confirmed'])
  const { rows: attempts } = await fixtures.db.query(`SELECT e.type,a.state FROM booking_email_attempts a
    JOIN booking_email_jobs j ON j.id=a.job_id JOIN booking_events e ON e.id=j.event_id
    WHERE j.employee_id=$1 AND a.state IN ('claimed','accepted') ORDER BY a.recorded_at`, [id])
  assert.deepEqual(attempts.map(row => row.type + ':' + row.state), [
    'BOOKING_CONFIRMED:claimed', 'BOOKING_CONFIRMED:accepted',
    'BOOKING_RESCHEDULED:claimed', 'BOOKING_RESCHEDULED:accepted',
    'BOOKING_CANCELED:claimed', 'BOOKING_CANCELED:accepted',
  ])
  const cancellation = messages.find(item => item.Subject === 'Booking series canceled')
  const message = await responseJson(await request(`${mailpit}/api/v1/message/${cancellation.ID}`), 200)
  assert.equal(message.Subject, 'Booking series canceled')
  assert.deepEqual(message.To.map(entry => entry.Address), [owner.email])
  assert.match(message.Text, /Destination, 22 January 2030, 11:00–11:30/)
  assert.doesNotMatch(message.Text, /Private title|14 January 2030/)
  assert.equal((await jobs()).length, 3)
})
