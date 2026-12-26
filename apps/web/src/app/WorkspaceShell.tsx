import { ClipboardList, Bell, CalendarCheck, CalendarDays, Clock3, DoorOpen, LayoutDashboard, Mountain, UserRound, UsersRound } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation, useMatch } from 'react-router-dom'
import { Dialog } from '../shared/ui/Dialog'
import { useNotifications } from '../features/notifications/NotificationsProvider'
import { clearReturnPath } from './returnPath'
import { isAdministrator, type WorkspaceIdentity } from './session'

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

export function WorkspaceShell({ identity, status, children }: {
  identity: WorkspaceIdentity
  status: ApiStatus
  children: ReactNode
}) {
  const location = useLocation()
  const administrator = isAdministrator(identity)
  const usersRoute = !!useMatch('/admin/users')
  const scheduleRoute = !!useMatch('/admin/rooms/:roomId/schedule')
  const roomsRoute = !!useMatch('/admin/rooms') || scheduleRoute
  const bookingsRoute = !!useMatch('/admin/bookings')
  const auditRoute = !!useMatch('/admin/audit')
  const adminRoute = usersRoute || roomsRoute || bookingsRoute || auditRoute
  const roleLabel = administrator ? 'Administrator' : 'Employee'
  const destination = adminRoute
    ? administrator ? bookingsRoute ? 'Bookings' : auditRoute ? 'Audit' : scheduleRoute ? 'Room schedules' : roomsRoute ? 'Rooms' : 'Users & roles' : 'Access denied'
    : destinations.find(item => item.path === location.pathname)?.label ?? 'Dashboard'
  const [accountOpen, setAccountOpen] = useState(false)
  const { inbox, loading, failed } = useNotifications()
  const unread = !loading && !failed ? inbox?.unreadCount : undefined
  const bellLabel = unread === undefined ? 'Open notifications, unread count unavailable'
    : `Open notifications, ${unread} unread`

  return (
    <div className="workspace-shell">
      <aside className="workspace-sidebar">
        <Brand />
        <nav className="workspace-nav" aria-label="Main navigation">
          {destinations.map(({ path, label, Icon }) => (
            <NavLink key={path} to={path} end>
              <Icon aria-hidden="true" /> <span>{label}</span>
              {path === '/notifications' && !!unread && <span className="notification-count" aria-hidden="true">{unread}</span>}
            </NavLink>
          ))}
          {administrator && (
            <>
              <p className="workspace-nav-heading">Administration</p>
              <NavLink to="/admin/users" end><UsersRound aria-hidden="true" /> <span>Users &amp; roles</span></NavLink>
              <NavLink to="/admin/rooms"><DoorOpen aria-hidden="true" /> <span>Rooms</span></NavLink>
              <NavLink to="/admin/bookings" end><CalendarCheck aria-hidden="true" /> <span>Bookings</span></NavLink>
              <NavLink to="/admin/audit" end><ClipboardList aria-hidden="true" /> <span>Audit</span></NavLink>
            </>
          )}
        </nav>
        <button className="account-trigger" type="button" aria-label={roleLabel + ' account'} aria-haspopup="dialog" aria-expanded={accountOpen} onClick={() => setAccountOpen(true)}>
          <span className="account-avatar"><UserRound aria-hidden="true" /></span>
          <span className="account-text"><strong>{identity.displayName}</strong><small>{roleLabel}</small></span>
        </button>
      </aside>
      <div className="workspace-content">
        <header className="workspace-top">
          <span>{adminRoute && administrator ? 'Administration' : 'Workspace'} <span aria-hidden="true">/</span> {destination}</span>
          <Link className="notification-bell quiet" to="/notifications" aria-label={bellLabel} aria-current={location.pathname === '/notifications' ? 'page' : undefined}>
            <Bell aria-hidden="true" />
            {!!unread && <span className="notification-count" aria-hidden="true">{unread}</span>}
          </Link>
        </header>
        {children}
        <WorkspaceFooter status={status} />
      </div>
      <Dialog open={accountOpen} title="Your account" onClose={() => setAccountOpen(false)}>
        <div className="dialog-body">
          <div className="account-identity">
            <span className="account-avatar"><UserRound aria-hidden="true" /></span>
            <div><strong>{identity.displayName}</strong><p className="muted">{roleLabel} · Signed in with Keycloak</p></div>
          </div>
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
