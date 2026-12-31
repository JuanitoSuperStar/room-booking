import React from 'react'
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { MemoryRouter } from 'react-router-dom'
import type { Availability } from '../src/features/availability/availability'
import { canReserve, timeAfter, type BookingRequest } from '../src/features/bookings/booking'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:5173' })
dom.window.scrollTo = () => {}
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false }
const { render, screen, within, fireEvent, waitFor, cleanup } = await import('@testing-library/react')
const { App } = await import('../src/app/App')
const { RoomAvailability } = await import('../src/features/availability/RoomAvailability')
const { ToastProvider } = await import('../src/shared/ui/Toast')
const originalFetch = globalThis.fetch
afterEach(() => { cleanup(); globalThis.fetch = originalFetch })
after(() => dom.window.close())

const roomId = 'room-andes', date = '2030-01-07'
const rooms = [{ id: roomId, name: 'Andes' }]
const booked = new Set<string>()
let requests: BookingRequest[] = []
let availabilityReads = 0
const confirmationId = '1f67f1fc-77ea-414f-abad-31c0820cfddb'

function schedule(): Availability {
  const slots = Array.from({ length: 20 }, (_, index) => {
    const startTime = timeAfter('08:00', index * 30)
    return {
      startTime, endTime: timeAfter(startTime, 30),
      status: startTime === '08:00' ? 'past' as const
        : booked.has(startTime) ? 'occupied' as const : 'available' as const,
    }
  })
  return { roomId, date, timeZone: 'America/La_Paz', openingHours: { startTime: '08:00', endTime: '18:00' }, slots }
}

function confirmed(input: BookingRequest) {
  for (let index = 0; index < input.durationMinutes / 30; index++) booked.add(timeAfter(input.startTime, index * 30))
  return Response.json({ id: confirmationId, ...input, endTime: timeAfter(input.startTime, input.durationMinutes), title: input.title ?? null }, { status: 201 })
}

function mockApi(post: (input: BookingRequest) => Response | Promise<Response> = confirmed) {
  booked.clear()
  booked.add('10:30')
  requests = []
  availabilityReads = 0
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input), 'http://localhost:5173')
    if (url.pathname === '/api/notifications') return Response.json({ items: [], unreadCount: 0 })
    if (url.pathname === '/api/health') return Response.json({ status: 'ok' })
    if (url.pathname === '/api/auth/me') return Response.json({ employeeId: 'employee-one', displayName: 'Employee One', roles: ['employee'], permissions: [] })
    if (url.pathname === '/api/rooms') return Response.json(rooms)
    if (url.pathname === '/api/bookings') {
      assert.equal(options?.method, 'POST')
      assert.equal(new Headers(options.headers).get('Content-Type'), 'application/json')
      const body = JSON.parse(String(options.body))
      requests.push(body)
      return post(body)
    }
    assert.equal(url.pathname, '/api/rooms/room-andes/availability')
    assert.equal(url.searchParams.get('date'), date)
    availabilityReads++
    return Response.json(schedule())
  }
}

function showAgenda(onSessionExpired = () => assert.fail('Unexpected expired session')) {
  return render(
    <MemoryRouter initialEntries={[`/availability?room=${roomId}&date=${date}`]}>
      <ToastProvider><RoomAvailability onSessionExpired={onSessionExpired} /></ToastProvider>
    </MemoryRouter>,
  )
}

async function open(start: string) {
  fireEvent.click(await screen.findByRole('button', { name: `${start} Available` }))
  return screen.findByRole('dialog', { name: 'Book Andes' })
}

test('only available slots and contiguous supported durations can be selected', async () => {
  mockApi()
  showAgenda()
  assert.equal((await screen.findByRole('button', { name: '08:00 Past' }) as HTMLButtonElement).disabled, true)
  assert.equal((screen.getByRole('button', { name: '10:30 Occupied' }) as HTMLButtonElement).disabled, true)
  let dialog = await open('10:00')
  assert.equal((within(dialog).getByRole('option', { name: '30 minutes' }) as HTMLOptionElement).disabled, false)
  assert.equal((within(dialog).getByRole('option', { name: '60 minutes' }) as HTMLOptionElement).disabled, true)
  assert.equal((within(dialog).getByRole('option', { name: '90 minutes' }) as HTMLOptionElement).disabled, true)
  fireEvent.click(within(dialog).getByRole('button', { name: 'Back' }))
  dialog = await open('17:30')
  assert.equal((within(dialog).getByRole('option', { name: '30 minutes' }) as HTMLOptionElement).disabled, false)
  assert.equal((within(dialog).getByRole('option', { name: '60 minutes' }) as HTMLOptionElement).disabled, true)
  assert.equal((within(dialog).getByRole('option', { name: '90 minutes' }) as HTMLOptionElement).disabled, true)
})

test('booking confirmation submits once, displays details and refreshes occupied slots', async () => {
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  mockApi(async input => { await waiting; return confirmed(input) })
  showAgenda()
  const dialog = await open('11:00')
  fireEvent.change(within(dialog).getByLabelText('Duration'), { target: { value: '90' } })
  assert.ok(within(dialog).getByText('11:00–12:30 · 90 minutes'))
  fireEvent.change(within(dialog).getByLabelText('Meeting title (optional)'), { target: { value: 'Planning session' } })
  const submit = within(dialog).getByRole('button', { name: 'Confirm booking' })
  fireEvent.click(submit)
  fireEvent.submit(submit.closest('form')!)
  assert.equal(requests.length, 1)
  assert.equal((within(dialog).getByRole('button', { name: 'Back' }) as HTMLButtonElement).disabled, true)
  release()
  assert.ok(await screen.findByRole('heading', { name: 'Booking confirmed' }))
  assert.ok(screen.getByText('Planning session'))
  assert.equal(screen.getByRole('heading', { name: 'Booking confirmed' }), document.activeElement)
  assert.ok(await screen.findByText('Andes · Monday, January 7 · 11:00–12:30'))
  assert.ok(await screen.findByRole('button', { name: '11:30 Occupied' }))
  assert.ok(screen.getAllByRole('status').some(node => node.textContent === 'Booking confirmed.'))
  assert.equal(screen.queryByRole('dialog'), null)
  assert.equal(availabilityReads, 2)
  assert.deepEqual(requests, [{ roomId, date, startTime: '11:00', durationMinutes: 90, title: 'Planning session' }])
})

test('conflict refreshes the same agenda and keeps the form input for another start', async () => {
  mockApi(input => {
    if (requests.length === 1) {
      booked.add(input.startTime)
      return Response.json({ code: 'BOOKING_CONFLICT', message: 'This room is already booked for the selected time.' }, { status: 409 })
    }
    return confirmed(input)
  })
  showAgenda()
  const dialog = await open('11:00')
  fireEvent.change(within(dialog).getByLabelText('Duration'), { target: { value: '60' } })
  fireEvent.change(within(dialog).getByLabelText('Meeting title (optional)'), { target: { value: 'Keep this title' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm booking' }))
  assert.match((await within(dialog).findByRole('alert')).textContent!, /already occupied/)
  await waitFor(() => {
    assert.equal((within(dialog).getByRole('option', { name: '11:00 · occupied' }) as HTMLOptionElement).disabled, true)
    assert.equal((within(dialog).getByLabelText('Start time') as HTMLSelectElement).value, '11:00')
    assert.equal((within(dialog).getByLabelText('Meeting title (optional)') as HTMLInputElement).value, 'Keep this title')
    assert.equal((within(dialog).getByLabelText('Duration') as HTMLSelectElement).value, '60')
  })
  assert.equal((within(dialog).getByRole('button', { name: 'Confirm booking' }) as HTMLButtonElement).disabled, true)
  fireEvent.change(within(dialog).getByLabelText('Start time'), { target: { value: '12:00' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm booking' }))
  await screen.findByRole('heading', { name: 'Booking confirmed' })
  assert.deepEqual(requests[1], { roomId, date, startTime: '12:00', durationMinutes: 60, title: 'Keep this title' })
})

test('expired creation session returns to the authentication flow', async () => {
  mockApi(() => Response.json({ code: 'AUTHENTICATION_REQUIRED', message: 'Sign in to make a booking.' }, { status: 401 }))
  let expired = 0
  showAgenda(() => { expired++ })
  const dialog = await open('12:00')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm booking' }))
  await waitFor(() => assert.equal(expired, 1))
  assert.equal(requests[0].title, undefined)
})

test('a failed network request leaves the form intact while checking availability', async () => {
  mockApi(() => { throw new Error('Network failure') })
  showAgenda()
  const dialog = await open('12:00')
  fireEvent.change(within(dialog).getByLabelText('Meeting title (optional)'), { target: { value: 'Retry later' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm booking' }))
  assert.match((await within(dialog).findByRole('alert')).textContent!, /Check the refreshed availability/)
  await waitFor(() => assert.equal((within(dialog).getByRole('button', { name: 'Confirm booking' }) as HTMLButtonElement).disabled, false))
  assert.equal((within(dialog).getByLabelText('Meeting title (optional)') as HTMLInputElement).value, 'Retry later')
  assert.equal(availabilityReads, 2)
})

test('returning to the agenda revalidates the session and refreshes selectable slots', async () => {
  mockApi()
  render(<MemoryRouter initialEntries={[`/availability?room=${roomId}&date=${date}`]}><App /></MemoryRouter>)
  await screen.findByRole('button', { name: '11:00 Available' })
  booked.add('11:00')
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  try {
    fireEvent(document, new dom.window.Event('visibilitychange'))
    assert.ok(await screen.findByRole('button', { name: '11:00 Occupied' }))
    assert.equal(availabilityReads, 2)
  } finally {
    Reflect.deleteProperty(document, 'visibilityState')
  }
})

test('reservations must fit a single effective opening, including the midnight boundary', () => {
  const day = schedule()
  day.openWindows = [{ startTime: '08:00', endTime: '09:00' }, { startTime: '09:30', endTime: '18:00' }]
  assert.equal(canReserve(day, '08:30', 30), true)
  assert.equal(canReserve(day, '08:30', 60), false)
  day.openWindows = [{ startTime: '23:30', endTime: '24:00' }]
  day.slots = [{ startTime: '23:30', endTime: '24:00', status: 'available' }]
  assert.equal(canReserve(day, '23:30', 30), true)
  assert.equal(canReserve(day, '23:30', 60), false)
})

test('weekly preview lists each date without booking and drops stale results', async () => {
  mockApi()
  const fallback = globalThis.fetch
  const dates = [
    { date, status: 'available' },
    { date: '2030-01-14', status: 'closed' },
    { date: '2030-01-21', status: 'occupied' },
  ]
  let resolve!: (response: Response) => void
  let calls = 0
  globalThis.fetch = async (input, options) => {
    if (String(input) !== '/api/booking-series/preview') return fallback(input, options)
    assert.equal(options?.method, 'POST')
    assert.deepEqual(JSON.parse(String(options?.body)), {
      roomId, firstDate: date, endDate: '2030-01-21', startTime: '10:00', durationMinutes: 30,
    })
    if (++calls === 1) return new Promise<Response>(done => { resolve = done })
    return Response.json({ previewId: confirmationId, dates, expiresAt: new Date(Date.now() + 300000) })
  }
  showAgenda()
  const dialog = within(await open('10:00'))
  fireEvent.click(dialog.getByLabelText('Repeat weekly'))
  const end = dialog.getByLabelText('End date (inclusive)')
  fireEvent.change(end, { target: { value: '2030-04-01' } })
  const action = dialog.getByRole('button', { name: 'Preview dates' }) as HTMLButtonElement
  assert.ok(action.disabled)
  fireEvent.change(end, { target: { value: '2030-01-21' } })
  fireEvent.click(action)
  fireEvent.change(end, { target: { value: '2030-01-14' } })
  resolve(Response.json({ previewId: confirmationId, dates, expiresAt: new Date(Date.now() + 300000) }))
  fireEvent.change(end, { target: { value: '2030-01-21' } })
  fireEvent.click(action)
  await dialog.findByText('1 of 3 dates available')
  assert.ok(dialog.getByText('Room closed'))
  assert.ok(dialog.getByText('Occupied'))
  assert.equal(requests.length, 0)
  assert.equal(calls, 2)
  fireEvent.click(dialog.getByLabelText('Repeat weekly'))
  assert.ok(dialog.getByRole('button', { name: 'Confirm booking' }))
})

test('an expired weekly preview preserves the draft and permits a fresh preview', async () => {
  mockApi()
  const fallback = globalThis.fetch
  let calls = 0
  globalThis.fetch = async (input, options) => {
    if (String(input) !== '/api/booking-series/preview') return fallback(input, options)
    return Response.json({
      previewId: confirmationId,
      expiresAt: new Date(Date.now() + (calls++ ? 300000 : -1)),
      dates: [{ date, status: 'available' }, { date: '2030-01-14', status: 'closed' }],
    })
  }
  showAgenda()
  const dialog = within(await open('10:00'))
  fireEvent.click(dialog.getByLabelText('Repeat weekly'))
  const end = dialog.getByLabelText('End date (inclusive)') as HTMLInputElement
  const title = dialog.getByLabelText('Meeting title (optional)') as HTMLInputElement
  fireEvent.change(end, { target: { value: '2030-01-14' } })
  fireEvent.change(title, { target: { value: 'Planning' } })
  fireEvent.submit(title.form!)
  await dialog.findByText(/Preview expired/)
  assert.equal(end.value, '2030-01-14')
  assert.equal(title.value, 'Planning')
  fireEvent.submit(title.form!)
  await dialog.findByText('1 of 2 dates available')
  assert.equal(requests.length, 0)
})

test('an unauthorized weekly preview invokes session recovery without submitting a booking', async () => {
  mockApi()
  const fallback = globalThis.fetch
  globalThis.fetch = async (input, options) => String(input) === '/api/booking-series/preview'
    ? new Response(null, { status: 401 }) : fallback(input, options)
  let expired = false
  showAgenda(() => { expired = true })
  const dialog = within(await open('10:00'))
  fireEvent.click(dialog.getByLabelText('Repeat weekly'))
  fireEvent.click(dialog.getByRole('button', { name: 'Preview dates' }))
  await waitFor(() => assert.ok(expired))
  assert.equal(requests.length, 0)
})

function seriesApi(confirm: (request: RequestInit) => Promise<Response>) {
  mockApi()
  const fallback = globalThis.fetch
  let previews = 0
  globalThis.fetch = async (input, options) => {
    if (String(input) === '/api/booking-series/preview') {
      return Response.json({
        previewId: confirmationId, expiresAt: new Date(Date.now() + 300000),
        dates: [
          { date, status: 'available' },
          { date: '2030-01-14', status: 'closed' },
          { date: '2030-01-21', status: previews++ ? 'occupied' : 'available' },
        ],
      })
    }
    if (String(input) === '/api/booking-series') return confirm(options!)
    return fallback(input, options)
  }
}

async function reviewSeries() {
  const dialog = within(await open('10:00'))
  fireEvent.click(dialog.getByLabelText('Repeat weekly'))
  fireEvent.change(dialog.getByLabelText('End date (inclusive)'), { target: { value: '2030-01-21' } })
  fireEvent.click(dialog.getByRole('button', { name: 'Preview dates' }))
  const review = await dialog.findByRole('button', { name: 'Review dates' }) as HTMLButtonElement
  assert.ok(review.disabled)
  fireEvent.click(dialog.getByRole('checkbox', { name: /January 14.*Room closed/ }))
  assert.ok(!review.disabled)
  fireEvent.click(dialog.getByRole('checkbox', { name: /January 7.*Available/ }))
  fireEvent.click(dialog.getByRole('checkbox', { name: /January 21.*Available/ }))
  assert.ok(review.disabled)
  fireEvent.click(dialog.getByRole('checkbox', { name: /January 7.*Available/ }))
  fireEvent.click(dialog.getByRole('checkbox', { name: /January 21.*Available/ }))
  fireEvent.click(review)
  assert.ok(dialog.getByText('Review weekly bookings'))
  return dialog
}

test('weekly confirmation requires review and replays the exact request after a lost response', async () => {
  const attempts: RequestInit[] = []
  seriesApi(async options => {
    attempts.push(options)
    if (attempts.length === 1) throw new Error('Lost response')
    return Response.json({
      seriesId: confirmationId, revision: 1, excludedDates: ['2030-01-14'],
      bookings: [date, '2030-01-21'].map(originalDate => ({ originalDate, bookingId: crypto.randomUUID() })),
    }, { status: 201 })
  })
  showAgenda()
  const dialog = await reviewSeries()
  assert.equal(attempts.length, 0)
  fireEvent.click(dialog.getByRole('button', { name: 'Confirm series' }))
  await dialog.findByText(/Confirmation is uncertain/)
  fireEvent.click(dialog.getByRole('button', { name: 'Retry confirmation' }))
  await screen.findByText('Booking series confirmed.')
  assert.equal(attempts.length, 2)
  assert.equal(attempts[0].body, attempts[1].body)
  assert.deepEqual(JSON.parse(String(attempts[0].body)), { previewId: confirmationId, excludedDates: ['2030-01-14'] })
  const key = new Headers(attempts[0].headers).get('Idempotency-Key')
  assert.ok(key)
  assert.equal(key, new Headers(attempts[1].headers).get('Idempotency-Key'))
  assert.equal(requests.length, 0)
})

test('a changed date preserves exclusions, focuses the conflict and requires another review', async () => {
  seriesApi(async () => Response.json({
    code: 'PREVIEW_CHANGED', message: 'Availability changed.', changes: [{ date: '2030-01-21', reason: 'occupied' }],
  }, { status: 409 }))
  showAgenda()
  const dialog = await reviewSeries()
  fireEvent.click(dialog.getByRole('button', { name: 'Confirm series' }))
  const changed = await dialog.findByRole('checkbox', { name: /January 21.*Occupied/ })
  assert.equal(document.activeElement, changed)
  assert.equal((dialog.getByRole('checkbox', { name: /January 14.*Room closed/ }) as HTMLInputElement).checked, true)
  assert.ok((dialog.getByRole('button', { name: 'Review dates' }) as HTMLButtonElement).disabled)
  assert.equal(dialog.queryByRole('button', { name: 'Confirm series' }), null)
})

test('an invalid receipt stays pending across navigation and is discarded on identity change', async () => {
  seriesApi(async () => Response.json({ seriesId: confirmationId, revision: 1, bookings: [], excludedDates: [] }, { status: 201 }))
  const fallback = globalThis.fetch
  let employeeId = 'employee-one'
  globalThis.fetch = async (input, options) => {
    if (String(input) === '/api/auth/me') return Response.json({ employeeId, displayName: employeeId, roles: ['employee'], permissions: [] })
    if (String(input) === '/api/bookings' && !options?.method) return Response.json([])
    return fallback(input, options)
  }
  render(<MemoryRouter initialEntries={[`/availability?room=${roomId}&date=${date}`]}><App /></MemoryRouter>)
  const dialog = await reviewSeries()
  fireEvent.click(dialog.getByRole('button', { name: 'Confirm series' }))
  await dialog.findByText(/Confirmation is uncertain/)
  fireEvent.click(dialog.getByRole('link', { name: 'My bookings' }))
  await screen.findByRole('button', { name: 'Retry confirmation' })
  employeeId = 'employee-two'
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  try {
    fireEvent(document, new dom.window.Event('visibilitychange'))
    await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Retry confirmation' }), null))
    await screen.findByRole('button', { name: 'Employee account' })
  } finally {
    Reflect.deleteProperty(document, 'visibilityState')
  }
})


test('a definitive confirmation rejection unlocks the draft without another write', async () => {
  for (const [status, code] of [[400, 'INVALID_BOOKING'], [403, 'INVALID_ORIGIN'], [409, 'IDEMPOTENCY_CONFLICT']] as const) {
    let attempts = 0
    seriesApi(async () => {
      attempts++
      return Response.json({ code, message: 'Request rejected.' }, { status })
    })
    showAgenda()
    const dialog = await reviewSeries()
    fireEvent.click(dialog.getByRole('button', { name: 'Confirm series' }))
    await dialog.findByRole('alert')
    assert.equal(dialog.queryByRole('button', { name: 'Retry confirmation' }), null)
    assert.ok(dialog.getByRole('button', { name: 'Preview dates' }))
    assert.equal(attempts, 1)
    cleanup()
  }
})

test('a rejected retry after navigation reports the expired preview in the workspace', async () => {
  let attempts = 0
  seriesApi(async () => {
    if (++attempts === 1) throw new Error('Lost response')
    return Response.json({ code: 'PREVIEW_EXPIRED', message: 'Preview expired. Request a new preview.' }, { status: 409 })
  })
  const fallback = globalThis.fetch
  globalThis.fetch = async (input, options) => String(input) === '/api/bookings' && !options?.method
    ? Response.json([]) : fallback(input, options)
  render(<MemoryRouter initialEntries={[`/availability?room=${roomId}&date=${date}`]}><App /></MemoryRouter>)
  const dialog = await reviewSeries()
  fireEvent.click(dialog.getByRole('button', { name: 'Confirm series' }))
  await dialog.findByText(/Confirmation is uncertain/)
  fireEvent.click(dialog.getByRole('link', { name: 'My bookings' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Retry confirmation' }))
  await screen.findByText('Preview expired. Request a new preview.')
  assert.equal(screen.queryByRole('button', { name: 'Retry confirmation' }), null)
  assert.equal(attempts, 2)
})

function manageSeries(cancel: (options: RequestInit) => Promise<Response>) {
  mockApi()
  const fallback = globalThis.fetch
  const seriesId = crypto.randomUUID()
  const booking = { id: crypto.randomUUID(), seriesId, title: 'Planning', roomName: 'Sajama', roomId: 'room-sajama',
    date: '2030-01-22', startTime: '11:00', endTime: '12:00', durationMinutes: 60, status: 'upcoming' }
  const single = { ...booking, id: crypto.randomUUID(), seriesId: undefined, title: 'Standalone' }
  const preview = { previewId: crypto.randomUUID(), expiresAt: new Date(Date.now() + 300000), revision: 2,
    targets: [{ bookingId: booking.id, roomName: 'Sajama', startsAt: '2030-01-22T15:00:00Z', endsAt: '2030-01-22T16:00:00Z' }] }
  const detail = { seriesId, roomName: 'Andes', pattern: { roomId, firstDate: date, endDate: '2030-01-21',
    startTime: '10:00', durationMinutes: 60, title: booking.title },
    entries: [
      { originalDate: date, booking: { ...booking, date, status: 'canceled' } },
      { originalDate: '2030-01-14', excluded: true, booking: null },
      { originalDate: '2030-01-21', booking },
    ],
  }
  const base = '/api/booking-series/' + seriesId
  let canceled = false
  let previews = 0
  globalThis.fetch = async (input, options) => {
    const url = String(input)
    if (url === '/api/bookings') return Response.json(canceled ? [single] : [booking, single])
    if (url === '/api/bookings/history/rooms') return Response.json(rooms)
    if (url.startsWith('/api/bookings/history?')) return Response.json({
      items: [{ ...booking, status: canceled ? 'canceled' : 'upcoming' }], page: 1, total: 1, pageSize: 20,
    })
    if (url === '/api/bookings/' + booking.id) return Response.json({
      ...booking, events: [], allowedActions: ['cancel'], roomActive: true, currentRoomName: booking.roomName,
    })
    if (url === base) return Response.json(detail)
    if (url === base + '/cancel-preview') {
      assert.equal(options?.method, 'POST')
      assert.equal(options?.body, '{}')
      previews++
      if (canceled) return Response.json({ code: 'ACTION_UNAVAILABLE', message: 'No remaining bookings.' }, { status: 409 })
      return Response.json(preview)
    }
    if (url === base + '/cancel') return cancel(options!)
    return fallback(input, options)
  }
  render(<MemoryRouter initialEntries={['/bookings']}><App /></MemoryRouter>)
  return {
    preview, booking, detail, previews: () => previews,
    cancelExternally() {
      canceled = true
      booking.status = 'canceled'
    },
    receipt() {
      canceled = true
      return Response.json({ seriesId, revision: 3, canceledIds: [booking.id] })
    },
  }
}

async function reviewCancellation() {
  fireEvent.click(await screen.findByRole('button', { name: /View series for Planning/ }))
  const dialog = within(await screen.findByRole('dialog', { name: 'Weekly series' }))
  fireEvent.click(await dialog.findByRole('button', { name: 'Cancel remaining bookings' }))
  await dialog.findByRole('heading', { name: 'Cancel 1 remaining booking?' })
  assert.ok(dialog.getByText(/January 22, 2030.*11:00–12:00/))
  return dialog
}

test('either tab opens the series, showing exclusions, exceptions and the original pattern', async () => {
  manageSeries(async () => assert.fail('Unexpected cancellation'))
  const link = await screen.findByRole('button', { name: /View series for Planning/ })
  assert.equal(screen.queryByRole('button', { name: /View series for Standalone/ }), null)
  link.focus()
  fireEvent.click(link)
  const dialog = within(await screen.findByRole('dialog', { name: 'Weekly series' }))
  assert.ok(await dialog.findByText('Excluded'))
  assert.ok(dialog.getByText(/Moved to.*January 22.*Sajama.*11:00–12:00/))
  assert.ok(dialog.getByText('Canceled'))
  assert.ok(dialog.getByText(/Weekly.*Andes.*10:00–11:00/))
  fireEvent(screen.getByRole('dialog'), new dom.window.Event('cancel', { cancelable: true }))
  assert.ok(document.activeElement === link)
  fireEvent.click(screen.getByRole('button', { name: 'History' }))
  fireEvent.click(await screen.findByRole('button', { name: /View series for Planning/ }))
  assert.ok(await screen.findByText('Excluded'))
})

test('a changed or expired cancellation requires another preview and explicit review', async () => {
  for (const code of ['PREVIEW_CHANGED', 'PREVIEW_EXPIRED']) {
    let attempts = 0
    const state = manageSeries(async () => {
      attempts++
      return Response.json({ code, message: 'Review the new targets.' }, { status: 409 })
    })
    const dialog = await reviewCancellation()
    assert.equal(attempts, 0)
    fireEvent.click(dialog.getByRole('button', { name: 'Confirm cancellation' }))
    await dialog.findByText('Review the new targets.')
    assert.equal(dialog.queryByRole('button', { name: 'Confirm cancellation' }), null)
    fireEvent.click(await dialog.findByRole('button', { name: 'Cancel remaining bookings' }))
    await dialog.findByRole('button', { name: 'Confirm cancellation' })
    assert.equal(state.previews(), 2)
    assert.equal(attempts, 1)
    cleanup()
  }
})

test('stale cancellation responses refresh history and the upcoming count even when dismissed', async () => {
  for (const code of ['PREVIEW_CHANGED', 'ACTION_UNAVAILABLE']) {
    const state = manageSeries(async () => {
      assert.equal(code, 'PREVIEW_CHANGED')
      state.cancelExternally()
      return Response.json({ code, message: 'Bookings changed.' }, { status: 409 })
    })
    fireEvent.click(await screen.findByRole('button', { name: 'History' }))
    fireEvent.click(await screen.findByRole('button', { name: /View series for Planning/ }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Weekly series' }))
    const review = await dialog.findByRole('button', { name: 'Cancel remaining bookings' })
    if (code === 'ACTION_UNAVAILABLE') state.cancelExternally()
    fireEvent.click(review)
    if (code === 'PREVIEW_CHANGED') {
      fireEvent.click(await dialog.findByRole('button', { name: 'Confirm cancellation' }))
      await dialog.findByText('Bookings changed.')
    } else {
      await dialog.findByText('No remaining bookings to cancel.')
    }
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }))
    await screen.findByText('Canceled')
    await screen.findByText('1 upcoming reservation')
    fireEvent.click(screen.getByRole('button', { name: 'Upcoming' }))
    assert.equal(screen.queryByRole('button', { name: /View series/ }), null)
    assert.equal(state.previews(), 1)
    cleanup()
  }
})

test('a lost cancellation receipt survives dismissal and replays the same request after expiry', async () => {
  const attempts: RequestInit[] = []
  const state = manageSeries(async options => {
    attempts.push(options)
    if (attempts.length === 1) throw new Error('Lost response')
    return state.receipt()
  })
  const dialog = await reviewCancellation()
  fireEvent.click(dialog.getByRole('button', { name: 'Confirm cancellation' }))
  await dialog.findByText(/Cancellation is uncertain/)
  fireEvent.click(dialog.getByRole('button', { name: 'Close' }))
  state.preview.expiresAt = new Date(0)
  fireEvent.click(screen.getByRole('button', { name: 'History' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Retry cancellation' }))
  await screen.findByText('Remaining bookings canceled.')
  assert.equal(attempts.length, 2)
  assert.equal(attempts[0].body, JSON.stringify({ previewId: state.preview.previewId }))
  assert.equal(attempts[0].body, attempts[1].body)
  assert.equal(new Headers(attempts[0].headers).get('Idempotency-Key'), new Headers(attempts[1].headers).get('Idempotency-Key'))
  assert.equal(state.previews(), 1)
  await screen.findByText('Canceled')
  fireEvent.click(screen.getByRole('button', { name: 'Upcoming' }))
  await waitFor(() => assert.equal(screen.queryByRole('button', { name: /View series/ }), null))
})

test('calendar consent resets between booking and series downloads in both tabs', async t => {
  const { booking } = manageSeries(async () => assert.fail('Unexpected cancellation'))
  const fallback = globalThis.fetch
  const downloads: string[] = []
  t.mock.method(dom.window.HTMLAnchorElement.prototype, 'click', function () {
    assert.equal(this.download, 'room-booking.ics')
    downloads.push(this.href)
  })
  const requests: string[] = []
  globalThis.fetch = async (input, options) => {
    if (!String(input).includes('/calendar.ics')) return fallback(input, options)
    requests.push(String(input))
    return new Response('BEGIN:VCALENDAR', { headers: { 'Content-Type': 'text/calendar; charset=utf-8' } })
  }
  for (const tab of ['Upcoming', 'History']) {
    fireEvent.click(await screen.findByRole('button', { name: tab }))
    fireEvent.click(await screen.findByRole('button', { name: 'Details for Planning' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Booking details' }))
    const title = await dialog.findByRole<HTMLInputElement>('checkbox', { name: 'Include private title' })
    assert.equal(title.checked, false)
    assert.ok(dialog.getByRole('radio', { name: 'This booking', checked: true }))
    fireEvent.click(title)
    fireEvent.click(dialog.getByRole('radio', { name: 'Entire series' }))
    assert.equal(title.checked, false)
    assert.ok(dialog.getByText(/create duplicates/))
    fireEvent.click(title)
    const button = dialog.getByRole('button', { name: 'Download series (.ics)' })
    fireEvent.click(button)
    fireEvent.click(button)
    assert.equal(title.checked, false)
    await waitFor(() => assert.equal(downloads.length, requests.length))
    assert.equal(requests.at(-1), '/api/booking-series/' + booking.seriesId + '/calendar.ics?includeTitle=true')
    fireEvent.click(dialog.getByRole('radio', { name: 'This booking' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Download calendar (.ics)' }))
    await waitFor(() => assert.equal(downloads.length, requests.length))
    assert.equal(requests.at(-1), '/api/bookings/' + booking.id + '/calendar.ics')
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }))
  }
  assert.equal(requests.length, 4)
})

test('series export refreshes unavailable bookings and hides during cancellation review', async () => {
  const state = manageSeries(async () => assert.fail('Unexpected cancellation'))
  const fallback = globalThis.fetch
  globalThis.fetch = async (input, options) => {
    if (!String(input).endsWith('/calendar.ics')) return fallback(input, options)
    state.cancelExternally()
    return new Response(null, { status: 409 })
  }
  const dialog = await reviewCancellation()
  assert.equal(dialog.queryByRole('button', { name: 'Download series (.ics)' }), null)
  fireEvent.click(dialog.getByRole('button', { name: 'Keep bookings' }))
  fireEvent.click(dialog.getByRole('button', { name: 'Download series (.ics)' }))
  await dialog.findByText('This series is no longer available for export.')
  await dialog.findByText('No remaining bookings to cancel.')
  assert.equal(dialog.queryByRole('button', { name: 'Download series (.ics)' }), null)
  await screen.findByText('1 upcoming reservation')
})
