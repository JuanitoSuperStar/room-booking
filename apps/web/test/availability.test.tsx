import React from 'react'
import assert from 'node:assert/strict'
import { after, afterEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { MemoryRouter } from 'react-router-dom'
import { officeDate, type Availability, type Slot } from '../src/features/availability/availability'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:5173' })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
const { render, screen, fireEvent, within, waitFor, cleanup } = await import('@testing-library/react')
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
  const closed = date === weekend
  const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
  const slots = Array.from({ length: 20 }, (_, index): Slot => ({
    startTime: clock(480 + index * 30),
    endTime: clock(510 + index * 30),
    status: date === past ? 'past' : date === full || (roomId === 'room-andes' && index === 0) ? 'occupied' : 'available',
  }))
  return { roomId, date, timeZone: 'America/La_Paz', openingHours: closed ? null : { startTime: '08:00', endTime: '18:00' }, slots: closed ? [] : slots }
}

function mockApi(options: { failure?: () => number | undefined; requests?: string[] } = {}) {
  globalThis.fetch = async input => {
    const url = new URL(String(input), 'http://localhost:5173')
    options.requests?.push(url.pathname + url.search)
    if (url.pathname === '/api/rooms') return Response.json(rooms)
    const roomId = url.pathname.split('/')[3]
    const failure = options.failure?.()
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
  await screen.findByText('Closed on weekends', { selector: '.message' })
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
