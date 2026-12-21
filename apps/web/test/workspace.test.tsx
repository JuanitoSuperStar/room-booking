import React, { useState } from 'react'
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { BrowserRouter, MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { officeDate, type Availability } from '../src/features/availability/availability'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:5173' })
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
  window.history.replaceState(null, '', '/')
})
after(() => dom.window.close())

const rooms = [{ id: 'room-andes', name: 'Andes' }, { id: 'room-sajama', name: 'Sajama' }, { id: 'room-tunari', name: 'Tunari' }]
const employeeId = 'a1b2c3d4-9876-4321-8765-123456789abc'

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
      const status = options.session?.() ?? 200
      return status === 200 ? Response.json({ employeeId }) : new Response(null, { status })
    }
    if (url.pathname === '/api/bookings') return Response.json([])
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
