import React from 'react'
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { officeDate, type Availability, type Room, type Slot } from '../src/features/availability/availability'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:5173' })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
const { act, render, screen, fireEvent, within, waitFor, cleanup } = await import('@testing-library/react')
const { RoomAvailability } = await import('../src/features/availability/RoomAvailability')
const { ToastProvider } = await import('../src/shared/ui/Toast')
const originalFetch = globalThis.fetch
afterEach(() => { cleanup(); globalThis.fetch = originalFetch })
after(() => dom.window.close())

const rooms = [{ id: 'room-andes', name: 'Andes' }, { id: 'room-sajama', name: 'Sajama' }, { id: 'room-tunari', name: 'Tunari' }]
const weekday = '2030-01-07'
const weekend = '2030-01-12'
const full = '2030-01-08'
const past = '2020-01-06'

function schedule(roomId: string, date: string): Availability {
  if (date === '2030-01-13') return { roomId, date, timeZone: 'America/La_Paz',
    openingHours: { startTime: '11:30', endTime: '13:00' },
    openWindows: [{ startTime: '11:30', endTime: '12:00' }, { startTime: '12:30', endTime: '13:00' }],
    slots: [{ startTime: '11:30', endTime: '12:00', status: 'available' }, { startTime: '12:00', endTime: '12:30', status: 'closed' },
      { startTime: '12:30', endTime: '13:00', status: 'available' }] }
  const closed = date === weekend
  const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
  const slots = Array.from({ length: 20 }, (_, index): Slot => ({
    startTime: clock(480 + index * 30),
    endTime: clock(510 + index * 30),
    status: date === past ? 'past' : date === full || (roomId === 'room-andes' && index === 0) ? 'occupied' : 'available',
  }))
  return { roomId, date, timeZone: 'America/La_Paz', openingHours: closed ? null : { startTime: '08:00', endTime: '18:00' }, slots: closed ? [] : slots }
}

function mockApi(options: {
  failure?: (roomId: string) => number | undefined
  requests?: string[]
  catalog?: () => Room[]
  catalogDelay?: (query: URLSearchParams, signal?: AbortSignal | null) => Promise<void> | undefined
} = {}) {
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost:5173')
    options.requests?.push(url.pathname + url.search)
    if (url.pathname === '/api/rooms') {
      const catalog = options.catalog?.() ?? rooms
      const q = url.searchParams.get('q')?.toLowerCase()
      const loc = url.searchParams.get('location')?.toLowerCase()
      const min = url.searchParams.get('minCapacity')
      const amenities = url.searchParams.getAll('amenity')
      const matching = catalog.filter((room: Room) => {
        return (!q || room.name.toLowerCase().includes(q) || room.location?.toLowerCase().includes(q)) &&
          (!loc || room.location?.toLowerCase().includes(loc)) &&
          (!min || room.capacity != null && room.capacity >= Number(min)) &&
          amenities.every(amenity => room.amenities?.some(value => value === amenity))
      })
      await options.catalogDelay?.(url.searchParams, init?.signal)
      return Response.json(matching)
    }
    const roomId = url.pathname.split('/')[3]
    const failure = options.failure?.(roomId)
    if (failure) return new Response(null, { status: failure })
    return Response.json(schedule(roomId, url.searchParams.get('date')!))
  }
}

function selectDate(date: string) {
  fireEvent.change(screen.getByLabelText('Date'), { target: { value: date } })
}

test('Bolivia date stays on the previous day until midnight UTC-4', () => {
  assert.equal(officeDate(new Date('2030-01-08T03:59:59Z')), '2030-01-07')
  assert.equal(officeDate(new Date('2030-01-08T04:00:00Z')), '2030-01-08')
})

test('displays ordered weekday slots, next available times and changes room and date', async () => {
  const requests: string[] = []
  mockApi({ requests })
  render(<MemoryRouter><ToastProvider><RoomAvailability onSessionExpired={() => assert.fail('Unexpected expired session')} /></ToastProvider></MemoryRouter>)
  selectDate(weekday)
  await screen.findByText('19 available times')
  const morning = within(screen.getByRole('region', { name: 'Morning' }))
  assert.equal(morning.getAllByRole('listitem').length, 8)
  assert.equal(within(morning.getAllByRole('listitem')[0]).getByText('Occupied').textContent, 'Occupied')
  assert.equal(within(screen.getByRole('region', { name: 'Afternoon' })).getAllByRole('listitem').length, 12)
  assert.ok(screen.getByRole('radio', { name: /Andes Next at 08:30/ }))
  assert.ok(screen.getByRole('radio', { name: /Sajama Next at 08:00/ }))
  fireEvent.click(screen.getByRole('radio', { name: /Sajama/ }))
  await screen.findByText('20 available times')
  assert.ok(screen.getByRole('heading', { name: 'Sajama' }))
  assert.ok(rooms.every(room => requests.includes(`/api/rooms/${room.id}/availability?date=${weekday}`)))
  fireEvent.click(screen.getByRole('button', { name: 'Next day' }))
  await screen.findByText('No available times', { selector: '.message' })
  assert.equal((screen.getByLabelText('Date') as HTMLInputElement).value, full)
  assert.equal(screen.getAllByText('Occupied').length, 20)
  selectDate(weekend)
  await screen.findByText('Closed on this date', { selector: '.message' })
  assert.equal(screen.queryAllByRole('listitem').length, 0)
  selectDate(past)
  await screen.findByText('All times have passed', { selector: '.message' })
  assert.equal(screen.getAllByText('Past').length, 20)
})

test('retries failures while retaining room and date, and handles expired sessions', async () => {
  let failure: number | undefined = 503
  let expired = 0
  mockApi({ failure: () => failure })
  render(<MemoryRouter><ToastProvider><RoomAvailability onSessionExpired={() => { expired++ }} /></ToastProvider></MemoryRouter>)
  selectDate(weekday)
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('radio', { name: /Tunari/ }))
  failure = undefined
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await screen.findByText('20 available times')
  assert.ok(screen.getByRole('heading', { name: 'Tunari' }))
  assert.equal((screen.getByLabelText('Date') as HTMLInputElement).value, weekday)
  failure = 401
  fireEvent.click(screen.getByRole('button', { name: 'Next day' }))
  await waitFor(() => assert.equal(expired, 1))
  assert.equal(screen.queryAllByRole('listitem').length, 0)
})


const detailedRooms: Room[] = [
  { id: 'room-andes', name: 'Andes', location: 'North office', capacity: 8, amenities: ['wifi', 'whiteboard'] },
  { id: 'room-sajama', name: 'Sajama', location: 'South office', capacity: 12, amenities: ['wifi', 'display'] },
  { id: 'room-tunari', name: 'Tunari', location: null, capacity: null, amenities: [] },
]

function RouteProbe() {
  const location = useLocation()
  return <output aria-label="Current route">{location.pathname + location.search}</output>
}

test('filters the real catalog by name, location, capacity and all amenities without persisting filters', async () => {
  const requests: string[] = []
  mockApi({ requests, catalog: () => detailedRooms })
  render(<MemoryRouter initialEntries={['/availability?date=' + weekday]}><ToastProvider>
    <RoomAvailability onSessionExpired={() => assert.fail('Unexpected expired session')} /><RouteProbe />
  </ToastProvider></MemoryRouter>)
  await screen.findByText('19 available times')
  const picker = screen.getByRole('combobox', { name: 'Meeting room' })
  assert.ok(picker.textContent?.includes('Andes · 8 seats'))
  assert.ok(screen.getByText('Location: North office · Capacity: 8 seats'))
  assert.ok(screen.getByText('Location: Not set · Capacity: Not set'))
  assert.ok(screen.getByText('No amenities recorded'))
  fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
  assert.equal(document.getElementById('room-list')?.dataset.expanded, 'true')
  fireEvent.change(screen.getByLabelText('Search rooms'), { target: { value: 'South' } })
  fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'office' } })
  fireEvent.change(screen.getByLabelText('Minimum capacity'), { target: { value: '10' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Wi-Fi' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Display' }))
  await screen.findByRole('radio', { name: /Sajama/ })
  await waitFor(() => assert.equal(screen.getAllByRole('radio').length, 1))
  assert.ok(requests.some(path => {
    const url = new URL(path, 'http://localhost')
    return url.pathname === '/api/rooms' && url.searchParams.get('q') === 'South' &&
      url.searchParams.get('location') === 'office' && url.searchParams.get('minCapacity') === '10' &&
      url.searchParams.getAll('amenity').join(',') === 'wifi,display'
  }))
  assert.ok(!screen.getByLabelText('Current route').textContent?.includes('minCapacity'))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Whiteboard' }))
  await screen.findByText('No matching rooms.')
  assert.equal(screen.queryAllByRole('radio').length, 0)
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  await waitFor(() => assert.equal(screen.getAllByRole('radio').length, 3))
  assert.equal((screen.getByLabelText('Search rooms') as HTMLInputElement).value, '')
})

test('ignores catalog results from a superseded search even when the old response arrives last', async () => {
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  let oldSignal: AbortSignal | null | undefined
  mockApi({
    catalog: () => detailedRooms,
    catalogDelay(query, signal) {
      if (query.get('q') === 'North') { oldSignal = signal; return delayed }
    },
  })
  render(<MemoryRouter><ToastProvider><RoomAvailability onSessionExpired={() => {}} /></ToastProvider></MemoryRouter>)
  await screen.findByRole('radio', { name: /Andes/ })
  fireEvent.change(screen.getByLabelText('Search rooms'), { target: { value: 'North' } })
  await waitFor(() => assert.ok(oldSignal))
  fireEvent.change(screen.getByLabelText('Search rooms'), { target: { value: 'South' } })
  await screen.findByRole('radio', { name: /Sajama/ })
  assert.equal(oldSignal?.aborted, true)
  await act(async () => { release(); await delayed })
  assert.equal(screen.queryByRole('radio', { name: /Andes/ }), null)
  assert.equal(screen.getAllByRole('radio').length, 1)
})

test('refreshes the catalog on availability 404 and clears the disappeared room selection', async () => {
  let inactive = false
  let catalogReads = 0
  mockApi({
    catalog() { catalogReads++; return inactive ? detailedRooms.filter(room => room.id !== 'room-sajama') : detailedRooms },
    failure(roomId) { return inactive && roomId === 'room-sajama' ? 404 : undefined },
  })
  render(<MemoryRouter initialEntries={['/availability?room=room-sajama&date=' + weekday]}><ToastProvider>
    <RoomAvailability onSessionExpired={() => assert.fail('Unexpected expired session')} /><RouteProbe />
  </ToastProvider></MemoryRouter>)
  await screen.findByText('20 available times')
  assert.ok(screen.getByRole('heading', { name: 'Sajama' }))
  inactive = true
  fireEvent.click(screen.getByRole('button', { name: 'Next day' }))
  await screen.findByText('Choose a meeting room to view its availability.')
  assert.ok(catalogReads >= 2)
  assert.equal(screen.queryByRole('radio', { name: /Sajama/ }), null)
  await waitFor(() => assert.equal(screen.getByLabelText('Current route').textContent, '/availability?date=' + full))
  assert.ok(screen.getAllByRole('radio').every(radio => !(radio as HTMLInputElement).checked))
  assert.equal(screen.queryAllByRole('listitem').length, 0)
  fireEvent.click(screen.getByRole('radio', { name: /Andes/ }))
  await screen.findByText('No available times', { selector: '.message' })
  assert.ok(screen.getByRole('heading', { name: 'Andes' }))
})

test('bounds automatic refresh if the catalog still lists a room with unavailable detail', async () => {
  let catalogReads = 0
  mockApi({
    catalog() { catalogReads++; return detailedRooms },
    failure(roomId) { return roomId === 'room-sajama' ? 404 : undefined },
  })
  render(<MemoryRouter initialEntries={['/availability?room=room-sajama&date=' + weekday]}><ToastProvider>
    <RoomAvailability onSessionExpired={() => assert.fail('Unexpected expired session')} />
  </ToastProvider></MemoryRouter>)
  await screen.findByText('Choose a meeting room to view its availability.')
  assert.equal(catalogReads, 2)
  assert.equal(screen.queryByRole('radio', { name: /Sajama/ }), null)
  assert.equal(screen.queryByRole('alert'), null)
  fireEvent.click(screen.getByRole('radio', { name: /Andes/ }))
  await screen.findByText('19 available times')
  assert.equal(catalogReads, 2)
})

test('a Sunday split schedule displays both openings and disables the closed slot', async () => {
  mockApi({})
  render(<MemoryRouter><ToastProvider><RoomAvailability onSessionExpired={() => assert.fail()} /></ToastProvider></MemoryRouter>)
  selectDate('2030-01-13')
  const gap = await screen.findByRole('button', { name: '12:00 Closed' })
  assert.ok((gap as HTMLButtonElement).disabled)
  assert.ok(screen.getByText(/11:30–12:00 · 12:30–13:00/))
  assert.ok(screen.getByRole('button', { name: '12:30 Available' }))
})
