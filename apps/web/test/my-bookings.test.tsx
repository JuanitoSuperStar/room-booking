import React from 'react'
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { BrowserRouter, MemoryRouter } from 'react-router-dom'
import type { UpcomingBooking } from '../src/features/bookings/booking'
import { timeAfter } from '../src/features/bookings/booking'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:5173' })
dom.window.scrollTo = () => {}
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

test('history filters reset pagination and details show the captured room and owner events', async () => {
  mockApi()
  const fallback = globalThis.fetch
  const queries: URLSearchParams[] = []
  const item = { ...first, status: 'completed', roomLocation: 'Old wing', roomActive: false, allowedActions: [], version: 1 }
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost:5173')
    if (url.pathname.endsWith('/history/rooms')) return Response.json([{ id: first.roomId, name: 'Andes North' }])
    if (url.pathname.endsWith('/history')) {
      queries.push(url.searchParams)
      return Response.json({ items: [item], total: 21, page: Number(url.searchParams.get('page')), pageSize: 20 })
    }
    if (url.pathname.endsWith(first.id)) return Response.json({ ...item, currentRoomName: 'Andes North',
      events: [{ type: 'BOOKING_CONFIRMED', actorKind: 'legacy', version: 1, occurredAt: '2026-01-01T12:00:00Z', previous: null, current: item }] })
    return fallback(input, init)
  }
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'History' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Next page' }))
  await screen.findByText('Page 2 · 21 bookings')
  fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'completed' } })
  await screen.findByText('Page 1 · 21 bookings')
  assert.equal(queries.at(-1)?.get('status'), 'completed')
  assert.equal(queries.at(-1)?.get('page'), '1')
  assert.ok(screen.getByRole('option', { name: 'Andes North' }))
  fireEvent.click(screen.getByRole('button', { name: 'Details for Planning meeting' }))
  const dialog = await screen.findByRole('dialog')
  assert.ok(within(dialog).getByText('confirmed · legacy'))
  assert.ok(within(dialog).getByText('Current room name · Andes North'))
  assert.ok((within(dialog).getByRole('button', { name: 'Cancel booking' }) as HTMLButtonElement).disabled)
})

test('history handles failed reads, empty results and invalid date order', async () => {
  mockApi()
  const fallback = globalThis.fetch
  let reads = 0
  globalThis.fetch = async (input, init) => {
    const path = String(input)
    if (path.endsWith('/history/rooms')) return Response.json([])
    if (path.includes('/history?')) return ++reads === 1 ? new Response(null, { status: 503 })
      : Response.json({ items: [], total: 0, page: 1, pageSize: 20 })
    return fallback(input, init)
  }
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'History' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
  await screen.findByText('No booking history yet.')
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2030-02-01' } })
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2030-01-01' } })
  assert.ok(screen.getByText('Choose an end date on or after the start date.'))
})

test('history refresh returns to the last valid page when the filtered total shrinks', async () => {
  mockApi()
  const fallback = globalThis.fetch
  let total = 21
  const pages: number[] = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost:5173')
    if (url.pathname.endsWith('/history/rooms')) return Response.json(rooms)
    if (url.pathname.endsWith('/history')) {
      const page = Number(url.searchParams.get('page'))
      pages.push(page)
      const items = (page - 1) * 20 < total ? [{ ...first, status: 'upcoming' }] : []
      return Response.json({ items, total, page, pageSize: 20 })
    }
    return fallback(input, init)
  }
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'History' }))
  fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'upcoming' } })
  fireEvent.click(await screen.findByRole('button', { name: 'Next page' }))
  await screen.findByText('Page 2 · 21 bookings')
  total = 20
  fireEvent.click(screen.getByRole('button', { name: 'Refresh history' }))
  await waitFor(() => assert.deepEqual(pages.slice(-2), [2, 1]))
  await screen.findByText('Planning meeting')
  assert.equal(screen.queryByText('No bookings match these filters.'), null)
  assert.equal(screen.queryByRole('button', { name: 'Next page' }), null)
})

test('history rejects inaccessible details and refreshes both views after cancellation', async () => {
  const state = mockApi()
  const fallback = globalThis.fetch
  let denied = true
  globalThis.fetch = async (input, init) => {
    const path = String(input)
    const canceled = state.cancellations.length > 0
    const item = { ...first, roomLocation: null, roomActive: true, version: canceled ? 2 : 1,
      status: canceled ? 'canceled' : 'upcoming', allowedActions: canceled ? [] : ['cancel'] }
    if (path.endsWith('/history/rooms')) return Response.json(rooms)
    if (path.includes('/history?')) return Response.json({ items: [item], total: 1, page: 1, pageSize: 20 })
    if (path.endsWith(first.id) && !init?.method) return denied ? new Response(null, { status: 404 })
      : Response.json({ ...item, currentRoomName: first.roomName, events: [] })
    return fallback(input, init)
  }
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'History' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Details for Planning meeting' }))
  await screen.findByText('Booking not found.')
  assert.equal(screen.queryByRole('dialog'), null)
  denied = false
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel booking' }))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel reservation' }))
  await screen.findByText('Canceled')
  assert.deepEqual(state.cancellations, [first.id])
  fireEvent.click(screen.getByRole('button', { name: 'Upcoming' }))
  await screen.findByText('Sajama', { selector: 'option' })
  assert.equal(screen.queryByRole('button', { name: 'Details for Planning meeting' }), null)
})

test('rescheduling reuses owned slots, preserves a conflicting draft and retries an uncertain write with the same key', async () => {
  const state = mockApi()
  const fallback = globalThis.fetch
  const writes: { key: string | null; body: string }[] = []
  globalThis.fetch = async (input, init) => {
    const path = String(input)
    if (path.endsWith('/' + first.id)) return Response.json({ ...first, version: 1, allowedActions: ['cancel', 'reschedule'] })
    if (path.endsWith('/reschedule')) {
      writes.push({ key: new Headers(init?.headers).get('Idempotency-Key'), body: String(init?.body) })
      if (writes.length === 1) return Response.json({ code: 'BOOKING_CONFLICT', message: 'Slot taken' }, { status: 409 })
      if (writes.length === 2) throw new Error('Lost response')
      const updated = { ...first, startTime: '10:30', endTime: '11:30', version: 2 }
      state.bookings = [updated, second]
      return Response.json(updated)
    }
    return fallback(input, init)
  }
  show('/bookings?booking=' + first.id)
  fireEvent.click(await screen.findByRole('button', { name: 'Reschedule' }))
  const start = await screen.findByLabelText('New start') as HTMLSelectElement
  await waitFor(() => assert.equal(start.disabled, false))
  assert.equal((within(start).getByText('10:30') as HTMLOptionElement).disabled, false)
  fireEvent.change(start, { target: { value: '10:30' } })
  const confirm = async () => {
    fireEvent.click(await screen.findByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reschedule' }))
  }
  await confirm()
  await screen.findByText('Slot taken')
  assert.equal(start.value, '10:30')
  await confirm()
  fireEvent.click(await screen.findByRole('button', { name: 'Retry same request' }))
  await screen.findByText('Booking rescheduled.')
  assert.equal(writes.length, 3)
  assert.ok(writes[0].key)
  assert.notEqual(writes[0].key, writes[1].key)
  assert.deepEqual(writes[1], writes[2])
  assert.deepEqual(JSON.parse(writes[2].body), { version: 1, roomId: first.roomId, date: first.date, startTime: '10:30', durationMinutes: 60 })
})

test('a moved reservation cannot release stale occupied slots in the picker', async () => {
  mockApi()
  const fallback = globalThis.fetch
  let reads = 0
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith('/' + first.id)) {
      reads++
      const current = reads === 1 ? first : { ...first, startTime: '14:00', endTime: '15:00' }
      return Response.json({ ...current, version: reads === 1 ? 1 : 2, allowedActions: ['cancel', 'reschedule'] })
    }
    return fallback(input, init)
  }
  show('/bookings?booking=' + first.id)
  fireEvent.click(await screen.findByRole('button', { name: 'Reschedule' }))
  await screen.findByText(/The reservation changed/)
  const start = screen.getByLabelText('New start') as HTMLSelectElement
  assert.ok(start.disabled)
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => assert.equal(start.disabled, false))
  assert.ok((within(start).getByText('10:30') as HTMLOptionElement).disabled)
})

test('a failed availability read and inactive destination retain the selected room and block confirmation', async () => {
  mockApi()
  const fallback = globalThis.fetch
  let inactive = false
  globalThis.fetch = async (input, init) => {
    const path = String(input)
    if (path.endsWith('/' + first.id)) return Response.json({ ...first, version: 1, allowedActions: ['cancel', 'reschedule'] })
    if (path === '/api/rooms' && inactive) return Response.json(rooms.filter(room => room.id !== first.roomId))
    if (path.includes('/availability?')) return new Response(null, { status: 503 })
    return fallback(input, init)
  }
  show('/bookings?booking=' + first.id)
  fireEvent.click(await screen.findByRole('button', { name: 'Reschedule' }))
  await screen.findByText(/Unable to load availability/)
  inactive = true
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await screen.findByText('Choose an active destination room.')
  const room = screen.getByLabelText('Destination room') as HTMLSelectElement
  assert.equal(room.value, first.roomId)
  assert.ok(room.selectedOptions[0].disabled)
  assert.ok((screen.getByRole('button', { name: 'Confirm reschedule' }) as HTMLButtonElement).disabled)
})


test('calendar export requires fresh consent and allows retry after a failed download', async () => {
  mockApi()
  const fetchBooking = globalThis.fetch
  const requests: string[] = []
  globalThis.fetch = async (input, init) => {
    if (!String(input).includes('/calendar.ics')) return fetchBooking(input, init)
    requests.push(String(input))
    return new Response(null, { status: 503 })
  }
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'Details for Planning meeting' }))
  const checkbox = screen.getByRole('checkbox', { name: 'Include private title' }) as HTMLInputElement
  const download = screen.getByRole('button', { name: 'Download calendar (.ics)' })
  assert.equal(checkbox.checked, false)
  fireEvent.click(checkbox)
  fireEvent.click(download)
  await screen.findByText('Unable to download the calendar file. Try again.')
  assert.equal(checkbox.checked, false)
  fireEvent.click(download)
  await screen.findByText('Unable to download the calendar file. Try again.')
  const path = '/api/bookings/' + first.id + '/calendar.ics'
  assert.deepEqual(requests, [path + '?includeTitle=true', path])
})
