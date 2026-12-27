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
  // A click can arrive as soon as the preview is interactive, before passive effects run.
  const observer = new dom.window.MutationObserver(() => {
    const input = form.querySelector<HTMLInputElement>('.admin-impact input')
    if (!input || input.disabled) return
    observer.disconnect()
    fireEvent.click(input)
  })
  observer.observe(form, { subtree: true, childList: true, attributes: true })
  click(form, 'Preview impact')
  await within(form).findByText('2 affected reservations.')
  observer.disconnect()
  assert.equal(within(form).getAllByText('09:00–10:00', { selector: 'li span' }).length, 2)
  const consent = () => within(form).getByLabelText('I confirm this impact and want to deactivate the room.') as HTMLInputElement
  assert.equal(consent().checked, true)
  api.intercept(() => rejected(409, 'IMPACT_CHANGED'))
  click(form, 'Deactivate room')
  await within(form).findByText('The affected reservations have changed. Preview the impact again.')
  assert.equal((within(form).getByRole('button', { name: 'Deactivate room' }) as HTMLButtonElement).disabled, true)
  api.intercept(null); api.impactCount(3)
  click(form, 'Preview impact'); await within(form).findByText('3 affected reservations.')
  assert.equal(consent().checked, false)
  fireEvent.click(consent())
  fill(form, 'Reason', 'Room repairs')
  fill(form, 'Reason', 'Room renovation')
  assert.equal(consent().checked, false)
  fireEvent.click(consent())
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
  await waitFor(() => assert.ok(!screen.queryByRole('dialog')))
  assert.equal(document.activeElement, opener)
  form = await modal('Activate room')
  click(form, 'Activate room')
  assert.ok(within(form).getByText('Enter a reason between 5 and 200 characters.'))
  fill(form, 'Reason', 'Room renovation complete'); click(form, 'Activate room')
  await screen.findByText('Room activated.')
  assert.equal(api.calls.some(call => call.path.endsWith('/impact')), false)
  assert.deepEqual(api.calls.find(call => call.method === 'PUT')?.body, { version: 1, active: true, reason: 'Room renovation complete' })
})

test('schedule deep links enforce administrator access and confirm a weekend opening with a single operation key', async () => {
  const path = '/admin/rooms/room-andes/schedule'
  const view = (allowed: boolean, active = true) => <MemoryRouter initialEntries={[path]}><ToastProvider>
    <AdminRooms allowed={allowed} visible active={active} onSessionExpired={noop} onPermissionDenied={noop} />
  </ToastProvider></MemoryRouter>
  const calls: Call[] = []
  let version = 1
  let weekly = Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, windows: i < 5 ? [{ startTime: '08:00', endTime: '18:00' }] : [] }))
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost:5173')
    const body = init?.body ? JSON.parse(String(init.body)) : null
    const key = new Headers(init?.headers).get('Idempotency-Key')
    calls.push({ path: url.pathname, method: init?.method ?? 'GET', body, key, params: url.searchParams })
    const identity = { roomId: 'room-andes', version }
    if (url.pathname.endsWith('/schedule')) return Response.json({ ...identity, weekly, closures: [], timeZone: 'America/La_Paz' })
    if (url.pathname.endsWith('/impact')) return Response.json({ ...identity, affectedCount: 1, impactToken: 'test-token',
      expiresAt: new Date(Date.now() + 300000).toISOString(), affectedRanges: [{ date: '2030-01-07', startTime: '10:00', endTime: '11:00' }] })
    if (url.pathname.endsWith('/weekly')) {
      if (version === 1) { version++; weekly = body.weekly; throw new Error('Connection lost') }
      return Response.json({ roomId: identity.roomId, version, weekly })
    }
    return Response.json({ ...fixtures[0], version })
  }
  render(view(false))
  assert.ok(screen.getByText('Access denied'))
  assert.equal(calls.length, 0)
  cleanup()
  const app = render(view(true))
  await screen.findByText('Weekly hours')
  const dialog = await modal('Edit hours')
  click(dialog, 'Add Saturday window')
  fill(dialog, 'Reason', 'Weekend support')
  click(dialog, 'Preview impact')
  await within(dialog).findByText('1 affected reservations')
  assert.ok((within(dialog).getByRole('button', { name: 'Confirm change' }) as HTMLButtonElement).disabled)
  fireEvent.click(within(dialog).getByRole('checkbox'))
  click(dialog, 'Confirm change')
  app.rerender(view(true, false))
  assert.ok(!screen.queryByRole('dialog'))
  app.rerender(view(true))
  await within(dialog).findByText('Retry same request')
  app.rerender(view(true, false))
  app.rerender(view(true))
  assert.equal((within(dialog).getByLabelText('Reason') as HTMLTextAreaElement).value, 'Weekend support')
  click(dialog, 'Retry same request')
  await waitFor(() => assert.ok(!screen.queryByRole('dialog')))
  const writes = calls.filter(call => call.method === 'PUT')
  assert.equal(writes.length, 2)
  assert.ok(writes[0].key)
  assert.deepEqual(writes[0], writes[1])
  assert.equal(writes[0].body?.impactToken, 'test-token')
  assert.deepEqual(weekly[5].windows, [{ startTime: '08:00', endTime: '18:00' }])
})

test('closure forms retain maintenance input after overlap and require a fresh preview after edits', async () => {
  let version = 1
  const previews: { change: { kind: string; reason: string } }[] = []
  globalThis.fetch = async (input, init) => {
    const path = String(input)
    if (path.includes('/schedule?')) return Response.json({ roomId: 'room-andes', version, timeZone: 'America/La_Paz',
      weekly: Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, windows: [] })), closures: [] })
    if (path.endsWith('/impact')) {
      previews.push(JSON.parse(String(init?.body)))
      if (previews.length === 1) return rejected(409, 'CLOSURE_CONFLICT')
      if (previews.length === 2) { version++; return rejected(409, 'STALE_ROOM') }
      return Response.json({ roomId: 'room-andes', version, affectedCount: 0, affectedRanges: [],
        impactToken: 'token', expiresAt: new Date(Date.now() + 300000).toISOString() })
    }
    return Response.json({ ...fixtures[0], version })
  }
  render(<MemoryRouter initialEntries={['/admin/rooms/room-andes/schedule']}><ToastProvider>
    <AdminRooms allowed visible active onSessionExpired={noop} onPermissionDenied={noop} />
  </ToastProvider></MemoryRouter>)
  await screen.findByText('Closures')
  const dialog = await modal('Add closure')
  fill(dialog, 'Type', 'maintenance')
  fill(dialog, 'Reason', 'Repair display')
  click(dialog, 'Preview impact')
  await within(dialog).findByRole('alert')
  assert.equal((within(dialog).getByLabelText('Reason') as HTMLTextAreaElement).value, 'Repair display')
  fill(dialog, 'Start', '08:00')
  click(dialog, 'Preview impact')
  await within(dialog).findByText('Reload schedule')
  click(dialog, 'Reload schedule')
  await within(dialog).findByText('Version 2 · Bolivia time')
  assert.equal((within(dialog).getByLabelText('Start') as HTMLSelectElement).value, '08:00')
  assert.equal((within(dialog).getByLabelText('Reason') as HTMLTextAreaElement).value, 'Repair display')
  click(dialog, 'Preview impact')
  await within(dialog).findByText('0 affected reservations')
  assert.equal(previews[1].change.kind, 'maintenance')
  fireEvent.click(within(dialog).getByRole('checkbox'))
  fill(dialog, 'Reason', 'Change of plan')
  assert.equal(within(dialog).queryByRole('checkbox'), null)
  assert.ok(within(dialog).getByText('Preview impact'))
})

test('schedule permission denial pauses reads until a manual retry', async () => {
  let reads = 0, denials = 0
  globalThis.fetch = async () => { reads++; return rejected(403, 'ADMIN_REQUIRED') }
  const view = (active: boolean) => <MemoryRouter initialEntries={['/admin/rooms/room-andes/schedule']}><ToastProvider>
    <AdminRooms allowed visible active={active} onSessionExpired={noop} onPermissionDenied={() => { denials++ }} />
  </ToastProvider></MemoryRouter>
  const app = render(view(true))
  await screen.findByRole('alert')
  app.rerender(view(false))
  app.rerender(view(true))
  assert.equal(reads, 2)
  assert.equal(denials, 1)
  fireEvent.click(screen.getByRole('button', { name: 'Check access' }))
  await waitFor(() => assert.equal(denials, 2))
  assert.equal(reads, 4)
})

test('a pending room update blocks navigation to schedule management', async () => {
  const api = mockRooms()
  await openDirectory()
  await details('Andes')
  const form = await modal('Edit room')
  fill(form, 'Room name', 'Andes East')
  api.intercept((_call, apply) => { apply(); throw new Error('Lost response') })
  click(form, 'Save changes')
  await screen.findByText('Change outcome unconfirmed')
  const link = await screen.findByRole('button', { name: 'Manage schedule' })
  assert.ok((link as HTMLButtonElement).disabled)
  assert.ok(!screen.queryByRole('link', { name: 'Manage schedule' }))
})

test('weekly reload retains remote changes on untouched days and requires review of conflicting days', async () => {
  let version = 1
  const weekly = Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, windows: [] as { startTime: string; endTime: string }[] }))
  const remote = [{ startTime: '09:00', endTime: '12:00' }]
  const previews: { change: { weekly: typeof weekly } }[] = []
  globalThis.fetch = async (input, init) => {
    const path = String(input)
    const identity = { roomId: 'room-andes', version }
    if (path.includes('/schedule?')) return Response.json({ ...identity, weekly, closures: [], timeZone: 'America/La_Paz' })
    if (path.endsWith('/impact')) {
      previews.push(JSON.parse(String(init?.body)))
      if (version === 1) {
        version++
        weekly[0].windows = remote
        weekly[5].windows = remote
        return rejected(409, 'STALE_ROOM')
      }
      return Response.json({ ...identity, affectedCount: 0, affectedRanges: [], impactToken: 'token',
        expiresAt: new Date(Date.now() + 300000).toISOString() })
    }
    return Response.json({ ...fixtures[0], version })
  }
  render(<MemoryRouter initialEntries={['/admin/rooms/room-andes/schedule']}><ToastProvider>
    <AdminRooms allowed active visible onSessionExpired={noop} onPermissionDenied={noop} />
  </ToastProvider></MemoryRouter>)
  await screen.findByText('Weekly hours')
  const dialog = await modal('Edit hours')
  click(dialog, 'Add Saturday window')
  fill(dialog, 'Reason', 'Weekend support')
  click(dialog, 'Preview impact')
  await within(dialog).findByText('Reload schedule')
  click(dialog, 'Reload schedule')
  await within(dialog).findByText('Saturday · 09:00–12:00')
  assert.ok((within(dialog).getByRole('button', { name: 'Preview impact' }) as HTMLButtonElement).disabled)
  assert.equal(previews.length, 1)
  click(dialog, 'Keep my hours for these days')
  click(dialog, 'Preview impact')
  await within(dialog).findByText('0 affected reservations')
  assert.deepEqual(previews[1].change.weekly[0].windows, remote)
  assert.deepEqual(previews[1].change.weekly[5].windows, [{ startTime: '08:00', endTime: '18:00' }])
  assert.ok(!(within(dialog).getByRole('checkbox') as HTMLInputElement).checked)
})
