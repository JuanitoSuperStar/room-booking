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
    return Response.json({ dates, expiresAt: new Date(Date.now() + 300000) })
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
  resolve(Response.json({ dates, expiresAt: new Date(Date.now() + 300000) }))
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
