import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Pool } from 'pg'
import { DirectoryProviderError } from '../apps/api/dist/admin/keycloak-directory.js'
import { ManagementRepository } from '../apps/api/dist/admin/management-repository.js'
import { UserManagementService } from '../apps/api/dist/admin/user-management.service.js'

function identity(username, role = 'employee') {
  const roles = role === 'administrator' ? ['administrator', 'employee'] : ['employee']
  return { subject: randomUUID(), username, firstName: 'Office', lastName: username,
    email: `${username}@example.test`, enabled: true, emailVerified: true, role,
    directRoles: roles, effectiveRoles: roles, requiredActions: [], marker: null, protected: false }
}

class TestDirectory {
  constructor(users) {
    this.users = new Map(users.map(user => [user.subject, structuredClone(user)]))
    this.online = new Map()
    this.emails = []
  }
  async get(id) { return structuredClone(this.users.get(id) ?? null) }
  async list() { return structuredClone([...this.users.values()].filter(user => user.role && !user.protected)) }
  async findByUsername(username) { return structuredClone([...this.users.values()].filter(user => user.username === username)) }
  async findByEmail(email) { return structuredClone([...this.users.values()].filter(user => user.email === email)) }
  async sessions(id) { return this.online.get(id) ?? [] }
  async logout(id) { this.online.delete(id) }
  async createDisabled(input) {
    const user = { ...input, subject: randomUUID(), enabled: false, emailVerified: false,
      role: null, directRoles: [], effectiveRoles: [], requiredActions: ['VERIFY_EMAIL', 'UPDATE_PASSWORD'], protected: false }
    this.users.set(user.subject, user)
    return user.subject
  }
  async assignRole(id, role, assigned) {
    const user = this.users.get(id)
    const roles = new Set(user.directRoles)
    if (assigned) roles.add(role)
    else roles.delete(role)
    user.directRoles = user.effectiveRoles = [...roles].sort()
    user.role = roles.has('administrator') ? 'administrator' : 'employee'
  }
  async update(id, patch) {
    if (this.rejectUpdate) throw new DirectoryProviderError('rejected', 403)
    if (this.beforeUpdate) await this.beforeUpdate()
    Object.assign(this.users.get(id), patch)
    if (this.ambiguousUpdate) throw new DirectoryProviderError('ambiguous')
  }
  async credentialEmail(id, purpose) {
    this.emails.push({ id, purpose })
    if (this.ambiguousEmail) throw new DirectoryProviderError('ambiguous')
  }
}

test('management transactions, policy, idempotency, audit and ambiguous provider writes', { timeout: 30_000 }, async () => {
  const ownerUrl = process.env.DATABASE_URL
  assert.ok(ownerUrl, 'Use the disposable verification database owner URL.')
  const runtimeUrl = new URL(ownerUrl)
  runtimeUrl.username = 'room_booking_app'
  runtimeUrl.password = process.env.APP_DB_PASSWORD ?? 'room_booking_app_dev'
  const owner = new Pool({ connectionString: ownerUrl })
  process.env.DATABASE_URL = process.env.TEST_RUNTIME_DATABASE_URL ?? runtimeUrl.href
  const repository = new ManagementRepository()
  process.env.DATABASE_URL = ownerUrl
  const issuer = `https://directory-test.example.test/${randomUUID()}`
  const admin = identity('admin-one', 'administrator')
  const target = identity('employee-one')
  const otherAdmin = identity('admin-two', 'administrator')
  const directory = new TestDirectory([admin, target, otherAdmin])
  const service = new UserManagementService({ directoryEnabled: true, operationKey: Buffer.alloc(32, 42).toString('base64') }, directory, repository)
  try {
    const locals = await repository.inventory(issuer, [admin.subject, target.subject, otherAdmin.subject])
    const id = subject => locals.find(user => user.subject === subject).id
    const actor = { employeeId: id(admin.subject), role: 'administrator', sessionId: randomUUID(), generation: 0,
      issuer, subject: admin.subject, providerSid: randomUUID(), expiresAt: Date.now() + 60_000 }
    await owner.query(`UPDATE employees SET access_role = 'administrator', last_admin_generation = access_generation,
      last_verified_sign_in_at = clock_timestamp() WHERE id = ANY($1::uuid[])`, [[actor.employeeId, id(otherAdmin.subject)]])
    await owner.query(`UPDATE employees SET access_role = 'employee', last_verified_sign_in_at = clock_timestamp() WHERE id = $1`, [id(target.subject)])
    await owner.query("INSERT INTO app_sessions (sid, sess, expire) VALUES ($1, $2, clock_timestamp() + interval '1 minute')", [actor.sessionId,
      { employeeId: actor.employeeId, issuer, subject: actor.subject, generation: 0, expiresAt: actor.expiresAt, verified: true }])
    directory.online.set(actor.subject, [actor.providerSid])
    const list = await service.list(actor, { page: 1, pageSize: 20 })
    assert.equal(list.total, 3)
    assert.equal((await service.list(actor, { page: 1, pageSize: 20, role: 'employee' })).total, 1)
    assert.equal((await service.detail(actor, actor.employeeId)).restrictions[0], 'SELF_PROTECTED')
    const employeeId = id(target.subject)
    const detail = () => service.detail(actor, employeeId)
    const initial = await detail()
    const changeName = { action: 'profile', userId: employeeId, version: initial.version, firstName: 'Updated' }
    const key = randomUUID()
    let result = await service.command(actor, key, changeName)
    assert.equal(result.status, 200)
    assert.equal((await detail()).firstName, 'Updated')
    assert.deepEqual(await service.command(actor, key, changeName), result)
    await assert.rejects(service.command(actor, key, { ...changeName, firstName: 'Different' }), { code: 'IDEMPOTENCY_CONFLICT' })
    result = await service.command(actor, randomUUID(), changeName)
    assert.equal(result.body.code, 'STALE_USER')
    const disable = { action: 'status', userId: employeeId, version: (await detail()).version, enabled: false, reason: 'Account disabled for test' }
    directory.online.set(target.subject, ['old-provider-session'])
    await owner.query("INSERT INTO app_sessions (sid, sess, expire) VALUES ($1, $2, clock_timestamp() + interval '1 minute')", [randomUUID(), { employeeId }])
    result = await service.command(actor, randomUUID(), disable)
    assert.equal(result.status, 200)
    assert.equal((await detail()).enabled, false)
    assert.equal((await repository.localById(employeeId)).blocked, true)
    assert.equal((await owner.query("SELECT 1 FROM app_sessions WHERE sess->>'employeeId' = $1", [employeeId])).rowCount, 0)
    assert.deepEqual(await directory.sessions(target.subject), [])
    result = await service.command(actor, randomUUID(), { ...disable, enabled: true, version: (await detail()).version })
    assert.equal(result.status, 200)
    assert.equal((await repository.localById(employeeId)).blocked, false)
    directory.rejectUpdate = true
    result = await service.command(actor, randomUUID(), { ...disable, version: (await detail()).version })
    assert.equal(result.status, 502)
    assert.equal((await repository.localById(employeeId)).blocked, false)
    assert.equal((await directory.get(target.subject)).enabled, true)
    assert.equal(await repository.activeOperation(), null)
    directory.rejectUpdate = false
    const roleChange = { action: 'role', userId: employeeId, role: 'administrator', version: (await detail()).version,
      reason: 'Verified office lead eligibility' }
    result = await service.command(actor, randomUUID(), roleChange)
    assert.equal(result.status, 200)
    assert.equal((await detail()).role, 'administrator')
    assert.equal((await service.command(actor, randomUUID(), { action: 'credential-email', userId: employeeId,
      purpose: 'reset', version: (await detail()).version, reason: 'Attempted admin reset' })).body.code, 'PROTECTED_ACCOUNT')
    result = await service.command(actor, randomUUID(), { ...roleChange, role: 'employee', version: (await detail()).version })
    assert.equal(result.status, 200)
    assert.equal((await detail()).role, 'employee')
    directory.users.get(admin.subject).emailVerified = false
    const secondAdmin = await service.detail(actor, id(otherAdmin.subject))
    assert.ok(secondAdmin.restrictions.includes('LAST_ADMIN'))
    assert.equal((await service.command(actor, randomUUID(), { action: 'role', userId: secondAdmin.userId,
      role: 'employee', version: secondAdmin.version, reason: 'Attempted last administrator loss' })).body.code, 'LAST_ADMIN')
    directory.users.get(admin.subject).emailVerified = true
    const create = { action: 'create', username: 'new-employee', firstName: 'New', lastName: 'Employee', email: 'new@example.test' }
    const createKey = randomUUID()
    result = await service.command(actor, createKey, create)
    assert.equal(result.status, 201)
    assert.equal(result.body.email, 'requested')
    const createdId = result.body.userId
    assert.equal((await service.detail(actor, createdId)).setupPending, true)
    assert.deepEqual(await service.command(actor, createKey, create), result)
    assert.equal(directory.emails.length, 1)
    assert.equal((await service.command(actor, randomUUID(), create)).body.code, 'USERNAME_TAKEN')
    assert.equal((await service.command(actor, randomUUID(), { ...create, username: 'different-username' })).body.code, 'EMAIL_TAKEN')
    result = await service.command(actor, randomUUID(), { action: 'credential-email', userId: employeeId,
      purpose: 'reset', version: (await detail()).version, reason: 'Employee requested reset' })
    assert.equal(result.body.email, 'requested')
    assert.equal((await service.command(actor, randomUUID(), { action: 'credential-email', userId: employeeId,
      purpose: 'reset', version: (await detail()).version, reason: 'Employee requested reset again' })).status, 429)

    // A lost SMTP acknowledgement must not trigger a resend or silently lift
    // the restrictions when the previous link's lifetime is uncertain.
    await owner.query("UPDATE employees SET credential_email_until = clock_timestamp() - interval '1 second' WHERE id = $1", [createdId])
    directory.ambiguousEmail = true
    const emailKey = randomUUID()
    const emailIntent = { action: 'credential-email', userId: createdId, purpose: 'setup',
      version: (await service.detail(actor, createdId)).version, reason: 'Resend expired setup invitation' }
    const unknownEmail = await service.command(actor, emailKey, emailIntent)
    assert.equal(unknownEmail.status, 200)
    assert.equal(unknownEmail.body.email, 'unknown')
    assert.equal((await repository.localById(createdId)).emailUncertain, true)
    assert.deepEqual(await service.command(actor, emailKey, emailIntent), unknownEmail)
    assert.equal(directory.emails.filter(entry => entry.purpose === 'setup').length, 2)
    assert.equal((await service.command(actor, randomUUID(), { ...emailIntent,
      version: (await service.detail(actor, createdId)).version })).status, 429)
    await repository.releaseEmailHold(createdId, 'Confirmed provider and SMTP quiescence')
    const released = await repository.localById(createdId)
    assert.equal(released.emailUncertain, false)
    assert.ok(released.credentialEmailUntil > new Date())
    directory.ambiguousEmail = false

    // A timeout after a provider write must preserve the local block and the
    // durable coordination lock until the observed state can be reconciled.
    directory.ambiguousUpdate = true
    const ambiguousKey = randomUUID()
    const ambiguous = { ...disable, version: (await detail()).version }
    result = await service.command(actor, ambiguousKey, ambiguous)
    assert.equal(result.status, 202)
    assert.equal(result.body.state, 'needs_review')
    assert.equal((await repository.localById(employeeId)).blocked, true)
    assert.equal((await directory.get(target.subject)).enabled, false)
    await assert.rejects(service.command(actor, randomUUID(), create), { code: 'CHANGE_IN_PROGRESS' })
    const active = await repository.activeOperation()
    assert.equal(active.operationId, ambiguousKey)
    await repository.reconcile(active, { state: 'completed', httpStatus: 200, receipt: { ...result.body, state: 'completed' },
      target: { id: employeeId, role: 'employee', blocked: true, accessTransition: true }, reason: 'Verified isolated test result' })
    assert.equal((await service.command(actor, ambiguousKey, ambiguous)).status, 200)

    // Recover a lease that expires while a provider request is still executing.
    // No other writer can reserve a command even after the lease expires.
    directory.ambiguousUpdate = false
    await owner.query("UPDATE employees SET credential_email_until = clock_timestamp() - interval '1 second' WHERE id = $1", [employeeId])
    let entered, release
    const dispatched = new Promise(resolve => { entered = resolve })
    const response = new Promise(resolve => { release = resolve })
    directory.beforeUpdate = async () => { entered(); await response }
    const delayedKey = randomUUID()
    const delayed = service.command(actor, delayedKey, { ...disable, enabled: true, version: (await detail()).version })
    try {
      await Promise.race([dispatched, delayed.then(result => { throw new Error(`Provider write did not dispatch (${result.status}).`) })])
      const pending = await repository.activeOperation()
      assert.equal(pending.operationId, delayedKey)
      await owner.query("UPDATE management_operations SET lease_until = clock_timestamp() - interval '1 second' WHERE internal_id = $1", [pending.internalId])
      assert.deepEqual(await repository.recoverAbandoned(), { failed: 0, needsReview: 1 })
      assert.equal((await repository.localById(employeeId)).blocked, true)
      await assert.rejects(service.command(actor, randomUUID(), create), { code: 'CHANGE_IN_PROGRESS' })
    } finally {
      release()
    }
    assert.equal((await delayed).status, 202)
    assert.equal((await directory.get(target.subject)).enabled, true)
    const review = await repository.activeOperation()
    assert.equal(review.state, 'needs_review')
    const local = await repository.localById(employeeId)
    await repository.reconcile(review, { state: 'completed', httpStatus: 200,
      receipt: { operationId: delayedKey, userId: employeeId, state: 'completed', email: null },
      target: { id: employeeId, generation: local.generation, role: 'employee', blocked: false, accessTransition: true },
      reason: 'Confirmed delayed write and provider quiescence' })
    assert.equal((await repository.localById(employeeId)).blocked, false)

    const audit = await owner.query('SELECT event, details FROM management_audit WHERE actor_id = $1 ORDER BY created_at', [actor.employeeId])
    assert.ok(audit.rows.some(row => row.event === 'intent'))
    assert.ok(audit.rows.some(row => row.event === 'partial'))
    assert.ok(audit.rows.some(row => row.event === 'completion'))
    assert.ok(!JSON.stringify(audit.rows).includes('example.test'))
    const runtime = new Pool({ connectionString: process.env.TEST_RUNTIME_DATABASE_URL ?? runtimeUrl.href })
    try {
      await assert.rejects(runtime.query('UPDATE management_audit SET reason = NULL WHERE false'), { code: '42501' })
      await assert.rejects(runtime.query('DELETE FROM management_audit WHERE false'), { code: '42501' })
      await assert.rejects(runtime.query('SELECT employee_id FROM bookings LIMIT 1'), { code: '42501' })
    } finally {
      await runtime.end()
    }
  } finally {
    await repository.onApplicationShutdown()
    await owner.query(`UPDATE management_coordination SET active_operation = NULL WHERE active_operation IN
      (SELECT internal_id FROM management_operations WHERE actor_id IN (SELECT id FROM employees WHERE oidc_issuer = $1))`, [issuer])
    await owner.query(`DELETE FROM management_audit WHERE operation_id IN
      (SELECT operation_id FROM management_operations WHERE actor_id IN (SELECT id FROM employees WHERE oidc_issuer = $1))
      OR target_id IN (SELECT id FROM employees WHERE oidc_issuer = $1)`, [issuer])
    await owner.query('DELETE FROM management_operations WHERE actor_id IN (SELECT id FROM employees WHERE oidc_issuer = $1)', [issuer])
    await owner.query("DELETE FROM app_sessions WHERE sess->>'employeeId' IN (SELECT id::text FROM employees WHERE oidc_issuer = $1)", [issuer])
    await owner.query('DELETE FROM employees WHERE oidc_issuer = $1', [issuer])
    await owner.end()
  }
})
