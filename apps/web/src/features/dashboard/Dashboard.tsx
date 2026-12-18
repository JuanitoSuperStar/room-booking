import { ArrowRight, CalendarDays, RefreshCw } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { dateLabel, officeDate } from '../availability/availability'
import { DayStrip, RoomIcon, nextAvailable } from '../availability/RoomVisuals'
import { useRoomSchedules } from '../availability/useRoomSchedules'
import { useToast } from '../../shared/ui/Toast'

export function Dashboard({ onSessionExpired }: { onSessionExpired: () => void }) {
  const date = officeDate()
  const { rooms, schedules, failed, loading, refresh } = useRoomSchedules(date, onSessionExpired)
  const notify = useToast()
  const refreshing = useRef(false)

  useEffect(() => {
    if (!refreshing.current || loading) return
    refreshing.current = false
    notify(failed
      ? { tone: 'error', message: 'Unable to refresh room availability.' }
      : { tone: 'success', message: 'Room availability refreshed.' })
  }, [failed, loading, notify])

  function refreshRooms() {
    refreshing.current = true
    refresh()
  }

  return (
    <main>
      <section className="hero" aria-labelledby="dashboard-title">
        <div className="hero-content">
          <h1 id="dashboard-title">Welcome to <em>your workspace</em></h1>
          <p>{dateLabel(date)}</p>
        </div>
        <Link className="primary action-link" to="/availability"><CalendarDays aria-hidden="true" /> Find a room</Link>
      </section>
      <div className="dashboard-body">
        <section aria-labelledby="today-rooms">
          <div className="section-heading">
            <h2 id="today-rooms">Today’s rooms</h2>
            <div className="section-actions">
              <button className="quiet icon-button" type="button" aria-label="Refresh room availability" disabled={loading || failed} onClick={refreshRooms}><RefreshCw aria-hidden="true" /></button>
              <Link className="quiet action-link" to="/availability">View agenda <ArrowRight aria-hidden="true" /></Link>
            </div>
          </div>
          {failed ? (
            <div className="message failure">
              <p role="alert">Unable to load room availability.</p>
              <button className="quiet" type="button" onClick={refreshRooms}>Retry</button>
            </div>
          ) : loading ? (
            <p className="message" role="status">Loading today’s availability…</p>
          ) : rooms?.length ? (
            <div className="room-grid dashboard-rooms">
              {rooms.map(room => {
                const schedule = schedules?.find(item => item.roomId === room.id)
                const free = schedule?.slots.filter(slot => slot.status === 'available').length ?? 0
                return (
                  <Link key={room.id} className="dashboard-room" data-room={room.id} to={`/availability?${new URLSearchParams({ room: room.id, date })}`}>
                    <RoomIcon roomId={room.id} />
                    <strong>{room.name}</strong>
                    <span>{nextAvailable(schedule, false)}</span>
                    {schedule?.openingHours && <small>{free} available times</small>}
                    {schedule?.slots.length ? <DayStrip slots={schedule.slots} /> : null}
                  </Link>
                )
              })}
            </div>
          ) : <p className="message" role="status">No meeting rooms found.</p>}
        </section>
      </div>
    </main>
  )
}
