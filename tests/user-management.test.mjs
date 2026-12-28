import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { deleteFixtureRooms } from './room-fixtures.mjs'
import { Pool } from 'pg'
import { AuthStore } from '../apps/api/dist/auth/auth-store.js'
import { DirectoryProviderError } from '../apps/api/dist/admin/keycloak-directory.js'
import { ManagementRepository } from '../apps/api/dist/admin/management-repository.js'
import { UserManagementService } from '../apps/api/dist/admin/user-management.service.js'
import { resolveManagementOperation } from '../apps/api/dist/admin/operator-recovery.js'
import { openRecovery, sealRecovery } from '../apps/api/dist/admin/management-crypto.js'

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
  failAt(action, stage) {
    if (this.fault?.action === action && this.fault.stage === stage) throw new DirectoryProviderError(this.fault.kind ?? 'ambiguous')
  }
  async logout(id) {
    this.failAt('logout', 'before')
    this.online.delete(id)
    this.failAt('logout', 'after')
  }
  async createDisabled(input) {
    this.failAt('create', 'before')
    const user = { ...input, subject: randomUUID(), enabled: false, emailVerified: false,
      role: null, directRoles: [], effectiveRoles: [], requiredActions: ['VERIFY_EMAIL', 'UPDATE_PASSWORD'], protected: false }
    this.users.set(user.subject, user)
    this.failAt('create', 'after')
    return user.subject
  }
  async assignRole(id, role, assigned) {
    this.failAt('role', 'before')
    const user = this.users.get(id)
    const roles = new Set(user.directRoles)
    if (assigned) roles.add(role)
    else roles.delete(role)
    user.directRoles = user.effectiveRoles = [...roles].sort()
    user.role = roles.has('administrator') ? 'administrator' : 'employee'
    this.failAt('role', 'after')
  }
  async update(id, patch) {
    const action = 'enabled' in patch ? 'status' : 'profile'
    this.failAt(action, 'before')
    if (this.rejectUpdate) throw new DirectoryProviderError('rejected', 403)
    if (this.beforeUpdate) await this.beforeUpdate()
    Object.assign(this.users.get(id), patch)
    this.failAt(action, 'after')
    if (this.ambiguousUpdate) throw new DirectoryProviderError('ambiguous')
  }
  async credentialEmail(id, purpose) {
    this.failAt('credential-email', 'before')
    this.emails.push({ id, purpose })
    this.failAt('credential-email', 'after')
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
  const secondRepository = new ManagementRepository()
  process.env.DATABASE_URL = ownerUrl
  const issuer = `https://directory-test.example.test/${randomUUID()}`
  const admin = identity('admin-one', 'administrator')
  const target = identity('employee-one')
  const otherAdmin = identity('admin-two', 'administrator')
  const directory = new TestDirectory([admin, target, otherAdmin])
  const service = new UserManagementService({ directoryEnabled: true, operationKey: Buffer.alloc(32, 42).toString('base64') }, directory, repository)
  const secondService = new UserManagementService({ directoryEnabled: true, operationKey: Buffer.alloc(32, 42).toString('base64') }, directory, secondRepository)
  try {
    const locals = await repository.inventory(issuer, [admin.subject, target.subject, otherAdmin.subject])
    const id = subject => locals.find(user => user.subject === subject).id
    const actor = { employeeId: id(admin.subject), role: 'administrator', sessionId: randomUUID(), generation: 0,
      issuer, subject: admin.subject, providerSid: randomUUID(), expiresAt: Date.now() + 60_000 }
    const otherActor = { ...actor, employeeId: id(otherAdmin.subject), subject: otherAdmin.subject,
      sessionId: randomUUID(), providerSid: randomUUID() }
    await owner.query(`UPDATE employees SET access_role = 'administrator', last_admin_generation = access_generation,
      last_verified_sign_in_at = clock_timestamp() WHERE id = ANY($1::uuid[])`, [[actor.employeeId, id(otherAdmin.subject)]])
    await owner.query(`UPDATE employees SET access_role = 'employee', last_verified_sign_in_at = clock_timestamp() WHERE id = $1`, [id(target.subject)])
    await owner.query("INSERT INTO app_sessions (sid, sess, expire) VALUES ($1, $2, clock_timestamp() + interval '1 minute')", [actor.sessionId,
      { employeeId: actor.employeeId, issuer, subject: actor.subject, generation: 0, expiresAt: actor.expiresAt, verified: true }])
    directory.online.set(actor.subject, [actor.providerSid])
    await owner.query("INSERT INTO app_sessions (sid, sess, expire) VALUES ($1, $2, clock_timestamp() + interval '1 minute')", [otherActor.sessionId,
      { employeeId: otherActor.employeeId, issuer, subject: otherActor.subject, generation: 0, expiresAt: otherActor.expiresAt, verified: true }])
    directory.online.set(otherActor.subject, [otherActor.providerSid])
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
    directory.users.get(admin.subject).protected = true
    await assert.rejects(service.operation(actor, key), { code: 'AUTHENTICATION_REQUIRED' })
    await assert.rejects(service.command(actor, key, changeName), { code: 'AUTHENTICATION_REQUIRED' })
    directory.users.get(admin.subject).protected = false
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
      const competing = { action: 'status', userId: actor.employeeId, version: (await secondService.detail(otherActor, actor.employeeId)).version,
        enabled: false, reason: 'Competing administrator change' }
      await assert.rejects(secondService.command(otherActor, randomUUID(), competing), { code: 'CHANGE_IN_PROGRESS' })
      await owner.query("UPDATE management_operations SET lease_until = clock_timestamp() - interval '1 second' WHERE internal_id = $1", [pending.internalId])
      assert.deepEqual(await repository.recoverAbandoned(), { failed: 0, needsReview: 1 })
      assert.equal((await repository.localById(employeeId)).blocked, true)
      await assert.rejects(secondService.command(otherActor, randomUUID(), competing), { code: 'CHANGE_IN_PROGRESS' })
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

    // Recover an interrupted invitation after the employee has already acted
    // on the delivered message. Preserve the identity and email uncertainty.
    const recoveryKey = Buffer.alloc(32, 42)
    const recoveredCreate = { ...create, username: 'recovered-employee', email: 'recovered@example.test' }
    const reservation = await repository.reserve(actor, { operationId: randomUUID(), fingerprint: 'create-recovery',
      action: 'create', targetId: null, encryptedPayload: sealRecovery(recoveryKey, { command: recoveredCreate }) })
    const op = reservation.operation
    await repository.prepare(op, actor, null, { block: false })
    const subject = await directory.createDisabled({ username: recoveredCreate.username, email: recoveredCreate.email,
      firstName: recoveredCreate.firstName, lastName: recoveredCreate.lastName, marker: op.marker })
    await directory.assignRole(subject, 'employee', true)
    const bound = await repository.bindCreated(op, issuer, subject)
    await directory.update(subject, { enabled: true })
    const recoveryData = { command: recoveredCreate, subject, created: await directory.get(subject) }
    await repository.phase(op, 'dispatching:credential-email', bound.id, sealRecovery(recoveryKey, recoveryData))
    await owner.query("UPDATE management_operations SET lease_until = clock_timestamp() - interval '1 second' WHERE internal_id = $1", [op.internalId])
    await repository.recoverAbandoned()
    const abandonedCreate = await repository.activeOperation()
    await directory.update(subject, { emailVerified: true, requiredActions: ['CONFIGURE_TOTP'] })
    await assert.rejects(resolveManagementOperation(directory, repository, abandonedCreate, recoveryData, issuer, 'complete', 'Verified test recovery'),
      /unexpected verification or password action state/)
    await directory.update(subject, { requiredActions: [] })
    const reconciledCreate = await resolveManagementOperation(directory, repository, abandonedCreate, recoveryData, issuer, 'complete', 'Verified test recovery')
    assert.equal(reconciledCreate.receipt.email, 'unknown')
    const recoveredLocal = await repository.localById(bound.id)
    assert.equal(recoveredLocal.blocked, false)
    assert.equal(recoveredLocal.setupPending, true)
    assert.equal(recoveredLocal.emailUncertain, true)

    const resendLocal = await repository.localById(createdId)
    const resendTarget = await directory.get(resendLocal.subject)
    const resendIntent = { action: 'credential-email', userId: createdId, version: 'test-version', purpose: 'setup', reason: 'Recover resend test' }
    const resendData = { command: resendIntent, before: { local: resendLocal, provider: resendTarget } }
    const resend = (await repository.reserve(actor, { operationId: randomUUID(), fingerprint: 'resend-recovery',
      action: resendIntent.action, targetId: createdId, encryptedPayload: sealRecovery(recoveryKey, resendData) })).operation
    await repository.prepare(resend, actor, { id: createdId, generation: resendLocal.generation, revision: resendLocal.revision,
      blocked: resendLocal.blocked }, { block: false })
    await repository.phase(resend, 'dispatching:credential-email', createdId)
    await owner.query("UPDATE management_operations SET lease_until = clock_timestamp() - interval '1 second' WHERE internal_id = $1", [resend.internalId])
    await repository.recoverAbandoned()
    await directory.update(resendLocal.subject, { emailVerified: true, requiredActions: [] })
    const reconciledResend = await resolveManagementOperation(directory, repository, await repository.activeOperation(), resendData,
      issuer, 'complete', 'Verified completed setup actions')
    assert.equal(reconciledResend.receipt.email, 'unknown')
    assert.equal((await repository.localById(createdId)).emailUncertain, true)

    // Exercise the uncertainty boundary at every write in provisioning. The
    // operator either proves that no identity exists or preserves the exact
    // marked identity while completing the still-missing provider steps.
    for (const action of ['create', 'role', 'status']) {
      for (const stage of ['before', 'after']) {
        const command = { ...create, username: `fault-${action}-${stage}`, email: `fault-${action}-${stage}@example.test` }
        const operationId = randomUUID()
        directory.fault = { action, stage }
        const outcome = await service.command(actor, operationId, command)
        directory.fault = undefined
        assert.equal(outcome.status, 202)
        assert.equal(outcome.body.state, 'needs_review')
        const operation = await repository.activeOperation()
        const recovery = openRecovery(recoveryKey, operation.encryptedPayload)
        const [user] = await directory.findByUsername(command.username)
        if (user) {
          assert.equal(user.marker, operation.marker)
          if (operation.targetId) assert.equal((await repository.localById(operation.targetId)).blocked, true)
          else assert.equal(user.enabled, false)
          await assert.rejects(resolveManagementOperation(directory, repository, operation, recovery, issuer, 'fail', 'Verified test failure'),
            /must be reconciled/)
          if (user.role === null) await directory.assignRole(user.subject, 'employee', true)
          if (!user.enabled) await directory.update(user.subject, { enabled: true })
          const recovered = await resolveManagementOperation(directory, repository, operation, recovery, issuer, 'complete', 'Verified partial creation')
          assert.equal(recovered.receipt.email, 'failed')
          assert.equal((await repository.localById(recovered.targetId)).setupPending, true)
          assert.equal((await service.command(actor, operationId, command)).status, 201)
          assert.equal((await directory.findByUsername(command.username)).length, 1)
        } else {
          assert.equal(action, 'create')
          assert.equal(stage, 'before')
          await resolveManagementOperation(directory, repository, operation, recovery, issuer, 'fail', 'Verified no provider identity')
          assert.equal((await service.command(actor, operationId, command)).status, 503)
        }
      }
    }

    for (const stage of ['before', 'after']) {
      const edit = { action: 'profile', userId: employeeId, version: (await detail()).version, firstName: `Profile ${stage}` }
      directory.fault = { action: 'profile', stage }
      const editId = randomUUID()
      assert.equal((await service.command(actor, editId, edit)).status, 202)
      directory.fault = undefined
      const operation = await repository.activeOperation()
      const recovery = openRecovery(recoveryKey, operation.encryptedPayload)
      assert.equal((await repository.localById(employeeId)).blocked, false)
      await resolveManagementOperation(directory, repository, operation, recovery, issuer, stage === 'before' ? 'fail' : 'complete', 'Verified profile state')
      assert.equal((await service.command(actor, editId, edit)).status, stage === 'before' ? 503 : 200)

      const promotion = { ...roleChange, version: (await detail()).version }
      directory.fault = { action: 'role', stage }
      const promotionId = randomUUID()
      assert.equal((await service.command(actor, promotionId, promotion)).status, 202)
      directory.fault = undefined
      const promotionOperation = await repository.activeOperation()
      assert.equal((await repository.localById(employeeId)).blocked, true)
      await resolveManagementOperation(directory, repository, promotionOperation, openRecovery(recoveryKey, promotionOperation.encryptedPayload),
        issuer, stage === 'before' ? 'fail' : 'complete', 'Verified role state')
      assert.equal((await service.command(actor, promotionId, promotion)).status, stage === 'before' ? 503 : 200)
      if (stage === 'after') {
        assert.equal((await service.command(actor, randomUUID(), { ...promotion, role: 'employee', version: (await detail()).version })).status, 200)
      }

      directory.online.set(target.subject, ['session-before-logout'])
      const deactivate = { ...disable, version: (await detail()).version }
      directory.fault = { action: 'logout', stage }
      const disableId = randomUUID()
      assert.equal((await service.command(actor, disableId, deactivate)).status, 202)
      directory.fault = undefined
      const logoutOperation = await repository.activeOperation()
      const logoutRecovery = openRecovery(recoveryKey, logoutOperation.encryptedPayload)
      assert.equal((await repository.localById(employeeId)).blocked, true)
      if (stage === 'before') {
        await assert.rejects(resolveManagementOperation(directory, repository, logoutOperation, logoutRecovery, issuer, 'complete', 'Verified disable state'),
          /end all affected provider sessions/)
        await directory.logout(target.subject)
      }
      await resolveManagementOperation(directory, repository, logoutOperation, logoutRecovery, issuer, 'complete', 'Verified provider logout')
      assert.equal((await service.command(actor, disableId, deactivate)).status, 200)
      assert.equal((await service.command(actor, randomUUID(), { ...deactivate, enabled: true, version: (await detail()).version })).status, 200)
    }
    directory.fault = { action: 'credential-email', stage: 'before', kind: 'rejected' }
    const mailFailure = await service.command(actor, randomUUID(), { action: 'credential-email', userId: employeeId,
      purpose: 'reset', version: (await detail()).version, reason: 'Provider rejected email' })
    directory.fault = undefined
    assert.equal(mailFailure.status, 502)
    assert.equal(mailFailure.body.code, 'EMAIL_REQUEST_FAILED')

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
    await Promise.all([repository.onApplicationShutdown(), secondRepository.onApplicationShutdown()])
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

test('incomplete login metadata preserves a pending mail binding without completing setup', async t => {
  const ownerUrl = process.env.DATABASE_URL
  const owner = new Pool({ connectionString: ownerUrl })
  const runtime = new URL(ownerUrl)
  runtime.username = 'room_booking_app'
  runtime.password = process.env.APP_DB_PASSWORD ?? 'room_booking_app_dev'
  process.env.DATABASE_URL = process.env.TEST_RUNTIME_DATABASE_URL ?? runtime.href
  const store = new AuthStore({ sessionSecret: randomUUID() })
  process.env.DATABASE_URL = ownerUrl
  const actor = { employeeId: randomUUID(), subject: randomUUID(), sessionId: randomUUID(),
    issuer: 'https://identity.example.test', generation: 0, role: 'employee', expiresAt: Date.now() + 60_000 }
  const roomId = 'mail-' + randomUUID()
  t.after(async () => {
    await store.onApplicationShutdown()
    await owner.query('DELETE FROM bookings WHERE employee_id=$1', [actor.employeeId])
    await deleteFixtureRooms(owner, [roomId])
    await owner.query('DELETE FROM app_sessions WHERE sid=$1', [actor.sessionId])
    await owner.query('DELETE FROM employees WHERE id=$1', [actor.employeeId])
    await owner.end()
  })
  await owner.query(`INSERT INTO employees(id,oidc_issuer,oidc_subject,setup_pending,email_reverification_pending)
    VALUES ($1,$2,$3,true,true)`, [actor.employeeId, actor.issuer, actor.subject])
  await owner.query("INSERT INTO rooms(id,name) VALUES ($1,'Mailbox test')", [roomId])
  const login = async verified => {
    await owner.query(`INSERT INTO app_sessions(sid,sess,expire) VALUES ($1,$2,clock_timestamp()+interval '1 minute')
      ON CONFLICT (sid) DO UPDATE SET sess=excluded.sess`, [actor.sessionId, { ...actor, verified: false }])
    assert.equal(await store.completeLogin(actor, { startedAt: new Date() }, Date.now() / 1000,
      verified, 'owner@example.test', 'client-uuid'), true)
  }
  const state = async () => (await owner.query(`SELECT recipient_digest,recipient_revision,recipient_client_id,
    setup_pending,email_reverification_pending,last_verified_sign_in_at FROM employees WHERE id=$1`, [actor.employeeId])).rows[0]
  await login(undefined)
  const pending = await state()
  assert.equal(pending.setup_pending, true)
  assert.equal(pending.email_reverification_pending, true)
  assert.equal(pending.last_verified_sign_in_at, null)
  assert.equal(pending.recipient_digest, null)
  await login(true)
  const verified = await state()
  assert.ok(verified.recipient_digest)
  assert.equal(verified.setup_pending, false)
  assert.equal(verified.email_reverification_pending, false)
  // Keep the fixture pending even when the Compose worker is active.
  const client = await owner.connect()
  try {
    await client.query('BEGIN')
    await client.query(`INSERT INTO bookings(room_id,employee_id,starts_at,ends_at)
      VALUES ($1,$2,'2030-01-07 09:00-04','2030-01-07 09:30-04')`, [roomId, actor.employeeId])
    await client.query("UPDATE booking_email_jobs SET due_at=clock_timestamp()+interval '1 hour' WHERE employee_id=$1",
      [actor.employeeId])
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  await login(undefined)
  assert.deepEqual(await state(), verified)
  const { rows: [job] } = await owner.query('SELECT state,recipient_revision FROM booking_email_jobs WHERE employee_id=$1', [actor.employeeId])
  assert.deepEqual(job, { state: 'pending', recipient_revision: verified.recipient_revision })
  await login(false)
  const invalid = await state()
  assert.equal(invalid.recipient_digest, null)
  assert.equal(invalid.recipient_client_id, null)
  assert.ok(invalid.recipient_revision > job.recipient_revision)
})
