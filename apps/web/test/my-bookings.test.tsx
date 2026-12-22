import React from 'react'
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { BrowserRouter, MemoryRouter } from 'react-router-dom'
import type { UpcomingBooking } from '../src/features/bookings/booking'
import { timeAfter } from '../src/features/bookings/booking'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:5173' })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false }
const { render, screen, within, fireEvent, waitFor, cleanup } = await import('@testing-library/react')
const { App } = await import('../src/app/App')
const { readReturnPath } = await import('../src/app/returnPath')
const originalFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})
after(() => dom.window.close())

const first: UpcomingBooking = {
  id: '1f67f1fc-77ea-414f-abad-31c0820cfddb', roomId: 'room-andes', roomName: 'Andes',
  date: '2030-01-07', startTime: '10:00', endTime: '11:00', durationMinutes: 60, title: 'Planning meeting',
}
const second: UpcomingBooking = {
  id: '2f67f1fc-77ea-414f-abad-31c0820cfddb', roomId: 'room-sajama', roomName: 'Sajama',
  date: '2030-01-08', startTime: '09:00', endTime: '09:30', durationMinutes: 30, title: null,
}
const rooms = [{ id: 'room-andes', name: 'Andes' }, { id: 'room-sajama', name: 'Sajama' }]

function mockApi(options: {
  entries?: () => UpcomingBooking[]
  session?: () => number
  employeeId?: () => string
  sessionDelay?: () => Promise<void> | undefined
  listFailure?: () => number | undefined
  listDelay?: Promise<void>
  cancel?: (id: string) => Response | Promise<Response>
} = {}) {
  const state = { bookings: [first, second], cancellations: [] as string[], lists: 0 }
  const entries = () => options.entries?.() ?? state.bookings
  globalThis.fetch = async (input, request) => {
    const url = new URL(String(input), 'http://localhost:5173')
    if (url.pathname === '/api/notifications') return Response.json({ items: [], unreadCount: 0 })
    if (url.pathname === '/api/health') return Response.json({ status: 'ok' })
    if (url.pathname === '/api/auth/me') {
      await options.sessionDelay?.()
      const status = options.session?.() ?? 200
      return status === 200 ? Response.json({ employeeId: options.employeeId?.() ?? 'a1b2c3d4-9876-4321-8765-123456789abc', displayName: 'Employee', roles: ['employee'], permissions: [] }) : new Response(null, { status })
    }
    if (url.pathname === '/api/bookings') {
      assert.equal(url.search, '')
      state.lists++
      await options.listDelay
      const failure = options.listFailure?.()
      return failure ? new Response(null, { status: failure }) : Response.json(entries())
    }
    if (url.pathname.startsWith('/api/bookings/')) {
      assert.equal(request?.method, 'DELETE')
      assert.equal(request.body, undefined)
      const id = url.pathname.split('/').at(-1)!
      state.cancellations.push(id)
      if (options.cancel) return options.cancel(id)
      state.bookings = state.bookings.filter(booking => booking.id !== id)
      return new Response(null, { status: 204 })
    }
    if (url.pathname === '/api/rooms') return Response.json(rooms)
    const roomId = url.pathname.split('/')[3]
    const date = url.searchParams.get('date')
    return Response.json({
      roomId, date, timeZone: 'America/La_Paz', openingHours: { startTime: '08:00', endTime: '18:00' },
      slots: Array.from({ length: 20 }, (_, index) => {
        const startTime = timeAfter('08:00', index * 30)
        return { startTime, endTime: timeAfter(startTime, 30), status: entries().some(b => b.roomId === roomId && b.date === date && startTime >= b.startTime && startTime < b.endTime) ? 'occupied' : 'available' }
      }),
    })
  }
  return state
}

function show(path = '/bookings') {
  return render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>)
}

test('My bookings displays chronological reservations and filters by room and date', async () => {
  mockApi()
  show()
  await screen.findByRole('heading', { name: 'My bookings' })
  await screen.findByText('Planning meeting')
  assert.equal(screen.getByRole('link', { name: 'My bookings' }).getAttribute('aria-current'), 'page')
  const list = screen.getByRole('list')
  assert.match(within(list).getAllByRole('listitem')[0].textContent!, /Planning meeting.*Andes/)
  assert.match(within(list).getAllByRole('listitem')[1].textContent!, /Room reservation.*Sajama/)
  fireEvent.change(screen.getByLabelText('Room'), { target: { value: 'room-sajama' } })
  assert.ok(!screen.queryByText('Planning meeting'))
  fireEvent.change(screen.getByLabelText('Date'), { target: { value: first.date } })
  assert.ok(screen.getByText('No bookings match these filters.'))
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  assert.ok(screen.getByText('Planning meeting'))
  assert.ok(screen.getByText('Room reservation'))
})

test('booking list loading, errors, retry and empty states are actionable', async () => {
  let resolve!: () => void
  const listDelay = new Promise<void>(done => { resolve = done })
  let failed = true
  mockApi({ listDelay, listFailure: () => failed ? 503 : undefined, entries: () => [] })
  show()
  await screen.findByText('Loading your bookings…')
  resolve()
  await screen.findByText('Unable to load your bookings.')
  failed = false
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await screen.findByRole('heading', { name: 'No upcoming bookings' })
  assert.ok(screen.getByRole('link', { name: 'Find a room' }))
})

test('dashboard opens the next booking details and cancellation releases its time in the agenda', async () => {
  const state = mockApi()
  show('/dashboard')
  const next = await screen.findByRole('region', { name: 'Next booking' })
  await within(next).findByRole('heading', { name: first.title! })
  assert.ok(within(next).getByText(/Andes.*10:00–11:00/))
  await screen.findByRole('heading', { name: 'Upcoming reservations' })
  fireEvent.click(within(next).getByRole('link', { name: 'View details' }))
  let dialog = await screen.findByRole('dialog', { name: 'Booking details' })
  assert.ok(within(dialog).getByText('Monday, January 7, 2030'))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel booking' }))
  dialog = screen.getByRole('dialog', { name: 'Cancel this reservation?' })
  await waitFor(() => assert.equal(document.activeElement?.textContent, 'Keep booking'))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Keep booking' }))
  dialog = screen.getByRole('dialog', { name: 'Booking details' })
  assert.deepEqual(state.cancellations, [])
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel booking' }))
  dialog = screen.getByRole('dialog', { name: 'Cancel this reservation?' })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel reservation' }))
  await screen.findByRole('heading', { name: 'Booking canceled' })
  await waitFor(() => assert.ok(!screen.queryByRole('dialog')))
  assert.ok(screen.getAllByRole('status').some(node => node.textContent === 'Booking canceled.'))
  assert.deepEqual(state.cancellations, [first.id])
  await screen.findByText('Room reservation')
  assert.ok(!screen.queryByRole('button', { name: 'Details for Planning meeting' }))
  fireEvent.click(screen.getByRole('link', { name: 'View released time' }))
  await screen.findByRole('button', { name: '10:00 Available' })
  assert.equal((screen.getByLabelText('Date') as HTMLInputElement).value, first.date)
  fireEvent.click(screen.getByRole('link', { name: 'Dashboard' }))
  const updated = await screen.findByRole('region', { name: 'Next booking' })
  await within(updated).findByRole('heading', { name: 'Room reservation' })
})

test('a booking that starts before cancellation completes cannot be canceled and retains details', async () => {
  let entries = [first, second]
  const state = mockApi({
    entries: () => entries,
    cancel: () => {
      entries = [second]
      return Response.json({ code: 'BOOKING_STARTED', message: 'This booking has already started and cannot be canceled.' }, { status: 409 })
    },
  })
  show(`/bookings?booking=${first.id}`)
  let dialog = await screen.findByRole('dialog', { name: 'Booking details' })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel booking' }))
  dialog = screen.getByRole('dialog', { name: 'Cancel this reservation?' })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel reservation' }))
  await within(dialog).findByText('This booking has already started and cannot be canceled.')
  await within(dialog).findByText('This booking is no longer available for cancellation.')
  assert.ok(within(dialog).getByText('Planning meeting'))
  assert.equal((within(dialog).getByRole('button', { name: 'Cancel reservation' }) as HTMLButtonElement).disabled, true)
  assert.deepEqual(state.cancellations, [first.id])
  assert.ok(!screen.queryByRole('heading', { name: 'Booking canceled' }))
})

test('network cancellation errors preserve the selected booking and permit a safe retry', async () => {
  let failure = true
  const entries = [first]
  let canceled = false
  const state = mockApi({
    entries: () => canceled ? [] : entries,
    cancel: () => {
      if (failure) throw new Error('Offline')
      canceled = true
      return new Response(null, { status: 204 })
    },
  })
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'Details for Planning meeting' }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Booking details' })).getByRole('button', { name: 'Cancel booking' }))
  const dialog = screen.getByRole('dialog', { name: 'Cancel this reservation?' })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel reservation' }))
  assert.match((await within(dialog).findByRole('alert')).textContent!, /Check the refreshed list/)
  assert.ok(within(dialog).getByText('Planning meeting'))
  await waitFor(() => assert.equal((within(dialog).getByRole('button', { name: 'Cancel reservation' }) as HTMLButtonElement).disabled, false))
  failure = false
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel reservation' }))
  await screen.findByRole('heading', { name: 'No upcoming bookings' })
  assert.deepEqual(state.cancellations, [first.id, first.id])
})

test('protected My bookings deep links survive login; expired cancellation hides private data', async () => {
  let session = 401
  const destination = `/bookings?booking=${first.id}`
  mockApi({ session: () => session, cancel: () => new Response(null, { status: 401 }) })
  window.history.replaceState(null, '', destination)
  const unauthenticated = render(<BrowserRouter><App /></BrowserRouter>)
  const login = await screen.findByRole('button', { name: 'Continue with Keycloak' })
  fireEvent.submit(login.closest('form')!)
  assert.equal(readReturnPath(), destination)
  assert.ok(!screen.queryByText('Planning meeting'))
  unauthenticated.unmount()
  session = 200
  window.history.replaceState(null, '', '/')
  render(<BrowserRouter><App /></BrowserRouter>)
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Booking details' })).getByRole('button', { name: 'Cancel booking' }))
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Cancel this reservation?' })).getByRole('button', { name: 'Cancel reservation' }))
  await screen.findByText('Your session has expired. Please sign in again.')
  assert.ok(!screen.queryByText('Planning meeting'))
  assert.ok(!screen.queryByRole('dialog'))
})

test('visibility refresh preserves the same employee dialog and clears private details when the account changes', async () => {
  let employeeId = 'employee-one'
  let sessionDelay: Promise<void> | undefined
  const state = mockApi({ employeeId: () => employeeId, sessionDelay: () => sessionDelay, entries: () => employeeId === 'employee-one' ? [first] : [second] })
  show(`/bookings?booking=${first.id}`)
  let dialog = await screen.findByRole('dialog', { name: 'Booking details' })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel booking' }))
  const visibility = Object.getOwnPropertyDescriptor(document, 'visibilityState')
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  try {
    fireEvent(document, new dom.window.Event('visibilitychange'))
    await waitFor(() => assert.ok(state.lists >= 2))
    dialog = await screen.findByRole('dialog', { name: 'Cancel this reservation?' })
    assert.ok(within(dialog).getByText('Planning meeting'))
    employeeId = 'employee-two'
    let releaseSession!: () => void
    sessionDelay = new Promise<void>(resolve => { releaseSession = resolve })
    fireEvent(document, new dom.window.Event('visibilitychange'))
    await screen.findByText('Checking your session…')
    assert.ok(!screen.queryByRole('dialog'))
    releaseSession()
    await screen.findByText('Room reservation')
    await screen.findByText('This booking is no longer upcoming.')
    assert.ok(!screen.queryByRole('dialog'))
    assert.ok(!screen.queryByText('Planning meeting'))
    fireEvent.click(screen.getByRole('button', { name: 'Employee account' }))
    assert.ok(within(await screen.findByRole('dialog', { name: 'Your account' })).getByText('employee-two'))
  } finally {
    if (visibility) Object.defineProperty(document, 'visibilityState', visibility)
    else Reflect.deleteProperty(document, 'visibilityState')
  }
})

test('the server determines the cancellation deadline even when the device clock is ahead', async t => {
  t.mock.method(Date, 'now', () => new Date('2030-01-07T14:01:00Z').getTime())
  const state = mockApi()
  show(`/bookings?booking=${first.id}`)
  const dialog = await screen.findByRole('dialog', { name: 'Booking details' })
  const cancel = within(dialog).getByRole('button', { name: 'Cancel booking' }) as HTMLButtonElement
  assert.equal(cancel.disabled, false)
  fireEvent.click(cancel)
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Cancel this reservation?' })).getByRole('button', { name: 'Cancel reservation' }))
  await screen.findByRole('heading', { name: 'Booking canceled' })
  assert.deepEqual(state.cancellations, [first.id])
})
