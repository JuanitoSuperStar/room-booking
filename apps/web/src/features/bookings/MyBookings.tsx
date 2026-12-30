import { ArrowRight, CalendarDays, CheckCircle, ChevronRight, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useToast } from '../../shared/ui/Toast'
import { bookingDateLabel, bookingTitle, type UpcomingBooking } from './booking'
import { BookingDetailsDialog } from './BookingDetailsDialog'
import { BookingHistory } from './BookingHistory'
import { BookingListItem } from './BookingListItem'
import { SeriesDialog } from './SeriesDialog'
import type { SeriesConfirmation } from './SeriesConfirmation'
import { useUpcomingBookings } from './useUpcomingBookings'

export function MyBookings({ series, onSessionExpired, onBookingChanged }: { series: SeriesConfirmation; onSessionExpired: () => void; onBookingChanged?: () => void }) {
  const [params, setParams] = useSearchParams()
  const [seriesId, setSeriesId] = useState('')
  const [history, setHistory] = useState(false)
  const selectedId = params.get('booking')
  const { bookings, loading, failed, refresh, remove } = useUpcomingBookings(onSessionExpired)
  const [roomFilter, setRoomFilter] = useState('')
  const [dateFilter, setDateFilter] = useState('')
  const [snapshot, setSnapshot] = useState<UpcomingBooking | null>(null)
  const [canceled, setCanceled] = useState<UpcomingBooking | null>(null)
  const tabs = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const notify = useToast()

  const selectedBooking = bookings.find(booking => booking.id === selectedId)
  const details = selectedBooking ?? (snapshot?.id === selectedId ? snapshot : null)
  const rooms = [...new Map(bookings.map(booking => [booking.roomId, booking.roomName]))].sort((a, b) => a[1].localeCompare(b[1]))
  const selectedRoom = rooms.some(([id]) => id === roomFilter) ? roomFilter : ''
  const filtered = bookings.filter(booking => (!selectedRoom || booking.roomId === selectedRoom) &&
    (!dateFilter || booking.date === dateFilter))

  useEffect(() => {
    if (selectedBooking) setSnapshot(selectedBooking)
    else if (!selectedId) setSnapshot(null)
  }, [selectedBooking, selectedId])

  function closeDetails() {
    setParams(current => {
      const next = new URLSearchParams(current)
      next.delete('booking')
      return next
    }, { replace: true })
  }

  function onRescheduled() {
    closeDetails()
    refresh()
    notify({ tone: 'success', message: 'Booking rescheduled.' })
    onBookingChanged?.()
  }

  function onCanceled(booking: UpcomingBooking) {
    remove(booking.id)
    setCanceled(booking)
    setSnapshot(null)
    closeDetails()
    notify({ tone: 'success', message: 'Booking canceled.' })
    onBookingChanged?.()
  }

  return (
    <main>
      <section className="hero" aria-labelledby="my-bookings-title">
        <div className="hero-content">
          <h1 id="my-bookings-title">My <em>bookings</em></h1>
          {!loading && !failed && <p>{bookings.length} upcoming {bookings.length === 1 ? 'reservation' : 'reservations'}</p>}
        </div>
        {(history || loading || failed || bookings.length > 0) && (
          <Link className="primary action-link" to="/availability"><CalendarDays aria-hidden="true" /> New booking</Link>
        )}
      </section>
      <div className="dashboard-body">
        {canceled && (
          <section className="booking-confirmation" aria-label="Canceled booking">
            <CheckCircle aria-hidden="true" />
            <div><h3>Booking canceled</h3><p>{bookingTitle(canceled)} · {canceled.roomName} · {bookingDateLabel(canceled.date)} · {canceled.startTime}–{canceled.endTime}</p>
              <Link className="released-link" to={`/availability?${new URLSearchParams({ room: canceled.roomId, date: canceled.date })}`}>View released time <ArrowRight aria-hidden="true" /></Link>
            </div>
            <button className="quiet icon-button" aria-label="Dismiss cancellation confirmation" type="button" onClick={() => setCanceled(null)}><X aria-hidden="true" /></button>
          </section>
        )}
        <nav ref={tabs} tabIndex={-1} className="history-tabs" aria-label="Booking views">
          <button type="button" className="quiet" aria-pressed={!history} onClick={() => setHistory(false)}>Upcoming</button>
          <button type="button" className="quiet" aria-pressed={history} onClick={() => setHistory(true)}>History</button>
        </nav>
        {history ? <BookingHistory onOpenSeries={setSeriesId} onSessionExpired={onSessionExpired} onRescheduled={onRescheduled} onCanceled={onCanceled}
          onChanged={() => { refresh(); onBookingChanged?.() }} /> :
        <section className="booking-panel" aria-labelledby="upcoming-heading">
          <div className="section-heading">
            <h2 id="upcoming-heading" ref={heading} tabIndex={-1}>Upcoming</h2>
            <button className="quiet" type="button" onClick={refresh} disabled={loading}>Refresh bookings</button>
          </div>
          {selectedId && !details && !loading && !failed && (
            <div className="message failure">
              <p role="alert">This booking is no longer upcoming.</p>
              <button className="quiet" type="button" onClick={closeDetails}>Dismiss</button>
            </div>
          )}
          {failed ? (
            <div className="message failure"><p role="alert">Unable to load your bookings.</p><button type="button" className="quiet" onClick={refresh}>Retry</button></div>
          ) : loading ? (
            <p className="message" role="status">Loading your bookings…</p>
          ) : bookings.length === 0 ? (
            <div className="bookings-empty"><CalendarDays aria-hidden="true" /><h3>No upcoming bookings</h3><p>Find an available room to schedule a meeting.</p><Link className="primary action-link" to="/availability">Find a room</Link></div>
          ) : (
            <>
              <div className="booking-filters">
                <div><label htmlFor="room-filter">Room</label><select id="room-filter" value={selectedRoom} onChange={event => setRoomFilter(event.target.value)}><option value="">All rooms</option>{rooms.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></div>
                <div><label htmlFor="date-filter">Date</label><input id="date-filter" type="date" value={dateFilter} onChange={event => setDateFilter(event.target.value)} /></div>
                {(selectedRoom || dateFilter) && <button type="button" className="quiet" onClick={() => { setRoomFilter(''); setDateFilter('') }}>Clear filters</button>}
              </div>
              {filtered.length ? (
                <ul className="booking-list">
                  {filtered.map(booking => (
                    <BookingListItem key={booking.id} booking={booking} onOpenSeries={setSeriesId} action={
                      <button type="button" className="quiet action-link" aria-label={`Details for ${bookingTitle(booking)}`} onClick={() => {
                        setSnapshot(booking)
                        setParams({ booking: booking.id }, { replace: true })
                      }}>Details <ChevronRight aria-hidden="true" /></button>
                    } />
                  ))}
                </ul>
              ) : <p className="message" role="status">No bookings match these filters.</p>}
            </>
          )}
        </section>}
      </div>
      {seriesId && <SeriesDialog seriesId={seriesId} series={series} onClose={() => setSeriesId('')}
        fallbackFocusRef={tabs} onSessionExpired={onSessionExpired} />}
      {!history && details && <BookingDetailsDialog key={details.id} booking={details} upcoming={!!selectedBooking} checking={loading} failed={failed} onClose={closeDetails} onRescheduled={onRescheduled} onCanceled={onCanceled} onRefresh={() => { refresh(); onBookingChanged?.() }} onSessionExpired={onSessionExpired} fallbackFocusRef={heading} />}
    </main>
  )
}
