import React from 'react'
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { MemoryRouter } from 'react-router-dom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:5173' })
Object.assign(globalThis, { window: dom.window, FormData: dom.window.FormData, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false }
const { render, screen, fireEvent, within, waitFor, cleanup } = await import('@testing-library/react')
const { AdminOperations } = await import('../src/features/admin/AdminOperations')
const { ToastProvider } = await import('../src/shared/ui/Toast')
const originalFetch = globalThis.fetch
afterEach(() => { cleanup(); globalThis.fetch = originalFetch })
after(() => dom.window.close())

const booking = {
  id: 'booking-1', employeeId: 'employee-1', roomName: 'Andes', roomId: 'room-andes', roomLocation: null,
  date: '2030-01-07', startTime: '10:00', endTime: '11:00', durationMinutes: 60, status: 'upcoming',
  version: 1, canceledAt: null, allowedActions: ['cancel'],
}
const page = (items: unknown[]) => Response.json({ items, page: 1, pageSize: 20, total: items.length })
const noop = () => {}
function view(path: string, allowed = true, active = true) {
  return <MemoryRouter initialEntries={[path]}><ToastProvider>
    <AdminOperations allowed={allowed} active={active} onChanged={noop} onSessionExpired={noop} onPermissionDenied={noop} />
  </ToastProvider></MemoryRouter>
}

test('employees cannot read operations on either administration route', () => {
  globalThis.fetch = async () => assert.fail('Unexpected access')
  for (const route of ['/admin/bookings', '/admin/audit']) {
    render(view(route, false))
    assert.ok(screen.getByText('Access denied'))
    cleanup()
  }
})

test('cancellation retains the original reference across session checks and retries', async () => {
  const writes: RequestInit[] = []
  let canceled = false
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url.includes('/rooms?')) return page([])
    if (url.endsWith('/cancel')) {
      writes.push(init!)
      if (writes.length === 1) throw new Error('Lost response')
      canceled = true
      return Response.json({ ...booking, version: 2, status: 'canceled', allowedActions: [] })
    }
    if (url.includes('/bookings?')) return page(canceled ? [] : [booking])
    return Response.json(booking)
  }
  const app = render(view('/admin/bookings'))
  fireEvent.click(await screen.findByRole('button', { name: 'Details for booking-1' }))
  const cancel = await screen.findByRole('button', { name: 'Cancel booking' })
  await waitFor(() => assert.ok(!(cancel as HTMLButtonElement).disabled))
  fireEvent.click(cancel)
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Room repairs' } })
  fireEvent.click(screen.getByText('Confirm cancellation'))
  await screen.findByText('Retry same request')
  app.rerender(view('/admin/bookings', true, false))
  assert.ok(!screen.queryByRole('dialog'))
  app.rerender(view('/admin/bookings'))
  fireEvent.click(await screen.findByText('Retry same request'))
  await screen.findByText('No matching bookings.')
  assert.equal(writes.length, 2)
  assert.equal(writes[0].body, writes[1].body)
  assert.deepEqual(writes[0].headers, writes[1].headers)
  assert.deepEqual(JSON.parse(String(writes[0].body)), { version: 1, reason: 'Room repairs' })
})

test('audit filters and details use only the approved event projection', async () => {
  const paths: string[] = []
  globalThis.fetch = async input => {
    paths.push(String(input))
    return page([{ id: 'event-1', area: 'booking', action: 'cancel', targetKind: 'booking', targetId: booking.id,
      outcome: 'completed', actorId: null, createdAt: '2030-01-07T14:00:00Z', reason: null,
      summary: { roomName: 'Andes' }, details: { title: 'Private title' } }])
  }
  render(view('/admin/audit'))
  await screen.findByText('booking · cancel')
  fireEvent.change(screen.getByLabelText('Area'), { target: { value: 'booking' } })
  fireEvent.click(screen.getByText('Apply filters'))
  await waitFor(() => assert.ok(paths.at(-1)?.includes('area=booking')))
  fireEvent.click(await screen.findByRole('button', { name: 'Details for event-1' }))
  const dialog = within(screen.getByRole('dialog'))
  assert.ok(dialog.getByText('System'))
  assert.ok(dialog.getByText('Andes'))
  assert.ok(!dialog.queryByText(/Private title/))
})

test('weekly audit entries display split windows, closed days and missing targets', async () => {
  globalThis.fetch = async () => page([{ id: 'event-2', area: 'schedule', action: 'weekly', targetKind: 'room',
    targetId: null, outcome: 'completed', actorId: null, createdAt: '2030-01-07T14:00:00Z', reason: null,
    summary: { afterWeekly: [{ weekday: 1, windows: [{ startTime: '08:00', endTime: '12:00' },
      { startTime: '13:00', endTime: '18:00' }] }, { weekday: 2, windows: [] }] } }])
  render(view('/admin/audit'))
  fireEvent.click(await screen.findByRole('button', { name: 'Details for event-2' }))
  const dialog = within(screen.getByRole('dialog'))
  assert.ok(dialog.getByText('Monday · 08:00–12:00 · 13:00–18:00'))
  assert.ok(dialog.getByText('Tuesday · Closed'))
  assert.ok(dialog.getByText('room · Not assigned'))
})

test('audit filters include redacted outcomes and room changes use readable labels', async () => {
  let path = ''
  globalThis.fetch = async input => {
    path = String(input)
    return page([{ id: 'event-3', area: 'room', action: 'edit', targetKind: 'room', targetId: 'room-andes',
      outcome: 'completed', actorId: null, createdAt: '2030-01-07T14:00:00Z', reason: null,
      summary: { nameChanged: true, locationChanged: false, amenitiesChanged: true } }])
  }
  render(view('/admin/audit'))
  fireEvent.click(await screen.findByRole('button', { name: 'Details for event-3' }))
  const dialog = within(screen.getByRole('dialog'))
  assert.ok(dialog.getByText('Room name changed'))
  assert.ok(dialog.getByText('Location changed'))
  assert.ok(dialog.getByText('Amenities changed'))
  assert.equal(dialog.getAllByText('Yes').length, 2)
  assert.ok(dialog.getByText('No'))
  fireEvent.click(dialog.getByRole('button', { name: 'Close dialog' }))
  fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'redacted' } })
  fireEvent.click(screen.getByText('Apply filters'))
  await waitFor(() => assert.ok(path.includes('outcome=redacted')))
})

test('Enter searches employees and editing clears selection and ignores stale matches', async () => {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  let requests = 0
  const id = 'a1b2c3d4-9876-4321-8765-123456789abc'
  globalThis.fetch = async input => {
    const url = String(input)
    if (url.includes('/users?')) {
      if (url.includes('Second')) await pending
      return page([{ userId: id, username: 'first', firstName: 'First', lastName: 'Employee', email: null,
        emailVerified: false, role: 'employee', enabled: true, setupPending: false }])
    }
    if (url.includes('/bookings?')) requests++
    return page([])
  }
  render(view('/admin/bookings'))
  const search = await screen.findByLabelText('Find employee')
  const employee = screen.getByLabelText('Employee ID') as HTMLInputElement
  fireEvent.change(search, { target: { value: 'First' } })
  assert.equal(fireEvent.keyDown(search, { key: 'Enter' }), false)
  const matches = await screen.findByLabelText('Matching employees')
  fireEvent.change(matches, { target: { value: id } })
  assert.equal(employee.value, id)
  fireEvent.change(search, { target: { value: 'Second' } })
  assert.equal(employee.value, '')
  assert.equal(screen.queryByLabelText('Matching employees'), null)
  fireEvent.keyDown(search, { key: 'Enter' })
  fireEvent.change(search, { target: { value: 'Third' } })
  release()
  await pending
  assert.equal(screen.queryByLabelText('Matching employees'), null)
  assert.equal(requests, 1)
})
