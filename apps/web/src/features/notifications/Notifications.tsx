import { Bell, CalendarCheck, CalendarClock, CalendarX, Mail, RefreshCw } from 'lucide-react'
import { useRef, useState } from 'react'
import { bookingDateLabel } from '../bookings/booking'
import { notificationTitle, type Notification } from './notifications'
import { EmailPreferences } from './EmailPreferences'
import { useNotifications } from './NotificationsProvider'

const eventDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/La_Paz', month: 'short', day: 'numeric', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function NotificationRow({ item, busy, onRead }: {
  item: Notification
  busy: boolean
  onRead: () => void
}) {
  const Icon = item.type === 'BOOKING_CONFIRMED' || item.type === 'SERIES_CONFIRMED' ? CalendarCheck : item.type === 'BOOKING_RESCHEDULED' ? CalendarClock : CalendarX
  const title = notificationTitle(item)
  const previous = 'previous' in item ? item.previous : undefined
  const details = item.type === 'SERIES_CANCELED'
    ? `${item.count} bookings · ${item.occurrences.map(entry =>
      `${entry.roomName} · ${bookingDateLabel(entry.date)} · ${entry.startTime}–${entry.endTime}`).join(' / ')}`
    : `${item.roomName} · ${item.type === 'SERIES_CONFIRMED'
      ? `${item.count} bookings · ${item.dates.map(bookingDateLabel).join(', ')}`
      : bookingDateLabel(item.date)} · ${item.startTime}–${item.endTime}`
  return (
    <li className="notification-row" data-unread={item.readAt === null}>
      <span className="notification-icon" data-type={item.type}><Icon aria-hidden="true" /></span>
      <div className="notification-copy">
        <h3>{title}</h3>
        {previous && <p>Previous · {previous.roomName} · {bookingDateLabel(previous.date)} · {previous.startTime}–{previous.endTime}</p>}
        <p>{previous && 'New · '}{details}</p>
        <div className="notification-meta">
          <span className="notification-state">{item.readAt === null ? 'Unread' : 'Read'}</span>
          <time dateTime={item.createdAt}>{eventDate.format(new Date(item.createdAt))}</time>
        </div>
      </div>
      {item.readAt === null && (
        <button className="quiet" type="button" disabled={busy} onClick={onRead} aria-label={`Mark as read: ${title}, ${details}`}>Mark as read</button>
      )}
    </li>
  )
}

export function Notifications({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [showPreferences, setShowPreferences] = useState(false)
  const { inbox, loading, failed, marking, refresh, markRead } = useNotifications()
  const heading = useRef<HTMLHeadingElement>(null)
  const busy = loading || failed || marking

  function read(id?: string) {
    void markRead(id).then(() => heading.current?.focus())
  }

  return (
    <main>
      <section className="hero" aria-labelledby="notifications-title">
        <div className="hero-content">
          <h1 id="notifications-title">Your <em>notifications</em></h1>
          {!loading && !failed && inbox && (
            <p>{inbox.unreadCount
              ? `${inbox.unreadCount} unread ${inbox.unreadCount === 1 ? 'notification' : 'notifications'}`
              : 'You’re all caught up'}</p>
          )}
        </div>
        <div className="notification-actions">
          <button className="quiet action-link" type="button" onClick={() => setShowPreferences(true)}>
            <Mail aria-hidden="true" /> Email preferences
          </button>
          <button className="quiet action-link notification-refresh" type="button" onClick={refresh} disabled={loading || marking}>
            <RefreshCw aria-hidden="true" /> Refresh
          </button>
        </div>
      </section>
      <div className="dashboard-body">
        <section className="booking-panel" aria-labelledby="activity-heading">
          <div className="section-heading">
            <h2 id="activity-heading" ref={heading} tabIndex={-1}>Activity</h2>
            <button type="button" className="quiet" disabled={busy || !inbox?.unreadCount} onClick={() => read()}>Mark all as read</button>
          </div>
          {failed ? (
            <div className="message failure"><p role="alert">Unable to load notifications.</p><button className="quiet" type="button" onClick={refresh}>Retry</button></div>
          ) : (
            <>
              {loading && <p className="message" role="status">{inbox ? 'Refreshing notifications…' : 'Loading notifications…'}</p>}
              {inbox?.items.length ? (
                <ul className="notification-list">
                  {inbox.items.map(item => <NotificationRow key={item.id} item={item} busy={busy} onRead={() => read(item.id)} />)}
                </ul>
              ) : !loading && <div className="bookings-empty"><Bell aria-hidden="true" /><h3>No notifications yet</h3><p>Booking confirmations and cancellations will appear here.</p></div>}
            </>
          )}
        </section>
      </div>
      {showPreferences && (
        <EmailPreferences onClose={() => setShowPreferences(false)} onSessionExpired={onSessionExpired} />
      )}
    </main>
  )
}
