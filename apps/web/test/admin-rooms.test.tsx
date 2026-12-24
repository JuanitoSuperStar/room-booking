import React from 'react'
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { MemoryRouter } from 'react-router-dom'
import type { Room, RoomDetail } from '../src/features/rooms-admin/roomAdminApi'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:5173' })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false }
const { render, screen, fireEvent, within, waitFor, cleanup } = await import('@testing-library/react')
const { AdminRooms } = await import('../src/features/rooms-admin/AdminRooms')
const { ToastProvider } = await import('../src/shared/ui/Toast')
const originalFetch = globalThis.fetch
afterEach(() => { cleanup(); globalThis.fetch = originalFetch })
after(() => dom.window.close())

const fixtures: RoomDetail[] = [
  { id: 'room-andes', name: 'Andes', location: 'North wing', capacity: 8, amenities: ['display', 'wifi'], active: true, version: 1, futureBookingCount: 2 },
  { id: 'room-tunari', name: 'Tunari', location: null, capacity: null, amenities: [], active: false, version: 1, futureBookingCount: 0 },
]
const root = '/api/admin/rooms'
type Call = { path: string; method: string; body: Record<string, unknown> | null; key: string | null; params: URLSearchParams; signal?: AbortSignal | null }
function rejected(status: number, code: string) { return Response.json({ code, message: 'Private server error' }, { status }) }
function dto({ futureBookingCount: _count, ...room }: RoomDetail): Room { return room }
function mockRooms(extra: RoomDetail[] = []) {
  const rooms = new Map([...fixtures, ...extra].map(room => [room.id, { ...room, amenities: [...room.amenities] }]))
  const calls: Call[] = []
  const results = new Map<string, Room>()
  let interceptor: ((call: Call, apply: () => Response) => Response | Promise<Response>) | null = null
  let readError: Response | null = null
  let previewCount = 2
  let token = 0
  function mutate(call: Call) {
    assert.ok(call.key && /^[\da-f-]{36}$/i.test(call.key))
    const old = results.get(call.key)
    if (old) return Response.json(old, { status: call.method === 'POST' ? 201 : 200 })
    const body = call.body!
    let room: RoomDetail
    if (call.path === root) {
      assert.deepEqual(Object.keys(body).sort(), ['amenities', 'capacity', 'location', 'name'])
      room = { id: 'room-new', ...body as Pick<Room, 'name' | 'capacity' | 'location' | 'amenities'>, active: true, version: 1, futureBookingCount: 0 }
      rooms.set(room.id, room)
    } else {
      const id = call.path.slice(root.length + 1).split('/')[0]
      room = rooms.get(id)!
      if (body.version !== room.version) return rejected(409, 'STALE_ROOM')
      if (call.path.endsWith('/status')) {
        if (body.active === false && body.impactToken !== `impact-${token}`) return rejected(409, 'IMPACT_CHANGED')
        room.active = Boolean(body.active)
      } else {
        if (body.name !== undefined) room.name = String(body.name)
        if (body.location !== undefined) room.location = String(body.location)
        if (body.capacity !== undefined) room.capacity = Number(body.capacity)
        if (body.amenities !== undefined) room.amenities = body.amenities as Room['amenities']
      }
      room.version++
    }
    const result = dto(room)
    results.set(call.key, result)
    return Response.json(result, { status: call.method === 'POST' ? 201 : 200 })
  }
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost:5173')
    const call: Call = { path: url.pathname, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null,
      key: new Headers(init?.headers).get('Idempotency-Key'), params: url.searchParams, signal: init?.signal }
    calls.push(call)
    if (call.method === 'GET' && readError) return readError.clone()
    if (call.method === 'GET' && call.path === root) {
      const q = url.searchParams.get('q')?.toLowerCase(), location = url.searchParams.get('location')?.toLowerCase(), status = url.searchParams.get('status')
      const capacity = Number(url.searchParams.get('minCapacity')), features = url.searchParams.getAll('amenity')
      const page = Number(url.searchParams.get('page')), pageSize = Number(url.searchParams.get('pageSize'))
      const matches = [...rooms.values()].filter(room => (!q || [room.name, room.location].some(value => value?.toLowerCase().includes(q))) &&
        (!location || room.location?.toLowerCase().includes(location)) && (!capacity || room.capacity !== null && room.capacity >= capacity) &&
        (!status || room.active === (status === 'active')) && features.every(feature => room.amenities.includes(feature as Room['amenities'][number])))
      return Response.json({ items: matches.slice((page - 1) * pageSize, page * pageSize).map(dto), page, pageSize, total: matches.length })
    }
    if (call.method === 'GET') {
      const room = rooms.get(call.path.slice(root.length + 1))
      return room ? Response.json(room) : rejected(404, 'ROOM_NOT_FOUND')
    }
    if (call.path.endsWith('/impact')) {
      assert.equal(call.key, null)
      const roomId = call.path.slice(root.length + 1).split('/')[0]
      const room = rooms.get(roomId)!
      if (call.body?.version !== room.version) return rejected(409, 'STALE_ROOM')
      token++
      return Response.json({ roomId, version: room.version, affectedCount: previewCount, affectedRanges: Array.from({ length: previewCount }, (_, i) => ({ date: `2030-01-0${i + 1}`, startTime: '09:00', endTime: '10:00' })), impactToken: `impact-${token}`, expiresAt: new Date(Date.now() + 300_000).toISOString() })
    }
    return interceptor ? interceptor(call, () => mutate(call)) : mutate(call)
  }
  return { calls, rooms, results, intercept: (value: typeof interceptor) => { interceptor = value }, readError: (value: Response | null) => { readError = value }, impactCount: (value: number) => { previewCount = value } }
}
const noop = () => {}
function viewRooms(props: Partial<React.ComponentProps<typeof AdminRooms>> = {}) {
  return <MemoryRouter><ToastProvider><AdminRooms allowed visible active onSessionExpired={noop} onPermissionDenied={noop} {...props} /></ToastProvider></MemoryRouter>
}
async function openDirectory() { const result = render(viewRooms()); await screen.findByRole('table', { name: 'Room directory' }); return result }
async function details(name: string) { fireEvent.click(screen.getByRole('button', { name: `View ${name}` })); await screen.findByRole('heading', { name: 'Room profile' }) }
async function modal(action: string) { fireEvent.click(screen.getByRole('button', { name: action })); return screen.findByRole('dialog') }
function fill(dialog: HTMLElement, name: string, value: string) { fireEvent.change(within(dialog).getByLabelText(name), { target: { value } }) }
function click(dialog: HTMLElement, name: string) { fireEvent.click(within(dialog).getByRole('button', { name })) }

test('room directory filters and pages, with explicit unknown legacy metadata', async () => {
  const api = mockRooms(Array.from({ length: 21 }, (_, i) => ({ ...fixtures[0], id: `room-extra${i}`, name: `Extra ${i}` })))
  await openDirectory()
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
  await screen.findByText('21–23 of 23')
  fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'inactive' } })
  await screen.findByRole('button', { name: 'View Tunari' })
  assert.ok(screen.getByText('Not set'))
  assert.equal(api.calls.at(-1)?.params.get('page'), '1')
  fireEvent.change(screen.getByLabelText('Search rooms'), { target: { value: 'Andes' } })
  await screen.findByText('No matching rooms')
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  await screen.findByRole('button', { name: 'View Andes' })
  fireEvent.click(screen.getByLabelText('Display'))
  await waitFor(() => assert.deepEqual(api.calls.at(-1)?.params.getAll('amenity'), ['display']))
  await details('Andes')
  assert.ok(screen.getByText('8 people'))
  assert.ok(screen.getByText('2'))
})

test('room create validation and stale metadata edit requires reload and keeps only intended fields', async () => {
  const api = mockRooms()
  await openDirectory()
  let form = await modal('Add room')
  click(form, 'Create room')
  assert.ok(within(form).getByRole('alert'))
  fill(form, 'Room name', 'Illimani'); fill(form, 'Location', 'Floor 3'); fill(form, 'Capacity', '12')
  fireEvent.click(within(form).getByLabelText('Display')); click(form, 'Create room')
  await screen.findByText('Room created.')
  await screen.findByRole('heading', { name: 'Room profile' })
  assert.equal(api.rooms.get('room-new')?.name, 'Illimani')
  form = await modal('Edit room')
  fill(form, 'Room name', 'Illimani North')
  const room = api.rooms.get('room-new')!
  room.version++; room.location = 'Floor 4'
  click(form, 'Save changes')
  await within(form).findByText('The room has changed. Reload the details and confirm again.')
  assert.equal((within(form).getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled, true)
  click(form, 'Reload details')
  await waitFor(() => assert.equal((within(form).getByLabelText('Location') as HTMLInputElement).value, 'Floor 4'))
  assert.equal((within(form).getByLabelText('Room name') as HTMLInputElement).value, 'Illimani North')
  click(form, 'Save changes')
  await screen.findByText('Room updated.')
  const patches = api.calls.filter(call => call.method === 'PATCH')
  assert.deepEqual(patches.at(-1)?.body, { version: 2, name: 'Illimani North' })
  assert.notEqual(patches[0].key, patches[1].key)
})

test('deactivation requires authoritative impact and fresh confirmation after conflict', async () => {
  const api = mockRooms()
  await openDirectory(); await details('Andes')
  const form = await modal('Deactivate room')
  assert.ok(within(form).getByText('room-andes'))
  fill(form, 'Reason', 'Room renovation')
  assert.equal((within(form).getByRole('button', { name: 'Deactivate room' }) as HTMLButtonElement).disabled, true)
  click(form, 'Preview impact')
  await within(form).findByText('2 affected reservations.')
  assert.equal(within(form).getAllByText('09:00–10:00', { selector: 'li span' }).length, 2)
  fireEvent.click(within(form).getByLabelText('I confirm this impact and want to deactivate the room.'))
  api.intercept(() => rejected(409, 'IMPACT_CHANGED'))
  click(form, 'Deactivate room')
  await within(form).findByText('The affected reservations have changed. Preview the impact again.')
  assert.equal((within(form).getByRole('button', { name: 'Deactivate room' }) as HTMLButtonElement).disabled, true)
  api.intercept(null); api.impactCount(3)
  click(form, 'Preview impact'); await within(form).findByText('3 affected reservations.')
  fireEvent.click(within(form).getByLabelText('I confirm this impact and want to deactivate the room.'))
  click(form, 'Deactivate room')
  await screen.findByText('Room deactivated. Existing reservations are retained.')
  const commands = api.calls.filter(call => call.method === 'PUT')
  assert.deepEqual(commands.at(-1)?.body, { version: 1, active: false, reason: 'Room renovation', impactToken: 'impact-2' })
  assert.notEqual(commands[0].key, commands[1].key)
  assert.equal(api.rooms.get('room-andes')?.active, false)
})

test('uncertain write replay retains its original key and request across hidden workspace', async () => {
  const api = mockRooms()
  const app = await openDirectory()
  const form = await modal('Add room'); fill(form, 'Room name', 'Illimani'); fill(form, 'Location', 'Floor 3'); fill(form, 'Capacity', '12')
  api.intercept((_call, apply) => { apply(); throw new Error('Lost response') })
  click(form, 'Create room')
  await screen.findByText('Change outcome unconfirmed')
  app.rerender(viewRooms({ active: false, visible: false }))
  assert.equal(screen.queryByText('Change outcome unconfirmed'), null)
  api.intercept(null)
  app.rerender(viewRooms())
  fireEvent.click(await screen.findByRole('button', { name: 'Retry same request' }))
  await screen.findByText('Room created.')
  const creates = api.calls.filter(call => call.method === 'POST')
  assert.equal(creates.length, 2); assert.equal(creates[0].key, creates[1].key); assert.deepEqual(creates[0].body, creates[1].body)
  assert.equal(api.results.size, 1)
})

test('forbidden access and session expiry purge the directory', async () => {
  const api = mockRooms(); let expired = 0; let denied = 0
  const app = render(viewRooms({ allowed: false }))
  assert.ok(screen.getByRole('heading', { name: 'Access denied' })); assert.equal(api.calls.length, 0)
  app.rerender(viewRooms({ onPermissionDenied: () => denied++ }))
  await screen.findByRole('button', { name: 'View Andes' })
  api.readError(rejected(403, 'ADMIN_REQUIRED'))
  fireEvent.click(screen.getByRole('button', { name: 'Refresh room directory' }))
  await screen.findByRole('heading', { name: 'Access denied' }); assert.equal(denied, 1); assert.equal(screen.queryByText('Andes'), null)
  app.rerender(viewRooms({ allowed: false }))
  api.readError(rejected(401, 'AUTHENTICATION_REQUIRED'))
  app.rerender(viewRooms({ onSessionExpired: () => expired++ }))
  await waitFor(() => assert.equal(expired, 1))
  assert.equal(screen.queryByText('Andes'), null)
})

test('room modal returns keyboard focus and activation requires a reason without impact preview', async () => {
  const api = mockRooms()
  await openDirectory(); await details('Tunari')
  const opener = screen.getByRole('button', { name: 'Activate room' })
  opener.focus(); fireEvent.click(opener)
  let form = await screen.findByRole('dialog')
  assert.equal(document.activeElement, within(form).getByRole('button', { name: 'Close dialog' }))
  fireEvent(form, new dom.window.Event('cancel', { cancelable: true }))
  await waitFor(() => assert.equal(screen.queryByRole('dialog'), null))
  assert.equal(document.activeElement, opener)
  form = await modal('Activate room')
  click(form, 'Activate room')
  assert.ok(within(form).getByText('Enter a reason between 5 and 200 characters.'))
  fill(form, 'Reason', 'Room renovation complete'); click(form, 'Activate room')
  await screen.findByText('Room activated.')
  assert.equal(api.calls.some(call => call.path.endsWith('/impact')), false)
  assert.deepEqual(api.calls.find(call => call.method === 'PUT')?.body, { version: 1, active: true, reason: 'Room renovation complete' })
})
