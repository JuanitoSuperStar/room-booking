import React from 'react'
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { MemoryRouter } from 'react-router-dom'
import type { DirectoryDetail, DirectoryUser, OperationReceipt, UserAction, UserRestriction } from '../src/features/admin/adminApi'
import { ADMIN_REQUEST_TIMEOUT_MS, AdminApiError, executeUserCommand, listUsers } from '../src/features/admin/adminApi'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:5173' })
dom.window.scrollTo = () => {}
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false }
const { act, render, screen, fireEvent, within, waitFor, cleanup } = await import('@testing-library/react')
const { App } = await import('../src/app/App')
const originalFetch = globalThis.fetch
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; window.sessionStorage.clear(); window.localStorage.clear() })
after(() => dom.window.close())

const actorId = '10000000-0000-4000-8000-000000000001'
const anaId = '10000000-0000-4000-8000-000000000002'
const mateoId = '10000000-0000-4000-8000-000000000003'
const setupId = '10000000-0000-4000-8000-000000000004'
const administrator = { employeeId: actorId, displayName: 'Valeria Mendoza', roles: ['employee', 'administrator'], permissions: ['users:read', 'users:manage', 'rooms:read', 'rooms:manage', 'schedules:read', 'schedules:manage', 'bookings:read', 'bookings:cancel', 'audit:read'] }
const employee = { employeeId: actorId, displayName: 'Valeria Mendoza', roles: ['employee'], permissions: [] }
function person(userId: string, username: string, firstName: string, lastName: string, rest: Partial<DirectoryDetail> = {}): DirectoryDetail {
  return { userId, username, firstName, lastName, email: `${username}@example.test`, emailVerified: true, enabled: true,
    role: 'employee', setupPending: false, version: 'v1', futureBookingCount: 2, allowedActions: [], restrictions: [], ...rest }
}
function allowed(user: DirectoryDetail) {
  const actions: UserAction[] = [], restrictions: UserRestriction[] = []
  if (user.userId === actorId) return { ...user, allowedActions: [], restrictions: ['SELF_PROTECTED'] as UserRestriction[] }
  actions.push(user.enabled ? 'disable' : 'enable')
  if (user.role === 'administrator') actions.push('demote')
  else {
    actions.push('editName')
    if (!user.setupPending && user.emailVerified) actions.push('changeEmail')
    if (user.enabled && user.setupPending) actions.push('resendSetup')
    else if (user.enabled && user.emailVerified) actions.push('promote', 'sendReset')
  }
  if (user.setupPending) restrictions.push('SETUP_PENDING')
  if (!user.emailVerified) restrictions.push('EMAIL_VERIFICATION_PENDING')
  return { ...user, allowedActions: actions, restrictions }
}
const fixtures = [person(actorId, 'valeria', 'Valeria', 'Mendoza', { role: 'administrator' }), person(anaId, 'ana.rivera', 'Ana', 'Rivera'),
  person(mateoId, 'mateo', 'Mateo', 'Quispe', { role: 'administrator', enabled: false }),
  person(setupId, 'diego', 'Diego', 'Salazar', { setupPending: true, emailVerified: false })]

type Call = { path: string; method: string; body: Record<string, unknown> | null; key: string | null; signal?: AbortSignal | null }
function failure(status: number, code: string, retryAfter?: number) {
  return Response.json({ code, message: 'Server text must not be reflected.' }, { status, headers: retryAfter === undefined ? {} : { 'Retry-After': String(retryAfter) } })
}
function mockDirectory(extra: DirectoryDetail[] = []) {
  const users = new Map([...fixtures, ...extra].map(user => [user.userId, { ...user }]))
  const calls: Call[] = []
  const operations = new Map<string, OperationReceipt>()
  let identity: typeof administrator | typeof employee = administrator
  let sessionStatus = 200
  let readError: Response | null = null
  let detailError: Response | null = null
  let sessionDelay: Promise<void> | null = null
  let listDelay: Promise<void> | null = null
  let intercept: ((call: Call, apply: () => Response) => Response | Promise<Response>) | null = null
  function apply(call: Call) {
    assert.ok(call.key && /^[\da-f-]{36}$/i.test(call.key))
    const oldReceipt = operations.get(call.key)
    if (oldReceipt) return Response.json(oldReceipt, { status: call.path === '/api/admin/users' ? 201 : 200 })
    const body = call.body!
    let userId: string, email: OperationReceipt['email'] = null
    if (call.path === '/api/admin/users') {
      assert.deepEqual(Object.keys(body).sort(), ['email', 'firstName', 'lastName', 'username'])
      userId = crypto.randomUUID()
      users.set(userId, person(userId, String(body.username), String(body.firstName), String(body.lastName),
        { email: String(body.email), emailVerified: false, setupPending: true, futureBookingCount: 0 }))
      email = 'requested'
    } else {
      const [, , , , id, action] = call.path.split('/')
      userId = id
      const user = users.get(id)!
      if (body.version !== user.version) return failure(409, 'STALE_USER')
      if (action === 'profile') {
        if (body.firstName !== undefined) user.firstName = String(body.firstName)
        if (body.lastName !== undefined) user.lastName = String(body.lastName)
        if (body.email !== undefined) { user.email = String(body.email); user.emailVerified = false }
      } else if (action === 'status') user.enabled = Boolean(body.enabled)
      else if (action === 'role') user.role = body.role as DirectoryUser['role']
      else if (action === 'credential-email') email = 'requested'
      user.version = `v${Number(user.version.slice(1)) + 1}`
    }
    const receipt: OperationReceipt = { operationId: call.key, userId, state: 'completed', email }
    operations.set(call.key, receipt)
    return Response.json(receipt, { status: call.path === '/api/admin/users' ? 201 : 200 })
  }
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost:5173')
    const call: Call = { path: url.pathname, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null,
      key: new Headers(init?.headers).get('Idempotency-Key'), signal: init?.signal }
    calls.push(call)
    if (url.pathname === '/api/health') return Response.json({ status: 'ok' })
    if (url.pathname === '/api/auth/me') { await sessionDelay; return sessionStatus === 200 ? Response.json(identity) : new Response(null, { status: sessionStatus }) }
    if (url.pathname === '/api/notifications') return Response.json({ items: [], unreadCount: 0 })
    if (url.pathname === '/api/bookings' || url.pathname === '/api/rooms') return Response.json([])
    if (url.pathname.startsWith('/api/admin/operations/')) {
      const receipt = operations.get(url.pathname.split('/').at(-1)!)
      return receipt ? Response.json(receipt) : failure(404, 'OPERATION_NOT_FOUND')
    }
    if (url.pathname === '/api/admin/users' && call.method === 'GET') {
      await listDelay
      if (readError) return readError.clone()
      const q = url.searchParams.get('q')?.toLowerCase(), role = url.searchParams.get('role'), status = url.searchParams.get('status')
      const page = Number(url.searchParams.get('page')), pageSize = Number(url.searchParams.get('pageSize'))
      const matches = [...users.values()].filter(user => (!q || [user.username, user.firstName, user.lastName, user.email].some(field => field?.toLowerCase().includes(q))) &&
        (!role || user.role === role) && (!status || user.enabled === (status === 'enabled'))).sort((a, b) => a.username.localeCompare(b.username))
      return Response.json({ items: matches.slice((page - 1) * pageSize, page * pageSize).map(({ version, futureBookingCount, allowedActions, restrictions, ...user }) => user), page, pageSize, total: matches.length })
    }
    if (url.pathname.startsWith('/api/admin/users/') && call.method === 'GET') {
      if (detailError) return detailError.clone()
      const user = users.get(url.pathname.split('/').at(-1)!)
      return user ? Response.json(allowed(user)) : failure(404, 'USER_NOT_FOUND')
    }
    if (url.pathname.startsWith('/api/admin/users') && call.method !== 'GET') return intercept ? intercept(call, () => apply(call)) : apply(call)
    throw new Error('Unexpected request')
  }
  return { calls, users, operations, intercept: (value: typeof intercept) => { intercept = value },
    identity: (value: typeof identity) => { identity = value }, session: (value: number) => { sessionStatus = value },
    readError: (value: Response | null) => { readError = value }, detailError: (value: Response | null) => { detailError = value },
    sessionDelay: (value: Promise<void> | null) => { sessionDelay = value }, listDelay: (value: Promise<void> | null) => { listDelay = value } }
}

async function openDirectory() {
  render(<MemoryRouter initialEntries={['/admin/users']}><App /></MemoryRouter>)
  await screen.findByRole('table', { name: 'User directory' })
}
async function view(username: string) {
  fireEvent.click(screen.getByRole('button', { name: `View ${username}` }))
  await screen.findByRole('heading', { name: 'Access & security' })
}
async function dialog(action: string) {
  fireEvent.click(screen.getByRole('button', { name: action }))
  return screen.findByRole('dialog')
}
function fill(element: HTMLElement, label: string, value: string) { fireEvent.change(within(element).getByLabelText(label), { target: { value } }) }
function confirm(element: HTMLElement, action: string) { fireEvent.click(within(element).getByRole('button', { name: action })) }
function reason(element: HTMLElement) { fill(element, 'Reason', 'Verified office change') }
function createFields(element: HTMLElement, username = 'new.employee') {
  fill(element, 'First name', 'New'); fill(element, 'Last name', 'Employee'); fill(element, 'Username', username); fill(element, 'Work email', `${username}@example.test`)
}

test('directory search, filters, pagination and protected self details', async () => {
  const api = mockDirectory(Array.from({ length: 21 }, (_, index) => person(`20000000-0000-4000-8000-${String(index).padStart(12, '0')}`, `worker${index}`, 'Worker', String(index))))
  await openDirectory()
  assert.ok(screen.getByText('25 users'))
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
  await screen.findByText('21–25 of 25')
  fireEvent.change(screen.getByLabelText('Search users'), { target: { value: 'ana' } })
  await screen.findByRole('button', { name: 'View ana.rivera' })
  assert.ok(screen.getByText('1–1 of 1'))
  fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'administrator' } })
  await screen.findByText('No matching users')
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'disabled' } })
  await screen.findByRole('button', { name: 'View mateo' })
  await view('mateo')
  assert.equal((screen.getByRole('button', { name: 'Enable account' }) as HTMLButtonElement).disabled, false)
  assert.equal((screen.getByRole('button', { name: 'Edit name' }) as HTMLButtonElement).disabled, true)
  fireEvent.click(screen.getByRole('button', { name: 'Users directory' }))
  await screen.findByRole('button', { name: 'View mateo' })
  await waitFor(() => assert.ok(document.activeElement === screen.getByRole('button', { name: 'View mateo' })))
  fireEvent.change(screen.getByLabelText('Status'), { target: { value: '' } })
  fireEvent.change(screen.getByLabelText('Search users'), { target: { value: 'valeria' } })
  await screen.findByRole('button', { name: 'View valeria' })
  await view('valeria')
  assert.ok(screen.getByText(/Your own account is protected/))
  assert.ok((screen.getByRole('button', { name: 'Disable account' }) as HTMLButtonElement).disabled)
  assert.equal(api.calls.filter(call => call.method !== 'GET').length, 0)
  assert.equal(window.localStorage.length, 0); assert.equal(window.sessionStorage.length, 0)
})

test('create validates fields, preserves duplicate errors and reloads the real user receipt', async () => {
  const api = mockDirectory()
  let duplicate = true
  api.intercept((_call, apply) => { if (duplicate) { duplicate = false; return failure(409, 'USERNAME_TAKEN') } return apply() })
  await openDirectory()
  const add = screen.getByRole('button', { name: 'Add user' })
  add.focus()
  let modal = await dialog('Add user')
  assert.ok(document.activeElement === within(modal).getByRole('button', { name: 'Close dialog' }))
  fireEvent(modal, new dom.window.Event('cancel', { cancelable: true }))
  await waitFor(() => assert.equal(screen.queryByRole('dialog'), null))
  assert.ok(document.activeElement === add)
  modal = await dialog('Add user')
  confirm(modal, 'Create employee')
  await within(modal).findByText(/Enter first and last names/)
  assert.equal(api.calls.filter(call => call.method === 'POST').length, 0)
  createFields(modal, 'ana.rivera')
  confirm(modal, 'Create employee')
  await within(modal).findByText('The username is already in use.')
  assert.equal((within(modal).getByLabelText('First name') as HTMLInputElement).value, 'New')
  assert.equal((within(modal).getByLabelText('Username') as HTMLInputElement).value, 'ana.rivera')
  fill(modal, 'Username', 'new.employee'); fill(modal, 'Work email', 'new.employee@example.test')
  confirm(modal, 'Create employee')
  await screen.findByRole('heading', { name: 'New Employee' })
  await screen.findByText('Employee created. Keycloak setup email requested.')
  assert.ok(screen.getByText(/Setup remains pending/))
  const writes = api.calls.filter(call => call.method === 'POST')
  assert.equal(writes.length, 2); assert.notEqual(writes[0].key, writes[1].key)
  assert.deepEqual(writes[1].body, { username: 'new.employee', firstName: 'New', lastName: 'Employee', email: 'new.employee@example.test' })
})

test('profile, enable/disable, roles and credential emails use current versions and server permissions', async () => {
  const api = mockDirectory()
  await openDirectory(); await view('ana.rivera')
  let modal = await dialog('Edit name')
  fill(modal, 'First name', 'Ana María'); confirm(modal, 'Save changes')
  await screen.findByRole('heading', { name: 'Ana María Rivera' })
  assert.deepEqual(api.calls.find(call => call.method === 'PATCH')?.body, { version: 'v1', firstName: 'Ana María' })
  modal = await dialog('Disable account'); reason(modal)
  assert.ok(within(modal).getByText(/upcoming reservations remain/)); confirm(modal, 'Disable account')
  await screen.findByText('Account disabled. Existing reservations are retained.')
  await screen.findByRole('button', { name: 'Enable account' })
  modal = await dialog('Enable account'); reason(modal); confirm(modal, 'Enable account')
  await screen.findByText('Account enabled.'); await screen.findByRole('button', { name: 'Promote to administrator' })
  modal = await dialog('Promote to administrator'); reason(modal); confirm(modal, 'Grant administrator role')
  await screen.findByText('Administrator role granted. A fresh sign-in is required.')
  await screen.findByRole('button', { name: 'Demote to employee' })
  assert.ok((screen.getByRole('button', { name: 'Send reset email' }) as HTMLButtonElement).disabled)
  modal = await dialog('Demote to employee'); reason(modal); confirm(modal, 'Remove administrator role')
  await screen.findByText('Administrator role removed. A fresh sign-in is required.')
  await screen.findByRole('button', { name: 'Send reset email' })
  modal = await dialog('Send reset email'); reason(modal); confirm(modal, 'Request reset email')
  await screen.findByText('Keycloak credential email requested.')
  await screen.findByRole('button', { name: 'Change email' })
  modal = await dialog('Change email'); fill(modal, 'Work email', 'ana.new@example.test'); reason(modal)
  confirm(modal, 'Change email'); await within(modal).findByText(/Confirm the email replacement/)
  fireEvent.click(within(modal).getByLabelText('I confirm this email change.')); confirm(modal, 'Change email')
  await screen.findByText('Email changed. The employee must verify the new address.')
  await screen.findByText('ana.new@example.test'); assert.ok((screen.getByRole('button', { name: 'Send reset email' }) as HTMLButtonElement).disabled)
  const writes = api.calls.filter(call => call.method !== 'GET')
  assert.deepEqual(writes.map(call => call.body?.version), ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'])
  assert.deepEqual(writes[6].body, { version: 'v7', email: 'ana.new@example.test', confirmEmailChange: true, reason: 'Verified office change' })
  fireEvent.click(screen.getByRole('button', { name: 'Users directory' })); await screen.findByRole('button', { name: 'View diego' }); await view('diego')
  modal = await dialog('Resend setup email'); reason(modal); confirm(modal, 'Request setup email')
  await waitFor(() => assert.equal(api.calls.filter(call => call.method !== 'GET').at(-1)?.body?.purpose, 'setup'))
})

test('stale confirmation reloads the account and requires a new deliberate action', async () => {
  const api = mockDirectory(); await openDirectory(); await view('ana.rivera')
  let modal = await dialog('Edit name'); fill(modal, 'First name', 'Updated')
  api.users.get(anaId)!.version = 'v2'
  confirm(modal, 'Save changes'); await within(modal).findByText('The user has changed. Reload the details and reconfirm.')
  assert.equal((within(modal).getByLabelText('First name') as HTMLInputElement).value, 'Updated')
  assert.ok((within(modal).getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled)
  confirm(modal, 'Reload details'); await screen.findByRole('heading', { name: 'Ana Rivera' })
  modal = await dialog('Edit name'); fill(modal, 'First name', 'Updated'); confirm(modal, 'Save changes')
  await screen.findByRole('heading', { name: 'Updated Rivera' })
  assert.deepEqual(api.calls.filter(call => call.method === 'PATCH').map(call => call.body?.version), ['v1', 'v2'])
})

test('pending and uncertain results block changes, poll the original operation and retry only the same key', async () => {
  const api = mockDirectory(); await openDirectory(); await view('ana.rivera')
  let pendingKey = ''
  api.intercept((call, apply) => {
    const applied = apply(); void applied
    pendingKey = call.key!
    return Response.json({ operationId: pendingKey, userId: anaId, state: 'pending', email: null }, { status: 202, headers: { 'Retry-After': '30' } })
  })
  let modal = await dialog('Edit name'); fill(modal, 'First name', 'Pending'); confirm(modal, 'Save changes')
  await screen.findByRole('heading', { name: 'Change pending' })
  assert.ok(screen.getByText('Edit profile · ana.rivera'))
  assert.ok((screen.getByRole('button', { name: 'Disable account' }) as HTMLButtonElement).disabled)
  assert.ok(screen.getByText(pendingKey)); fireEvent.click(screen.getByRole('button', { name: 'Check status' }))
  await screen.findByRole('heading', { name: 'Pending Rivera' })
  let attempts = 0
  api.intercept((_call, apply) => { if (++attempts === 1) throw new TypeError('lost response'); return apply() })
  modal = await dialog('Edit name'); fill(modal, 'First name', 'Recovered'); confirm(modal, 'Save changes')
  await screen.findByRole('button', { name: 'Retry same request' })
  fireEvent.click(screen.getByRole('button', { name: 'Users directory' }))
  await screen.findByRole('table', { name: 'User directory' })
  await view('mateo')
  assert.ok(screen.getByText('Edit profile · ana.rivera'))
  fireEvent.click(screen.getByRole('button', { name: 'Retry same request' }))
  await waitFor(() => assert.ok(!screen.queryByText('Edit profile · ana.rivera')))
  await screen.findByRole('heading', { name: 'Mateo Quispe' })
  fireEvent.click(screen.getByRole('button', { name: 'Users directory' }))
  await screen.findByRole('table', { name: 'User directory' })
  await view('ana.rivera')
  await screen.findByRole('heading', { name: 'Recovered Rivera' })
  const writes = api.calls.filter(call => call.method === 'PATCH')
  assert.equal(writes.length, 3); assert.equal(writes[1].key, writes[2].key); assert.deepEqual(writes[1].body, writes[2].body)
  assert.equal(writes[1].path, writes[2].path)
})

test('administrator route variants enforce access and preserve the canonical login return path', async () => {
  const api = mockDirectory()
  const { rememberReturnPath, readReturnPath } = await import('../src/app/returnPath')
  rememberReturnPath('/ADMIN/Users/?q=private-person')
  assert.equal(readReturnPath(), '/admin/users')
  const admin = render(<MemoryRouter initialEntries={['/admin/users/']}><App /></MemoryRouter>)
  await screen.findByRole('table', { name: 'User directory' })
  admin.unmount()
  api.identity(employee)
  render(<MemoryRouter initialEntries={['/ADMIN/Users']}><App /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Access denied' })
  assert.equal(screen.queryByRole('table', { name: 'User directory' }), null)
})

test('request deadline bounds both the transport and body parsing, independently of caller cancellation', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let requestSignal: AbortSignal | null | undefined
  globalThis.fetch = async (_input, init) => {
    requestSignal = init?.signal
    return new Promise<Response>(() => {})
  }
  const timedOut = listUsers({ page: 1, pageSize: 20 })
  const readFailure = assert.rejects(timedOut, (error: unknown) => error instanceof AdminApiError && error.code === 'NETWORK_ERROR')
  context.mock.timers.tick(ADMIN_REQUEST_TIMEOUT_MS)
  await readFailure
  assert.equal(requestSignal?.aborted, true)

  let bodyStarted = false
  globalThis.fetch = async (_input, init) => {
    requestSignal = init?.signal
    const response = new Response(null, { status: 200 })
    response.json = async () => { bodyStarted = true; return new Promise(() => {}) }
    return response
  }
  const operationId = crypto.randomUUID()
  const write = executeUserCommand({ action: 'status', enabled: false, reason: 'Test deadline', userId: anaId, version: 'v1' }, operationId)
  const writeFailure = assert.rejects(write, (error: unknown) => error instanceof AdminApiError && error.code === 'NETWORK_ERROR')
  while (!bodyStarted) await Promise.resolve()
  context.mock.timers.tick(ADMIN_REQUEST_TIMEOUT_MS)
  await writeFailure
  assert.equal(requestSignal?.aborted, true)

  const controller = new AbortController()
  const canceled = listUsers({ page: 1, pageSize: 20 }, controller.signal)
  const canceledFailure = assert.rejects(canceled, { name: 'AbortError' })
  controller.abort()
  await canceledFailure
  assert.equal(requestSignal?.aborted, true)
})

test('email outcomes distinguish failed and unknown delivery and unresolved review blocks all new writes', async () => {
  const api = mockDirectory(); await openDirectory()
  api.intercept(async (_call, apply) => {
    const response = apply(); const receipt = await response.json() as OperationReceipt
    return Response.json({ ...receipt, email: 'failed' }, { status: 201 })
  })
  let modal = await dialog('Add user'); createFields(modal); confirm(modal, 'Create employee')
  await screen.findByText(/Employee created. Keycloak could not request the email/)
  await screen.findByText('Setup pending')
  fireEvent.click(screen.getByRole('button', { name: 'Users directory' })); await screen.findByRole('table', { name: 'User directory' })
  api.intercept(async (_call, apply) => {
    const response = apply(); const receipt = await response.json() as OperationReceipt
    return Response.json({ ...receipt, email: 'unknown' }, { status: 201 })
  })
  modal = await dialog('Add user'); createFields(modal, 'another.employee'); confirm(modal, 'Create employee')
  await screen.findByText(/Employee created. The email request outcome is unknown/)
  fireEvent.click(screen.getByRole('button', { name: 'Users directory' })); await screen.findByRole('table', { name: 'User directory' })
  api.intercept(call => Response.json({ operationId: call.key, userId: null, state: 'needs_review', email: null }, { status: 202 }))
  modal = await dialog('Add user'); createFields(modal, 'third.employee'); confirm(modal, 'Create employee')
  await screen.findByRole('heading', { name: 'Change requires review' })
  assert.ok((screen.getByRole('button', { name: 'Add user' }) as HTMLButtonElement).disabled)
  fireEvent.click(screen.getByRole('link', { name: 'Dashboard' })); await screen.findByRole('heading', { name: 'Welcome to your workspace' })
  fireEvent.click(screen.getByRole('button', { name: 'Administrator account' }))
  fireEvent.click(screen.getByRole('link', { name: 'Users & roles' })); await screen.findByRole('heading', { name: 'Change requires review' })
})

test('employee, expired sessions and lost administrator permissions never expose directory data', async () => {
  const api = mockDirectory(); api.identity(employee)
  const initial = render(<MemoryRouter initialEntries={['/admin/users']}><App /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Access denied' })
  assert.equal(api.calls.filter(call => call.path.startsWith('/api/admin')).length, 0)
  initial.unmount(); api.identity(administrator)
  await openDirectory(); await view('ana.rivera')
  api.detailError(failure(401, 'AUTHENTICATION_REQUIRED'))
  fireEvent.click(screen.getByRole('button', { name: 'Users directory' })); await screen.findByRole('button', { name: 'View ana.rivera' })
  fireEvent.click(screen.getByRole('button', { name: 'View ana.rivera' }))
  await screen.findByText('Your session has expired. Please sign in again.')
  assert.equal(screen.queryByText('Ana Rivera'), null)
})

test('foreground identity check cancels stale reads and a permission denial clears all private directory state', async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  const api = mockDirectory(); await openDirectory()
  let release!: () => void
  api.listDelay(new Promise<void>(resolve => { release = resolve }))
  fireEvent.change(screen.getByLabelText('Search users'), { target: { value: 'ana' } })
  const oldRequest = api.calls.filter(call => call.path === '/api/admin/users').at(-1)
  let sessionRelease!: () => void
  api.sessionDelay(new Promise<void>(resolve => { sessionRelease = resolve }))
  fireEvent(window, new dom.window.Event('focus'))
  assert.equal(screen.queryByRole('table', { name: 'User directory' }), null)
  await waitFor(() => assert.equal(oldRequest?.signal?.aborted, true))
  api.identity(employee)
  await act(async () => { sessionRelease(); release() })
  await screen.findByRole('heading', { name: 'Access denied' })
  assert.equal(screen.queryByRole('link', { name: 'Users & roles' }), null)
  assert.equal(screen.queryByText('Ana Rivera'), null)
  Reflect.deleteProperty(document, 'visibilityState')
})

test('directory and detail outages can be retried, while a revoked directory permission purges the list', async () => {
  const api = mockDirectory(); api.readError(failure(503, 'IDENTITY_UNAVAILABLE'))
  render(<MemoryRouter initialEntries={['/admin/users']}><App /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Directory unavailable' })
  assert.ok((screen.getByRole('button', { name: 'Add user' }) as HTMLButtonElement).disabled)
  api.readError(null); fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await screen.findByRole('table', { name: 'User directory' })
  api.detailError(failure(503, 'IDENTITY_UNAVAILABLE'))
  fireEvent.click(screen.getByRole('button', { name: 'View ana.rivera' }))
  await screen.findByRole('heading', { name: 'User details unavailable' })
  api.detailError(null); fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await screen.findByRole('heading', { name: 'Ana Rivera' })
  fireEvent.click(screen.getByRole('button', { name: 'Users directory' })); await screen.findByRole('table', { name: 'User directory' })
  api.identity(employee); api.readError(failure(403, 'ADMIN_REQUIRED'))
  fireEvent.click(screen.getByRole('button', { name: 'Refresh directory' }))
  await screen.findByRole('heading', { name: 'Access denied' })
  assert.equal(screen.queryByText('Ana Rivera'), null)
  assert.equal(screen.queryByRole('link', { name: 'Users & roles' }), null)
})
