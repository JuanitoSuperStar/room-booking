import React, { useState } from 'react'
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { BrowserRouter, MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { officeDate, type Availability } from '../src/features/availability/availability'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:5173' })
dom.window.scrollTo = () => {}
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
})

// jsdom has no native top layer; browser verification covers focus trapping.
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false }

const { act, render, screen, fireEvent, within, waitFor, cleanup } = await import('@testing-library/react')
const { App } = await import('../src/app/App')
const { Dialog } = await import('../src/shared/ui/Dialog')
const { ToastProvider, useToast } = await import('../src/shared/ui/Toast')
const { rememberReturnPath, readReturnPath } = await import('../src/app/returnPath')
const originalFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  window.sessionStorage.clear()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})
after(() => dom.window.close())

const rooms = [{ id: 'room-andes', name: 'Andes' }, { id: 'room-sajama', name: 'Sajama' }, { id: 'room-tunari', name: 'Tunari' }]
const employeeId = 'a1b2c3d4-9876-4321-8765-123456789abc'
const employee = { employeeId, displayName: 'Camila Rojas', roles: ['employee'], permissions: [] }
const administrator = { ...employee, displayName: 'Office administrator', roles: ['employee', 'administrator'], permissions: ['users:read', 'users:manage', 'rooms:read', 'rooms:manage', 'schedules:read', 'schedules:manage', 'bookings:read', 'bookings:cancel', 'audit:read'] }

function availability(roomId: string, date: string, closed = false): Availability {
  const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
  return {
    roomId, date, timeZone: 'America/La_Paz',
    openingHours: closed ? null : { startTime: '08:00', endTime: '18:00' },
    slots: closed ? [] : Array.from({ length: 20 }, (_, index) => ({
      startTime: clock(480 + index * 30),
      endTime: clock(510 + index * 30),
      status: roomId === 'room-andes' && index === 0 ? 'occupied' : 'available',
    })),
  }
}

type ApiOptions = {
  session?: () => number
  identity?: () => unknown
  sessionDelay?: () => Promise<void> | undefined
  rooms?: () => typeof rooms
  failure?: () => number | undefined
  closed?: boolean
  requests?: string[]
  delay?: Promise<void>
}

function mockApi(options: ApiOptions = {}) {
  globalThis.fetch = async input => {
    const url = new URL(String(input), 'http://localhost:5173')
    options.requests?.push(url.pathname + url.search)
    if (url.pathname === '/api/notifications') return Response.json({ items: [], unreadCount: 0 })
    if (url.pathname === '/api/health') return Response.json({ status: 'ok' })
    if (url.pathname === '/api/auth/me') {
      await options.sessionDelay?.()
      const status = options.session?.() ?? 200
      return status === 200 ? Response.json(options.identity?.() ?? employee) : new Response(null, { status })
    }
    if (url.pathname === '/api/bookings') return Response.json([])
    if (url.pathname === '/api/admin/users' || url.pathname === '/api/admin/rooms') return Response.json({ items: [], page: Number(url.searchParams.get('page')), pageSize: Number(url.searchParams.get('pageSize')), total: 0 })
    if (url.pathname === '/api/rooms') {
      await options.delay
      return Response.json(options.rooms?.() ?? rooms)
    }
    const failure = options.failure?.()
    if (failure) return new Response(null, { status: failure })
    return Response.json(availability(url.pathname.split('/')[3], url.searchParams.get('date')!, options.closed))
  }
}

function RouteProbe() {
  const location = useLocation()
  const navigate = useNavigate()
  return (
    <>
      <output aria-label="Current route">{location.pathname + location.search}</output>
      <button onClick={() => navigate(-1)}>Browser back</button>
      <button onClick={() => navigate(1)}>Browser forward</button>
    </>
  )
}

test('dashboard uses real room schedules for Bolivia today and links to the selected agenda', async () => {
  const requests: string[] = []
  mockApi({ requests })
  render(<MemoryRouter initialEntries={['/']}><App /><RouteProbe /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Welcome to your workspace' })
  const sajama = await screen.findByRole('link', { name: /Sajama Next at 08:00/ })
  assert.equal(screen.getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current'), 'page')
  assert.ok(requests.includes('/api/rooms'))
  const date = officeDate()
  assert.ok(rooms.every(room => requests.includes(`/api/rooms/${room.id}/availability?date=${date}`)))
  assert.equal(sajama.getAttribute('href'), `/availability?room=room-sajama&date=${date}`)
  fireEvent.click(sajama)
  await screen.findByRole('heading', { name: 'Sajama' })
  await screen.findByText('20 available times')
  assert.equal(screen.getByRole('link', { name: 'Availability' }).getAttribute('aria-current'), 'page')
  assert.equal((screen.getByLabelText('Date') as HTMLInputElement).value, date)
  assert.equal((screen.getByRole('radio', { name: /Sajama/ }) as HTMLInputElement).checked, true)
  fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
  await screen.findByRole('heading', { name: 'Welcome to your workspace' })
  fireEvent.click(screen.getByRole('button', { name: 'Browser forward' }))
  await screen.findByRole('heading', { name: 'Sajama' })
})

test('the protected deep link survives login and expired sessions remove the protected workspace', async () => {
  let session = 401, failure: number | undefined
  const requests: string[] = []
  const destination = '/availability?room=room-tunari&date=2030-01-07'
  mockApi({ session: () => session, failure: () => failure, requests })
  window.history.replaceState(null, '', destination)
  const signedOut = render(<BrowserRouter><App /></BrowserRouter>)
  await screen.findByRole('button', { name: 'Continue with Keycloak' })
  assert.equal(screen.queryByRole('navigation'), null)
  assert.ok(!requests.includes('/api/rooms'))
  const form = screen.getByRole('button', { name: 'Continue with Keycloak' }).closest('form')!
  assert.equal(form.getAttribute('method'), 'post')
  fireEvent.submit(form)
  assert.equal(readReturnPath(), destination)
  signedOut.unmount()

  // Keycloak redirects to the application root; the browser restores the safe route.
  window.history.replaceState(null, '', '/')
  session = 200
  render(<BrowserRouter><App /></BrowserRouter>)
  await screen.findByRole('heading', { name: 'Tunari' })
  await screen.findByText('20 available times')
  assert.equal(window.location.pathname + window.location.search, destination)
  assert.equal(readReturnPath(), '/dashboard')
  failure = 401
  fireEvent.click(screen.getByRole('button', { name: 'Next day' }))
  await screen.findByText('Your session has expired. Please sign in again.')
  assert.equal(screen.queryByRole('navigation'), null)
  assert.equal(screen.queryAllByRole('listitem').length, 0)
})

test('restored pages recheck the session and sign-out uses the established POST endpoint', async () => {
  let session = 200
  mockApi({ session: () => session })
  render(<MemoryRouter initialEntries={['/dashboard']}><App /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Welcome to your workspace' })
  const account = screen.getByRole('button', { name: 'Employee account' })
  account.focus()
  fireEvent.click(account)
  const accountDialog = await screen.findByRole('dialog', { name: 'Your account' })
  assert.ok(within(accountDialog).getByText(employeeId))
  assert.equal(document.activeElement, within(accountDialog).getByRole('button', { name: 'Close dialog' }))
  const form = within(accountDialog).getByRole('button', { name: 'Sign out' }).closest('form')!
  assert.equal(form.getAttribute('action'), '/api/auth/logout')
  assert.equal(form.getAttribute('method'), 'post')
  rememberReturnPath('/availability')
  fireEvent.submit(form)
  assert.equal(readReturnPath(), '/dashboard')
  fireEvent.click(within(accountDialog).getByRole('button', { name: 'Close dialog' }))
  assert.equal(document.activeElement, account)

  session = 401
  fireEvent(window, new dom.window.PageTransitionEvent('pageshow', { persisted: true }))
  await screen.findByRole('button', { name: 'Continue with Keycloak' })
  assert.equal(screen.queryByRole('navigation'), null)
})

test('dashboard loading, empty, closed, retry and toast states', async () => {
  let release!: () => void
  const delay = new Promise<void>(resolve => { release = resolve })
  let entries = rooms
  let failure: number | undefined = 503
  mockApi({ delay, rooms: () => entries, failure: () => failure, closed: true })
  render(<MemoryRouter initialEntries={['/dashboard']}><App /></MemoryRouter>)
  await screen.findByText('Loading today’s availability…')
  release()
  await screen.findByRole('alert', { name: '' })
  assert.ok(screen.getByText('Unable to load room availability.'))
  failure = undefined
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await screen.findByRole('link', { name: /Andes Closed/ })
  assert.ok(await screen.findByText('Room availability refreshed.'))
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }))
  entries = []
  fireEvent.click(screen.getByRole('button', { name: 'Refresh room availability' }))
  await screen.findByText('No meeting rooms found.')
  entries = rooms
  failure = 503
  fireEvent.click(screen.getByRole('button', { name: 'Refresh room availability' }))
  assert.ok(await screen.findByText('Unable to refresh room availability.'))
  assert.equal(screen.getByText('Unable to refresh room availability.').getAttribute('role'), 'alert')
})

test('session retry and safe same-origin return path', async () => {
  let status = 503
  mockApi({ session: () => status })
  render(<MemoryRouter><App /></MemoryRouter>)
  await screen.findByText('Sign-in is unavailable.')
  status = 200
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await screen.findByRole('heading', { name: 'Welcome to your workspace' })
  for (const invalid of ['https://other.test/availability', '//other.test/availability', '/api/auth/logout', '/not-supported']) {
    rememberReturnPath(invalid)
    assert.equal(readReturnPath(), '/dashboard')
  }
  rememberReturnPath('/admin/users?q=personal%40example.test')
  assert.equal(readReturnPath(), '/admin/users')
  assert.equal(window.sessionStorage.getItem('room-booking:return-path'), '/admin/users')
  rememberReturnPath('/ADMIN/Rooms/?q=private')
  assert.equal(readReturnPath(), '/admin/rooms')
  for (const path of ['/admin/bookings', '/admin/audit']) {
    rememberReturnPath(path + '?employeeId=private')
    assert.equal(readReturnPath(), path)
  }
})

test('rooms navigation and direct links require administrator access', async () => {
  const requests: string[] = []
  mockApi({ identity: () => employee, requests })
  const page = render(<MemoryRouter initialEntries={['/admin/rooms/']}><App /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Access denied' })
  assert.equal(screen.queryByRole('link', { name: 'Rooms' }), null)
  assert.ok(!requests.some(path => path.startsWith('/api/admin/rooms')))
  page.unmount()
  mockApi({ identity: () => administrator })
  render(<MemoryRouter initialEntries={['/ADMIN/Rooms']}><App /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Room directory' })
  fireEvent.click(screen.getByRole('button', { name: 'Administrator account' }))
  assert.ok(screen.getByRole('link', { name: 'Rooms' }))
})

test('administrators retain the employee workspace and can open their protected administration entry', async () => {
  mockApi({ identity: () => administrator })
  render(<MemoryRouter initialEntries={['/dashboard']}><App /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Welcome to your workspace' })
  for (const destination of ['Dashboard', 'Availability', 'My bookings', /Open notifications/]) {
    assert.ok(screen.getByRole('link', { name: destination }))
  }
  fireEvent.click(screen.getByRole('button', { name: 'Administrator account' }))
  const usersLink = screen.getByRole('link', { name: 'Users & roles' })
  fireEvent.click(usersLink)
  await screen.findByRole('heading', { name: 'Users & roles' })
  await screen.findByRole('heading', { name: 'Directory' })
  assert.ok(within(screen.getByRole('button', { name: 'Administrator account' })).getByText('Office administrator'))
  fireEvent.click(screen.getByRole('button', { name: 'Administrator account' }))
  const dialog = await screen.findByRole('dialog', { name: 'Your account' })
  assert.equal(within(dialog).getByRole('link', { name: 'Users & roles' }).getAttribute('aria-current'), 'page')
  assert.ok(within(dialog).getByText('Office administrator'))
  assert.ok(within(dialog).getByText('Administrator · Signed in with Keycloak'))
  assert.ok(within(dialog).getByText(employeeId))
})

test('employee deep links remain protected after login and show access denied', async () => {
  let status = 401
  mockApi({ session: () => status })
  window.history.replaceState(null, '', '/admin/users')
  const signedOut = render(<BrowserRouter><App /></BrowserRouter>)
  const login = await screen.findByRole('button', { name: 'Continue with Keycloak' })
  fireEvent.submit(login.closest('form')!)
  assert.equal(readReturnPath(), '/admin/users')
  signedOut.unmount()
  window.history.replaceState(null, '', '/')
  status = 200
  render(<BrowserRouter><App /></BrowserRouter>)
  await screen.findByRole('heading', { name: 'Access denied' })
  assert.equal(window.location.pathname, '/admin/users')
  assert.equal(screen.queryByRole('link', { name: 'Users & roles' }), null)
  assert.equal(screen.queryByRole('heading', { name: 'Directory' }), null)
  fireEvent.click(screen.getByRole('link', { name: 'Return to workspace' }))
  await screen.findByRole('heading', { name: 'Welcome to your workspace' })
})

test('foreground verification hides administration while checking and clears the workspace on role changes and expired sessions', async context => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  context.after(() => { Reflect.deleteProperty(document, 'visibilityState') })
  let identity = administrator
  let status = 200
  let pending: Promise<void> | undefined
  mockApi({ identity: () => identity, session: () => status, sessionDelay: () => pending })
  render(<MemoryRouter initialEntries={['/admin/users']}><App /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Directory' })
  fireEvent.click(screen.getByRole('button', { name: 'Administrator account' }))
  await screen.findByRole('dialog', { name: 'Your account' })
  let release!: () => void
  pending = new Promise<void>(resolve => { release = resolve })
  fireEvent(window, new dom.window.Event('focus'))
  assert.ok(!screen.queryByRole('link', { name: 'Users & roles' }))
  assert.ok(!screen.queryByRole('dialog', { name: 'Your account' }))
  identity = employee
  release()
  await screen.findByRole('heading', { name: 'Access denied' })
  assert.ok(!screen.queryByRole('link', { name: 'Users & roles' }))
  assert.ok(!screen.queryByRole('dialog', { name: 'Your account' }))
  assert.ok(!screen.queryByText('Office administrator'))
  status = 401
  fireEvent(window, new dom.window.Event('focus'))
  await screen.findByText('Your session has expired. Please sign in again.')
  assert.ok(!screen.queryByRole('navigation'))
  assert.ok(!screen.queryByRole('heading', { name: 'Access denied' }))
})

test('malformed or inconsistent session claims fail closed and the user can retry', async () => {
  let identity: unknown = { ...administrator, roles: ['administrator'] }
  mockApi({ identity: () => identity })
  render(<MemoryRouter initialEntries={['/admin/users']}><App /></MemoryRouter>)
  await screen.findByRole('alert', { name: '' })
  assert.ok(screen.getByText('Sign-in is unavailable.'))
  const invalid = [
    { ...administrator, roles: ['employee', 'administrator', 'other'] },
    { ...administrator, permissions: ['users:manage'] },
    { ...employee, permissions: ['users:read', 'users:manage', 'rooms:read', 'rooms:manage', 'schedules:read', 'schedules:manage', 'bookings:read', 'bookings:cancel', 'audit:read'] },
    { ...administrator, displayName: '' },
  ]
  for (const candidate of invalid) {
    identity = candidate
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByRole('button', { name: 'Retry' })
    assert.ok(!screen.queryByRole('navigation'))
  }
  identity = administrator
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await screen.findByRole('heading', { name: 'Directory' })
})

test('shared dialog handles Escape and restores focus; toast warning is accessible and dismissible', () => {
  function Controls() {
    const [open, setOpen] = useState(false)
    const notify = useToast()
    return (
      <>
        <button onClick={() => setOpen(true)}>Open modal</button>
        <button onClick={() => notify({ tone: 'warning', message: 'Select another time.' })}>Warn</button>
        <Dialog open={open} title="Test dialog" onClose={() => setOpen(false)}>Content</Dialog>
      </>
    )
  }
  render(<ToastProvider><Controls /></ToastProvider>)
  const trigger = screen.getByRole('button', { name: 'Open modal' })
  trigger.focus()
  fireEvent.click(trigger)
  const dialog = screen.getByRole('dialog', { name: 'Test dialog' })
  assert.equal(document.activeElement, within(dialog).getByRole('button', { name: 'Close dialog' }))
  act(() => { dialog.dispatchEvent(new dom.window.Event('cancel', { bubbles: true, cancelable: true })) })
  assert.equal(screen.queryByRole('dialog'), null)
  assert.equal(document.activeElement, trigger)
  fireEvent.click(screen.getByRole('button', { name: 'Warn' }))
  assert.equal(screen.getByRole('status').textContent, 'Select another time.')
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }))
  assert.equal(screen.queryByText('Select another time.'), null)
})

test('the account remembers appearance across visits and restores system colors', async () => {
  mockApi()
  const visit = () => render(<MemoryRouter initialEntries={['/dashboard']}><App /></MemoryRouter>)
  const first = visit()
  const account = await screen.findByRole('button', { name: 'Employee account' })
  fireEvent.click(account)
  const select = screen.getByRole('combobox', { name: 'Appearance' })
  assert.equal(document.documentElement.style.colorScheme, 'light dark')
  fireEvent.change(select, { target: { value: 'dark' } })
  assert.equal(document.documentElement.style.colorScheme, 'dark')
  first.unmount()
  visit()
  await screen.findByRole('button', { name: 'Employee account' })
  assert.equal(document.documentElement.style.colorScheme, 'dark')
  fireEvent.click(screen.getByRole('button', { name: 'Employee account' }))
  fireEvent.change(screen.getByRole('combobox', { name: 'Appearance' }), { target: { value: 'system' } })
  assert.equal(document.documentElement.style.colorScheme, 'light dark')
})

test('returning to availability restores filters and selection, while explicit room links take precedence', async () => {
  mockApi()
  render(<MemoryRouter initialEntries={['/availability?room=room-tunari&date=2030-01-07']}><App /><RouteProbe /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Tunari' })
  fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
  fireEvent.change(screen.getByLabelText('Search rooms'), { target: { value: 'Tunari' } })
  await screen.findByRole('heading', { name: 'Tunari' })
  fireEvent.click(screen.getByRole('link', { name: 'Dashboard' }))
  await screen.findByRole('heading', { name: 'Welcome to your workspace' })
  fireEvent.click(screen.getByRole('link', { name: 'Availability' }))
  await screen.findByRole('heading', { name: 'Tunari' })
  assert.equal(screen.getByLabelText('Current route').textContent, '/availability?room=room-tunari&date=2030-01-07')
  assert.equal((screen.getByLabelText('Search rooms') as HTMLInputElement).value, 'Tunari')
  fireEvent.click(screen.getByRole('link', { name: 'Dashboard' }))
  fireEvent.click(await screen.findByRole('link', { name: /Sajama Next at/ }))
  await screen.findByRole('heading', { name: 'Sajama' })
  assert.equal((screen.getByLabelText('Search rooms') as HTMLInputElement).value, '')
})

test('leaving during a filtered catalog request preserves explicit reselection when the old room disappears', async () => {
  mockApi()
  const fetchCatalog = globalThis.fetch
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  globalThis.fetch = async (input, init) => {
    if (String(input).includes('/api/rooms?q=')) {
      await pending
      return Response.json([rooms[1]])
    }
    return fetchCatalog(input, init)
  }
  render(<MemoryRouter initialEntries={['/availability']}><App /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Andes' })
  fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
  fireEvent.change(screen.getByLabelText('Search rooms'), { target: { value: 'Sajama' } })
  fireEvent.click(screen.getByRole('link', { name: 'Dashboard' }))
  await screen.findByRole('heading', { name: 'Welcome to your workspace' })
  fireEvent.click(screen.getByRole('link', { name: 'Availability' }))
  release()
  await screen.findByText('Choose a meeting room to view its availability.')
  const picker = screen.getByRole('combobox', { name: 'Meeting room' }) as HTMLSelectElement
  assert.equal(picker.value, '')
  fireEvent.change(picker, { target: { value: 'room-sajama' } })
  await screen.findByRole('heading', { name: 'Sajama' })
})

test('report access is optional for administrators and rejected on employee profiles', async () => {
  const { readWorkspaceIdentity } = await import('../src/app/session')
  const granted = { ...administrator, permissions: [...administrator.permissions, 'reports:read'] }
  assert.deepEqual(readWorkspaceIdentity(granted), granted)
  assert.deepEqual(readWorkspaceIdentity(administrator), administrator)
  assert.throws(() => readWorkspaceIdentity({ ...employee, permissions: ['reports:read'] }))
  assert.throws(() => readWorkspaceIdentity({ ...granted, permissions: [...granted.permissions, 'reports:read'] }))
  assert.throws(() => readWorkspaceIdentity({ ...granted, permissions: granted.permissions.slice(1) }))
})

test('room reports require dedicated permission and clear displayed values on revocation', async context => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  context.after(() => { Reflect.deleteProperty(document, 'visibilityState') })
  let identity = administrator
  const requests: string[] = []
  mockApi({ identity: () => identity, requests })
  const fallback = globalThis.fetch
  let expired = false
  let lifetime = 300000
  let delayed: Promise<void> | undefined
  let exportSignal: AbortSignal | undefined
  let fileName = ''
  const click = dom.window.HTMLAnchorElement.prototype.click
  const createUrl = URL.createObjectURL
  context.after(() => {
    dom.window.HTMLAnchorElement.prototype.click = click
    URL.createObjectURL = createUrl
  })
  dom.window.HTMLAnchorElement.prototype.click = function () { fileName = this.download }
  URL.createObjectURL = () => 'blob:fixture'
  const metrics = { openMinutes: 480, reservedMinutes: 360, retainedMinutes: 30, utilization: 0.75 }
  const bucket = { ...metrics, missing: [] }
  const summary = { elapsed: bucket, future: { ...bucket, reservedMinutes: 0, retainedMinutes: 0, utilization: 0 }, cancellations: 1 }
  const breakdown = { elapsed: { ...metrics, incomplete: false }, future: { ...metrics, incomplete: false }, cancellations: 1 }
  const reportId = '5d1afa90-a529-48c0-96ab-92816b5eb0bc'
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input), 'http://localhost:5173')
    if (url.pathname === '/api/admin/reports/utilization') {
      requests.push(url.pathname + url.search)
      return Response.json({
        from: url.searchParams.get('from'), to: url.searchParams.get('to'), scope: 'all',
        observedAt: '2030-01-07T17:00:00.000001Z', expiresAt: new Date(Date.now() + lifetime).toISOString(), reportId,
        rooms: [{ id: 'room-andes', name: 'Renamed room', ...summary }], total: summary,
        weekdays: Array.from({ length: 7 }, (_, index) => ({ weekday: index + 1, ...breakdown })),
        hours: Array.from({ length: 24 }, (_, hour) => ({ hour, ...breakdown })),
      })
    }
    if (url.pathname === '/api/admin/reports/utilization.csv') {
      requests.push(url.pathname + url.search)
      exportSignal = options?.signal ?? undefined
      await delayed
      return expired ? new Response(null, { status: 410 }) : new Response('room,minutes', { headers: { 'Content-Type': 'text/csv' } })
    }
    return fallback(input, options)
  }
  render(<MemoryRouter initialEntries={['/admin/reports']}><App /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Access denied' })
  assert.ok(!requests.some(path => path.includes('/admin/reports')))
  identity = { ...administrator, permissions: [...administrator.permissions, 'reports:read'] }
  fireEvent.focus(window)
  await screen.findByRole('heading', { name: 'Room utilization' })
  fireEvent.click(screen.getByRole('button', { name: 'Administrator account' }))
  assert.equal(screen.getByRole('link', { name: 'Room reports' }).getAttribute('href'), '/admin/reports')
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  fireEvent.click(screen.getByRole('button', { name: 'Run report' }))
  await screen.findByRole('heading', { name: 'Renamed room · room-andes' })
  const observed = screen.getByText('7 Jan 2030, 13:00:00')
  assert.equal(observed.getAttribute('datetime'), '2030-01-07T17:00:00.000001Z')
  assert.equal(observed.getAttribute('title'), '2030-01-07T17:00:00.000001Z')
  assert.ok(observed.parentElement?.textContent?.includes('Bolivia time'))
  assert.equal(screen.getAllByText('75.00%').length, 2)
  assert.equal(screen.getAllByText('30.00').length, 2)
  fireEvent.change(screen.getByLabelText('Breakdown'), { target: { value: 'weekdays' } })
  assert.ok(screen.getByRole('heading', { name: 'Monday' }))
  fireEvent.change(screen.getByLabelText('Breakdown'), { target: { value: 'hours' } })
  assert.ok(screen.getByRole('heading', { name: '08:00' }))
  fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }))
  await waitFor(() => assert.equal(fileName, 'room-utilization.csv'))
  assert.equal(requests.filter(path => path.startsWith('/api/admin/reports/utilization?')).length, 1)
  expired = true
  fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }))
  await screen.findByText(/This report expired/)
  assert.ok(requests.includes('/api/admin/reports/utilization.csv?reportId=' + reportId))
  assert.equal(screen.queryByRole('button', { name: 'Download CSV' }), null)
  fireEvent.click(screen.getByRole('button', { name: 'Run report' }))
  await screen.findByRole('heading', { name: 'Renamed room · room-andes' })
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2020-01-01' } })
  assert.equal(screen.queryByRole('button', { name: 'Download CSV' }), null)
  fireEvent.change(screen.getByLabelText('From'), { target: { value: officeDate() } })
  lifetime = 300
  expired = false
  fileName = ''
  let finish!: () => void
  delayed = new Promise<void>(resolve => { finish = resolve })
  fireEvent.click(screen.getByRole('button', { name: 'Run report' }))
  await screen.findByRole('heading', { name: 'Renamed room · room-andes' })
  fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }))
  await screen.findByText(/This report expired/)
  assert.equal(exportSignal?.aborted, true)
  await act(async () => { finish(); await delayed })
  assert.equal(fileName, '')
  lifetime = 300000
  fireEvent.click(screen.getByRole('button', { name: 'Run report' }))
  await screen.findByRole('heading', { name: 'Renamed room · room-andes' })
  identity = administrator
  fireEvent.focus(window)
  await screen.findByRole('heading', { name: 'Access denied' })
  assert.equal(screen.queryByText('75.00%'), null)
  assert.equal(screen.queryByRole('button', { name: 'Download CSV' }), null)
})
