import React from 'react'
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { BrowserRouter, MemoryRouter } from 'react-router-dom'
import type { Notification, NotificationInbox } from '../src/features/notifications/notifications'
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

const booking: UpcomingBooking = {
  id: '1f67f1fc-77ea-414f-abad-31c0820cfddb', roomId: 'room-andes', roomName: 'Andes',
  date: '2030-01-07', startTime: '10:00', endTime: '10:30', durationMinutes: 30, title: 'Planning meeting',
}
const confirmation: Notification = {
  id: '2f67f1fc-77ea-414f-abad-31c0820cfddb', bookingId: booking.id, type: 'BOOKING_CONFIRMED',
  createdAt: '2026-12-20T20:00:00.000Z', readAt: null,
  roomName: booking.roomName, date: booking.date, startTime: booking.startTime, endTime: booking.endTime,
}
const cancellation: Notification = {
  ...confirmation, id: '3f67f1fc-77ea-414f-abad-31c0820cfddb', type: 'BOOKING_CANCELED',
  createdAt: '2026-12-20T20:02:00.000Z',
}
const foreign: Notification = {
  ...confirmation, id: '4f67f1fc-77ea-414f-abad-31c0820cfddb', roomName: 'Sajama',
}
const room = { id: booking.roomId, name: booking.roomName }

function mockApi(options: {
  preferences?: (request?: RequestInit) => Response | Promise<Response>
  initial?: Notification[]
  list?: (snapshot: NotificationInbox) => Response | Promise<Response>
  patch?: (path: string) => Response | undefined
  employeeId?: () => string
  session?: () => number
  sessionDelay?: () => Promise<void> | undefined
  foreignItems?: Notification[]
} = {}) {
  const state = { items: [...(options.initial ?? [cancellation, confirmation])], bookings: [] as UpcomingBooking[], patches: [] as string[], reads: 0 }
  const employee = () => options.employeeId?.() ?? 'employee-one'
  globalThis.fetch = async (input, request) => {
    const url = new URL(String(input), 'http://localhost:5173')
    if (url.pathname === '/api/health') return Response.json({ status: 'ok' })
    if (url.pathname === '/api/auth/me') {
      const employeeId = employee()
      const status = options.session?.() ?? 200
      await options.sessionDelay?.()
      return status === 200 ? Response.json({ employeeId, displayName: 'Employee', roles: ['employee'], permissions: [] }) : new Response(null, { status })
    }
    if (url.pathname === '/api/notifications') {
      state.reads++
      const items = employee() === 'employee-one' ? state.items : options.foreignItems ?? [foreign]
      const snapshot = { items, unreadCount: items.filter(item => item.readAt === null).length }
      return options.list?.(snapshot) ?? Response.json(snapshot)
    }
    if (url.pathname === '/api/notifications/preferences' && options.preferences) return options.preferences(request)
    if (url.pathname.startsWith('/api/notifications/')) {
      assert.equal(request?.method, 'PATCH')
      assert.equal(request.body, undefined)
      state.patches.push(url.pathname)
      const response = options.patch?.(url.pathname)
      if (response) return response
      state.items = state.items.map(item => (url.pathname.endsWith('read-all') || url.pathname.includes(item.id))
        ? { ...item, readAt: item.readAt ?? '2026-12-20T20:06:00.000Z' } : item)
      return new Response(null, { status: 204 })
    }
    if (url.pathname === '/api/bookings' && request?.method === 'POST') {
      state.bookings = [booking]
      state.items = [confirmation, ...state.items]
      return Response.json(booking, { status: 201 })
    }
    if (url.pathname === '/api/bookings') return Response.json(state.bookings)
    if (url.pathname === '/api/bookings/' + booking.id) {
      assert.equal(request?.method, 'DELETE')
      state.bookings = []
      state.items = [cancellation, ...state.items]
      return new Response(null, { status: 204 })
    }
    if (url.pathname === '/api/rooms') return Response.json([room])
    const date = url.searchParams.get('date')
    return Response.json({
      roomId: booking.roomId, date, timeZone: 'America/La_Paz', openingHours: { startTime: '08:00', endTime: '18:00' },
      slots: Array.from({ length: 20 }, (_, index) => {
        const startTime = timeAfter('08:00', index * 30)
        return { startTime, endTime: timeAfter(startTime, 30), status: state.bookings.some(item => item.startTime === startTime && date === item.date) ? 'occupied' : 'available' }
      }),
    })
  }
  return state
}

function show(path = '/notifications') {
  return render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>)
}

function bell(count: number) {
  return screen.findByRole('link', { name: `Open notifications, ${count} unread` })
}

test('the bell opens a newest-first inbox; single and all read actions update the authoritative count', async () => {
  const state = mockApi()
  const app = show('/dashboard')
  fireEvent.click(await bell(2))
  await screen.findByRole('heading', { name: 'Your notifications' })
  const rows = within(await screen.findByRole('list')).getAllByRole('listitem')
  assert.match(rows[0].textContent!, /Booking canceled.*Andes.*Unread/)
  assert.match(rows[1].textContent!, /Booking confirmed.*Andes.*Unread/)
  const first = within(rows[0]).getByRole('button', { name: /Mark as read/ })
  first.focus()
  assert.ok(document.activeElement === first)
  fireEvent.click(first)
  await bell(1)
  assert.ok(await screen.findByText('Notification marked as read.'))
  assert.equal(state.patches[0], '/api/notifications/' + cancellation.id + '/read')
  await waitFor(() => assert.equal(document.activeElement?.textContent, 'Activity'))
  assert.ok(within(rows[0]).getByText('Read'))
  fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }))
  await bell(0)
  await screen.findByText('You’re all caught up')
  assert.equal(state.patches[1], '/api/notifications/read-all')
  assert.equal((screen.getByRole('button', { name: 'Mark all as read' }) as HTMLButtonElement).disabled, true)
  assert.ok(screen.getAllByText('Read', { exact: true }).length === 2)
  app.unmount()
  show()
  await bell(0)
  assert.ok(await screen.findByText('You’re all caught up'))
})

test('loading, error, retry, and empty states never present an unknown unread count as zero', async () => {
  let release!: () => void
  const waiting = new Promise<void>(done => { release = done })
  let failed = true
  mockApi({ initial: [], list: async snapshot => {
    await waiting
    return failed ? new Response(null, { status: 503 }) : Response.json(snapshot)
  } })
  show()
  await screen.findByText('Loading notifications…')
  assert.ok(screen.getByRole('link', { name: 'Open notifications, unread count unavailable' }))
  release()
  await screen.findByText('Unable to load notifications.')
  assert.ok(!screen.queryByText('You’re all caught up'))
  failed = false
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await screen.findByRole('heading', { name: 'No notifications yet' })
  await bell(0)
})

test('read action failures show warning and error toasts, refresh the inbox and permit retry', async () => {
  let failure = 404
  const state = mockApi({ patch: () => failure ? new Response(null, { status: failure }) : undefined })
  show()
  await bell(2)
  const action = () => screen.getAllByRole('button', { name: /Mark as read/ })[0]
  fireEvent.click(action())
  await screen.findByText('This notification is no longer available. The inbox will refresh.')
  await waitFor(() => {
    assert.equal((action() as HTMLButtonElement).disabled, false)
    assert.equal(document.activeElement?.textContent, 'Activity')
  })
  failure = 503
  fireEvent.click(action())
  await screen.findByText('Unable to confirm read status. Refresh the inbox and try again.')
  await waitFor(() => assert.equal((action() as HTMLButtonElement).disabled, false))
  failure = 0
  fireEvent.click(action())
  await bell(1)
  assert.equal(state.patches.length, 3)
})

test('booking confirmation and cancellation refresh the shared unread bell without reloading the workspace', async () => {
  mockApi({ initial: [] })
  show(`/availability?room=${booking.roomId}&date=${booking.date}`)
  await bell(0)
  fireEvent.click(await screen.findByRole('button', { name: '10:00 Available' }))
  const form = await screen.findByRole('dialog', { name: 'Book Andes' })
  fireEvent.click(within(form).getByRole('button', { name: 'Confirm booking' }))
  await screen.findByRole('heading', { name: 'Booking confirmed' })
  await bell(1)
  fireEvent.click(screen.getByRole('link', { name: 'My bookings' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Details for Planning meeting' }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Booking details' })).getByRole('button', { name: 'Cancel booking' }))
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Cancel this reservation?' })).getByRole('button', { name: 'Cancel reservation' }))
  await screen.findByRole('heading', { name: 'Booking canceled' })
  fireEvent.click(await bell(2))
  await screen.findByRole('heading', { name: 'Your notifications' })
  await screen.findByRole('heading', { name: 'Booking canceled' })
  assert.ok(screen.getByRole('heading', { name: 'Booking confirmed' }))
})

test('returning to a verified tab refreshes the inbox; account changes clear all old private activity', async () => {
  let employeeId = 'employee-one'
  let sessionDelay: Promise<void> | undefined
  const state = mockApi({ employeeId: () => employeeId, sessionDelay: () => sessionDelay })
  show()
  await bell(2)
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  try {
    state.items = [confirmation]
    fireEvent(document, new dom.window.Event('visibilitychange'))
    await bell(1)
    await waitFor(() => assert.ok(!screen.queryByRole('heading', { name: 'Booking canceled' })))
    let releasePrevious!: () => void
    sessionDelay = new Promise<void>(done => { releasePrevious = done })
    fireEvent(window, new dom.window.Event('focus'))
    await screen.findByText('Checking your session…')
    assert.ok(!screen.queryByRole('heading', { name: 'Your notifications' }))
    employeeId = 'employee-two'
    let release!: () => void
    sessionDelay = new Promise<void>(done => { release = done })
    fireEvent(window, new dom.window.Event('focus'))
    release()
    await screen.findByText(/Sajama ·/)
    releasePrevious()
    await waitFor(() => assert.ok(!screen.queryByText(/Andes ·/)))
    assert.ok(!screen.queryByText(/Andes ·/))
    await bell(1)
  } finally {
    Reflect.deleteProperty(document, 'visibilityState')
  }
})

test('notification deep links return after sign-in and an unauthorized inbox hides the workspace', async () => {
  let session = 401
  let listFailure = false
  const state = mockApi({ session: () => session, list: snapshot => listFailure ? new Response(null, { status: 401 }) : Response.json(snapshot) })
  window.history.replaceState(null, '', '/notifications')
  const app = render(<BrowserRouter><App /></BrowserRouter>)
  const login = await screen.findByRole('button', { name: 'Continue with Keycloak' })
  fireEvent.submit(login.closest('form')!)
  assert.equal(readReturnPath(), '/notifications')
  assert.equal(state.reads, 0)
  app.unmount()
  session = 200
  listFailure = true
  window.history.replaceState(null, '', '/')
  render(<BrowserRouter><App /></BrowserRouter>)
  await screen.findByText('Your session has expired. Please sign in again.')
  assert.ok(!screen.queryByRole('heading', { name: 'Your notifications' }))
})

test('reschedule notifications show both captured intervals', async () => {
  mockApi({ initial: [{ ...confirmation, type: 'BOOKING_RESCHEDULED', previous: {
    roomName: 'Original room', date: booking.date, startTime: '09:00', endTime: '09:30',
  } }] })
  show()
  await screen.findByText('Booking rescheduled')
  assert.ok(screen.getByText(/Previous · Original room/))
  assert.ok(screen.getByText(/New · Andes/))
})

const settings = {
  version: 1, confirmation: true, cancellation: true, reschedule: true, reminder: false, reminderMinutes: 30,
}

async function openPreferences() {
  const open = await screen.findByRole('button', { name: 'Email preferences' })
  open.focus()
  fireEvent.click(open)
  const dialog = await screen.findByRole('dialog', { name: 'Email preferences' })
  return { open, dialog, panel: within(dialog) }
}

test('email preferences load privately, preserve the inbox and recover a lost save response', async () => {
  let current = { ...settings }
  let writes = 0
  const state = mockApi({ preferences: request => {
    if (request?.method === 'PUT') {
      writes++
      const body = JSON.parse(String(request.body))
      assert.deepEqual(body, { ...settings, confirmation: false, reminder: true, reminderMinutes: 15 })
      current = { ...body, version: 2 }
      throw new Error('Response lost')
    }
    return Response.json(current)
  } })
  show()
  await bell(2)
  const { open, panel } = await openPreferences()
  const lead = await panel.findByRole('combobox', { name: 'Send before start' }) as HTMLSelectElement
  assert.equal(lead.disabled, true)
  fireEvent.click(panel.getByRole('switch', { name: 'Booking confirmations' }))
  fireEvent.click(panel.getByRole('switch', { name: 'Upcoming bookings' }))
  assert.equal(lead.disabled, false)
  fireEvent.change(lead, { target: { value: '15' } })
  fireEvent.click(panel.getByRole('button', { name: 'Save preferences' }))
  await screen.findByText('Email preferences saved.')
  assert.equal(writes, 1)
  assert.equal(document.activeElement, open)
  assert.deepEqual(state.patches, [])
  await bell(2)
  const reopened = await openPreferences()
  assert.equal((await reopened.panel.findByRole('combobox') as HTMLSelectElement).value, '15')
  fireEvent.click(reopened.panel.getByRole('button', { name: 'Cancel' }))
  assert.equal(document.activeElement, open)
})

test('a stale save requires explicit review and retains edits until the employee chooses', async () => {
  let current = { ...settings }
  let writes = 0
  mockApi({ preferences: request => {
    if (request?.method === 'PUT') {
      writes++
      if (writes === 1) {
        current = { ...settings, version: 2, cancellation: false }
        return new Response(null, { status: 409 })
      }
      const body = JSON.parse(String(request.body))
      assert.deepEqual(body, { ...settings, version: 2, reschedule: false })
      return Response.json({ ...body, version: 3 })
    }
    return Response.json(current)
  } })
  show()
  const { panel } = await openPreferences()
  const change = await panel.findByRole('switch', { name: 'Booking changes' }) as HTMLInputElement
  fireEvent.click(change)
  const save = panel.getByRole('button', { name: 'Save preferences' }) as HTMLButtonElement
  fireEvent.click(save)
  await panel.findByText('Review the current settings before saving again.')
  assert.equal(save.disabled, true)
  assert.equal(change.checked, false)
  assert.equal(writes, 1)
  fireEvent.click(panel.getByRole('button', { name: 'Keep my edits' }))
  assert.equal(save.disabled, false)
  fireEvent.click(save)
  await screen.findByText('Email preferences saved.')
  assert.equal(writes, 2)
})

test('preference errors allow recovery and session expiration discards the draft', async () => {
  let status = 503
  mockApi({ preferences: () => status === 200 ? Response.json(settings) : new Response(null, { status }) })
  show()
  const { panel } = await openPreferences()
  await panel.findByText('Unable to load preferences.')
  status = 200
  fireEvent.click(panel.getByRole('button', { name: 'Retry' }))
  fireEvent.click(await panel.findByRole('switch', { name: 'Upcoming bookings' }))
  status = 503
  fireEvent.click(panel.getByRole('button', { name: 'Save preferences' }))
  await panel.findByText('Unable to verify your changes.')
  assert.equal((panel.getByRole('switch', { name: 'Upcoming bookings' }) as HTMLInputElement).checked, true)
  status = 401
  fireEvent.click(panel.getByRole('button', { name: 'Retry' }))
  await screen.findByText('Your session has expired. Please sign in again.')
  assert.equal(screen.queryByRole('dialog'), null)
})

test('timed-out writes and recovery reads keep the draft and allow retry or closing', async t => {
  const timeout = AbortSignal.timeout
  t.mock.method(AbortSignal, 'timeout', () => timeout(30))
  let reads = 0
  let writes = 0
  mockApi({ preferences: request => {
    if (request?.method === 'PUT') writes++
    else if (++reads === 1) return Response.json(settings)
    return new Promise<Response>((resolve, reject) => {
      const signal = request!.signal!
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  } })
  show()
  const { panel, open } = await openPreferences()
  const reminder = await panel.findByRole('switch', { name: 'Upcoming bookings' }) as HTMLInputElement
  fireEvent.click(reminder)
  fireEvent.click(panel.getByRole('button', { name: 'Save preferences' }))
  await panel.findByText('Unable to verify your changes.')
  assert.equal(reminder.checked, true)
  assert.equal(writes, 1)
  assert.equal(reads, 2)
  fireEvent.click(panel.getByRole('button', { name: 'Retry' }))
  await panel.findByText('Unable to verify your changes.')
  assert.equal(reads, 3)
  assert.equal(writes, 1)
  fireEvent.click(panel.getByRole('button', { name: 'Cancel' }))
  assert.equal(document.activeElement, open)
})

test('one series summary presents selected dates and marks the group read', async () => {
  const id = '7f67f1fc-77ea-414f-abad-31c0820cfddb'
  const state = mockApi({ initial: [{
    id, seriesId: id, type: 'SERIES_CONFIRMED', count: 2, dates: ['2030-01-07', '2030-01-21'],
    roomName: 'Andes', startTime: '10:00', endTime: '11:00', createdAt: confirmation.createdAt, readAt: null,
  }] })
  show()
  await screen.findByRole('heading', { name: 'Booking series confirmed' })
  const row = within(await screen.findByRole('list')).getByRole('listitem')
  assert.match(row.textContent!, /Andes.*2 bookings.*January 7, 2030.*January 21, 2030.*10:00–11:00/)
  fireEvent.click(within(row).getByRole('button', { name: /Mark as read/ }))
  await within(row).findByText('Read')
  assert.deepEqual(state.patches, ['/api/notifications/' + id + '/read'])
})

test('a cancellation summary shows each final room and date in a single inbox entry', async () => {
  mockApi({ initial: [{
    id: '8f67f1fc-77ea-414f-abad-31c0820cfddb', seriesId: '7f67f1fc-77ea-414f-abad-31c0820cfddb',
    type: 'SERIES_CANCELED', count: 2, createdAt: confirmation.createdAt, readAt: null,
    occurrences: [
      { roomName: 'Andes', date: '2030-01-07', startTime: '10:00', endTime: '11:00' },
      { roomName: 'Sajama', date: '2030-01-22', startTime: '11:00', endTime: '11:30' },
    ],
  }] })
  show()
  await screen.findByRole('heading', { name: 'Booking series canceled' })
  const row = within(await screen.findByRole('list')).getByRole('listitem')
  assert.match(row.textContent!, /2 bookings.*Andes.*January 7, 2030.*Sajama.*January 22, 2030.*11:00–11:30/)
})
