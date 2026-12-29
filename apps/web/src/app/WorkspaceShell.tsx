import { ChartColumn, ClipboardList, Bell, CalendarCheck, CalendarDays, Clock3, ChevronDown, DoorOpen, LayoutDashboard, Mountain, UserRound, UsersRound } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { Dialog } from '../shared/ui/Dialog'
import { useNotifications } from '../features/notifications/NotificationsProvider'
import { clearReturnPath } from './returnPath'
import { canReadReports, isAdministrator, type WorkspaceIdentity } from './session'

export const statusText = {
  pending: 'Checking the API…',
  online: 'API connected',
  offline: 'The API is unavailable',
}

export type ApiStatus = keyof typeof statusText

const destinations = [
  { path: '/dashboard', label: 'Dashboard', Icon: LayoutDashboard },
  { path: '/availability', label: 'Availability', Icon: CalendarDays },
  { path: '/bookings', label: 'My bookings', Icon: CalendarCheck },
  { path: '/notifications', label: 'Notifications', Icon: Bell },
]

export function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark"><Mountain aria-hidden="true" /></span>
      <span>Room Booking</span>
    </div>
  )
}

export function WorkspaceFooter({ status }: { status: ApiStatus }) {
  return (
    <footer>
      <span className="footer-zone"><Clock3 aria-hidden="true" /> Bolivia time · UTC−4</span>
      <div className="footer-links">
        <p className="status" data-status={status} role="status">{statusText[status]}</p>
        <a href="/api/docs">Explore the API</a>
      </div>
    </footer>
  )
}

export function WorkspaceShell({ identity, status, children, appearance, onAppearance }: {
  identity: WorkspaceIdentity
  status: ApiStatus
  children: ReactNode
  appearance: string
  onAppearance: (value: string) => void
}) {
  const location = useLocation()
  const content = useRef<HTMLDivElement>(null)
  const previousPath = useRef(location.pathname)
  useEffect(() => {
    if (previousPath.current === location.pathname) return
    previousPath.current = location.pathname
    const heading = content.current?.querySelector<HTMLElement>('main:not([hidden]) h1, main:not([hidden]) h2')
    if (!heading || document.querySelector('dialog[open]')) return
    heading.tabIndex = -1
    heading.focus({ preventScroll: true })
    window.scrollTo({ top: 0 })
  }, [location.pathname])
  const initials = identity.displayName.trim().split(/\s+/).slice(0, 2)
    .map(word => Array.from(word)[0]).join('').toUpperCase()
  const administrator = isAdministrator(identity)
  const adminRoute = location.pathname.toLowerCase().startsWith('/admin/')
  const roleLabel = administrator ? 'Administrator' : 'Employee'
  const [accountOpen, setAccountOpen] = useState(false)
  const { inbox, loading, failed } = useNotifications()
  const unread = !loading && !failed ? inbox?.unreadCount : undefined
  const bellLabel = unread === undefined ? 'Open notifications, unread count unavailable'
    : `Open notifications, ${unread} unread`

  return (
    <div className="workspace-shell">
      <header className="workspace-header">
        <Brand />
        <nav className="workspace-nav" aria-label="Main navigation">
          {destinations.map(({ path, label, Icon }) => (
            <NavLink key={path} to={path} end aria-label={path === '/notifications' ? bellLabel : undefined}>
              <Icon aria-hidden="true" /> <span>{label}</span>
              {path === '/notifications' && !!unread && <span className="notification-dot" aria-hidden="true" />}
            </NavLink>
          ))}
        </nav>
        <button className="account-trigger" data-active={administrator && adminRoute} type="button" aria-label={roleLabel + ' account'} aria-haspopup="dialog" aria-expanded={accountOpen} onClick={() => setAccountOpen(true)}>
          <span className="account-avatar" aria-hidden="true">{initials}</span>
          <ChevronDown aria-hidden="true" size={18} />
          <span className="account-text"><strong>{identity.displayName}</strong><small>{roleLabel}</small></span>
        </button>
      </header>
      <div className="workspace-content" ref={content}>
        {children}
        <WorkspaceFooter status={status} />
      </div>
      <Dialog open={accountOpen} title="Your account" onClose={() => setAccountOpen(false)}>
        <div className="dialog-body">
          <div className="account-identity">
            <span className="account-avatar"><UserRound aria-hidden="true" /></span>
            <div><strong>{identity.displayName}</strong><p className="muted">{roleLabel} · Signed in with Keycloak</p></div>
          </div>
          <label className="appearance">Appearance
            <select value={appearance} onChange={event => onAppearance(event.target.value)}>
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          {administrator && (
            <nav className="admin-links" aria-label="Administration">
              <strong>Administration</strong>
              <NavLink to="/admin/users" onClick={() => setAccountOpen(false)} end><UsersRound aria-hidden="true" /> <span>Users &amp; roles</span></NavLink>
              <NavLink to="/admin/rooms" onClick={() => setAccountOpen(false)}><DoorOpen aria-hidden="true" /> <span>Rooms</span></NavLink>
              <NavLink to="/admin/bookings" onClick={() => setAccountOpen(false)} end><CalendarCheck aria-hidden="true" /> <span>Bookings</span></NavLink>
              {canReadReports(identity) && <NavLink to="/admin/reports" onClick={() => setAccountOpen(false)} end>
                <ChartColumn aria-hidden="true" /> <span>Room reports</span>
              </NavLink>}
              <NavLink to="/admin/audit" onClick={() => setAccountOpen(false)} end><ClipboardList aria-hidden="true" /> <span>Audit</span></NavLink>
            </nav>
          )}
          <div className="employee-id">
            <span>Employee ID</span>
            <code>{identity.employeeId}</code>
          </div>
        </div>
        <div className="dialog-actions">
          <button className="quiet" type="button" onClick={() => setAccountOpen(false)}>Close</button>
          <form action="/api/auth/logout" method="post" onSubmit={clearReturnPath}>
            <button className="primary" type="submit">Sign out</button>
          </form>
        </div>
      </Dialog>
    </div>
  )
}
