import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useScheduleRefresh } from '../../shared/useScheduleRefresh'
import { getJson, ResourceNotFound, SessionExpired } from '../availability/availability'
import { BookingDetailsDialog } from './BookingDetailsDialog'
import { BookingListItem } from './BookingListItem'
import { bookingTitle, type UpcomingBooking } from './booking'

const statuses = { upcoming: 'Upcoming', in_progress: 'In progress', completed: 'Completed', canceled: 'Canceled' }
type Entry = UpcomingBooking & {
  roomLocation: string | null
  roomActive: boolean
  status: keyof typeof statuses
  allowedActions: string[]
  version: number
}
type Snapshot = Pick<Entry, 'roomName' | 'roomLocation' | 'date' | 'startTime' | 'endTime'>
type Detail = Entry & {
  currentRoomName: string
  events: { version: number; type: string; occurredAt: string; actorKind: string; previous: Snapshot | null; current: Snapshot }[]
}
type Page = { items: Entry[]; total: number; page: number; pageSize: number }
const initial = { status: '', roomId: '', from: '', to: '' }
const root = '/api/bookings/history'

function useRead<T>(path: string, revision: number, onSessionExpired: () => void) {
  const [result, setResult] = useState<{ path: string; revision: number; value?: T; error?: string }>()
  useEffect(() => {
    if (!path) { setResult(undefined); return }
    const controller = new AbortController()
    const { signal } = controller
    getJson<T>(path, signal).then(value => {
      if (!signal.aborted) setResult({ path, revision, value })
    }).catch(error => {
      if (signal.aborted) return
      if (error instanceof SessionExpired) onSessionExpired()
      else setResult({ path, revision, error: error instanceof ResourceNotFound ? 'Booking not found.' : 'Unable to load history.' })
    })
    return () => controller.abort()
  }, [path, revision, onSessionExpired])
  if (result?.path !== path) return
  if (result.revision !== revision) return { value: result.value, loading: true, error: undefined }
  return { ...result, loading: false }
}

function interval(item: Snapshot) {
  return [item.roomName, item.roomLocation, item.date, item.startTime + '–' + item.endTime].filter(Boolean).join(' · ')
}

function Timeline({ detail }: { detail: Detail }) {
  return <section className="history-events">
    <strong>{statuses[detail.status]}{!detail.roomActive && ' · Inactive room'}</strong>
    {detail.roomLocation && <p>{detail.roomLocation}</p>}
    {detail.currentRoomName !== detail.roomName && <p>Current room name · {detail.currentRoomName}</p>}
    <h3>Booking activity</h3>
    <ol>{detail.events.map(event => <li key={event.version}>
      <strong>{event.type.replace('BOOKING_', '').toLowerCase()} · {event.actorKind}</strong>
      <p>{new Date(event.occurredAt).toLocaleString('en-US', { timeZone: 'America/La_Paz' })} · Bolivia time</p>
      {event.previous && <p>Previous · {interval(event.previous)}</p>}
      <p>{interval(event.current)}</p>
    </li>)}</ol>
  </section>
}

export function BookingHistory({ onSessionExpired, onCanceled, onRescheduled, onChanged, onOpenSeries }: {
  onOpenSeries: (id: string) => void
  onRescheduled: () => void; onSessionExpired: () => void; onCanceled: (booking: UpcomingBooking) => void; onChanged: () => void
}) {
  const [filters, setFilters] = useState(initial)
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState('')
  const [revision, setRevision] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  useScheduleRefresh(refresh)
  const query = new URLSearchParams({ page: String(page), pageSize: '20' })
  for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value)
  const invalid = !!filters.to && filters.from > filters.to
  const rooms = useRead<{ id: string; name: string }[]>(root + '/rooms', revision, onSessionExpired)
  const history = useRead<Page>(invalid ? '' : root + '?' + query, revision, onSessionExpired)
  const detail = useRead<Detail>(selected ? '/api/bookings/' + encodeURIComponent(selected) : '', revision, onSessionExpired)
  const lastPage = history?.value && !history.loading
    ? Math.max(1, Math.ceil(history.value.total / history.value.pageSize))
    : page
  useEffect(() => {
    if (page > lastPage) setPage(lastPage)
  }, [page, lastPage])
  const result = page > lastPage ? undefined : history?.value
  const booking = detail?.value
  const error = history?.error ?? rooms?.error ?? detail?.error
  function change(next: typeof initial) {
    setFilters(next)
    setPage(1)
    setSelected('')
  }
  return <section className="booking-panel" aria-labelledby="history-heading">
    <div className="section-heading">
      <h2 id="history-heading" ref={heading} tabIndex={-1}>Booking history</h2>
      <button type="button" className="quiet" onClick={refresh}>Refresh history</button>
    </div>
    <div className="booking-filters">
      <div><label htmlFor="history-status">Status</label>
        <select id="history-status" value={filters.status} onChange={e => change({ ...filters, status: e.target.value })}>
          <option value="">All statuses</option>
          {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      <div><label htmlFor="history-room">Room</label>
        <select id="history-room" value={filters.roomId} onChange={e => change({ ...filters, roomId: e.target.value })}>
          <option value="">All rooms</option>
          {rooms?.value?.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
        </select>
      </div>
      {(['from', 'to'] as const).map(key => <div key={key}>
        <label htmlFor={'history-' + key}>{key === 'from' ? 'From' : 'To'}</label>
        <input id={'history-' + key} type="date" value={filters[key]} onChange={e => change({ ...filters, [key]: e.target.value })} />
      </div>)}
      <button type="button" className="quiet" onClick={() => change(initial)}>Clear filters</button>
    </div>
    {invalid && <p role="alert">Choose an end date on or after the start date.</p>}
    {error && <div className="message failure"><p role="alert">{error}</p>
      <button type="button" className="quiet" onClick={refresh}>Retry</button>
      {detail?.error && <button type="button" className="quiet" onClick={() => setSelected('')}>Dismiss</button>}
    </div>}
    {!invalid && !error && (!result || selected && !detail) && <p role="status">Loading history…</p>}
    {result && <>
      {result.items.length ? <ul className="booking-list">
        {result.items.map(item => <BookingListItem key={item.id} booking={item} onOpenSeries={onOpenSeries} action={
          <div className="history-action">
            <span className="history-status" data-status={item.status}>{statuses[item.status]}</span>
            <button className="quiet action-link" type="button" aria-label={'Details for ' + bookingTitle(item)}
              onClick={() => setSelected(item.id)}>Details <ChevronRight aria-hidden="true" /></button>
          </div>
        } />)}
      </ul> : <p role="status">{Object.values(filters).some(Boolean) ? 'No bookings match these filters.' : 'No booking history yet.'}</p>}
      {(page > 1 || result.total > result.pageSize) && <div className="history-pages">
        <button className="quiet" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous page</button>
        <span aria-live="polite">Page {page} · {result.total} bookings</span>
        <button className="quiet" disabled={page * result.pageSize >= result.total} onClick={() => setPage(page + 1)}>Next page</button>
      </div>}
    </>}
    {booking && <BookingDetailsDialog key={booking.id} booking={booking}
      upcoming={booking.allowedActions.includes('cancel')} checking={!!detail?.loading} failed={!!detail?.error}
      onSessionExpired={onSessionExpired} fallbackFocusRef={heading} onClose={() => setSelected('')}
      onRefresh={() => { refresh(); onChanged() }}
      onRescheduled={() => { setSelected(''); refresh(); onRescheduled() }}
      onCanceled={item => { setSelected(''); refresh(); onCanceled(item) }}>
      <Timeline detail={booking} />
    </BookingDetailsDialog>}
  </section>
}
