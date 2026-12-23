import { ArrowLeft, ChevronLeft, ChevronRight, Plus, RefreshCw, Search, ShieldAlert, ShieldX, UsersRound } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { AdminUserDialog, userDisplayName } from './AdminUserDialog'
import { useAdminDirectory } from './useAdminDirectory'
import type { DirectoryDetail, DirectoryRole, DirectoryStatus, DirectoryUser, UserAction, UserRestriction } from './adminApi'

const restrictionText: Record<UserRestriction, string> = {
  SELF_PROTECTED: 'Your own account is protected. An identity operator handles changes to your access or profile.',
  PROTECTED_ACCOUNT: 'This account requires an identity operator.',
  CHANGE_IN_PROGRESS: 'Access changes are awaiting reconciliation. Account actions are temporarily unavailable.',
  EMAIL_COOLDOWN: 'A previous credential email may still be valid. Wait for the link to expire or contact identity support if its outcome is uncertain.',
  SETUP_PENDING: 'Setup remains pending until the employee completes the credential actions and signs in successfully.',
  EMAIL_VERIFICATION_PENDING: 'The employee must verify the work email and sign in before reset or promotion is available.',
  LAST_ADMIN: 'Another eligible administrator must sign in successfully before this administrator can lose access.',
}

function AccessDenied({ onRetry }: { onRetry?: () => void }) {
  return (
    <main>
      <section className="hero" aria-labelledby="admin-title">
        <div className="hero-content"><h1 id="admin-title">Access denied</h1></div>
      </section>
      <div className="dashboard-body">
        <section className="admin-access-panel" aria-labelledby="admin-access-title">
          <span className="room-icon"><ShieldX aria-hidden="true" /></span>
          <h2 id="admin-access-title">Administration is restricted</h2>
          <p>You need administrator access to manage user accounts.</p>
          <div className="section-actions">
            <Link className="quiet action-link" to="/dashboard">Return to workspace</Link>
            {onRetry && <button className="quiet" type="button" onClick={onRetry}>Check access</button>}
          </div>
        </section>
      </div>
    </main>
  )
}

function UserAvatar({ user }: { user: DirectoryUser }) {
  const initials = [user.firstName, user.lastName].filter(Boolean).map(name => name!.trim()[0]).join('').slice(0, 2).toUpperCase()
  return <span className="admin-avatar" data-role={user.role} aria-hidden="true">{initials || user.username.slice(0, 2).toUpperCase()}</span>
}

function RoleChip({ role }: { role: DirectoryRole }) {
  return <span className="admin-chip" data-role={role}>{role === 'administrator' ? 'Administrator' : 'Employee'}</span>
}
function StatusChip({ enabled }: { enabled: boolean }) {
  return <span className="admin-chip admin-status-chip" data-state={enabled ? 'enabled' : 'disabled'}><span aria-hidden="true" />{enabled ? 'Enabled' : 'Disabled'}</span>
}

function AccountStatus({ user }: { user: DirectoryUser }) {
  return <div className="admin-status-stack"><StatusChip enabled={user.enabled} />
    {user.setupPending && <small>Setup pending</small>}
    {!user.emailVerified && <small>Email unverified</small>}
  </div>
}

function StatePanel({ title, message, failed = false, onRetry }: { title: string; message: string; failed?: boolean; onRetry?: () => void }) {
  return <div className="admin-empty" role={failed ? 'alert' : 'status'}>
    {failed ? <ShieldAlert aria-hidden="true" /> : <UsersRound aria-hidden="true" />}
    <h3>{title}</h3><p>{message}</p>
    {onRetry && <button className="quiet" type="button" onClick={onRetry}>Retry</button>}
  </div>
}

function UserDetails({ user, employeeId, locked, onOpen }: {
  user: DirectoryDetail; employeeId: string; locked: boolean; onOpen: (action: UserAction) => void
}) {
  const own = user.userId === employeeId
  const administrator = user.role === 'administrator'
  function action(intent: UserAction, label: string, destructive = false) {
    return <button type="button" className={destructive ? 'destructive' : 'quiet'} disabled={locked || own || !user.allowedActions.includes(intent)} onClick={() => onOpen(intent)}>{label}</button>
  }
  return <>
    <div className="admin-detail-heading">
      <UserAvatar user={user} />
      <div><h2>{userDisplayName(user)} {own && <small>(You)</small>}</h2><p>{user.username}</p></div>
      <div className="admin-detail-badges"><RoleChip role={user.role} /><AccountStatus user={user} /></div>
    </div>
    {user.restrictions.length > 0 && <div className="admin-restrictions" aria-label="Account safeguards">
      {user.restrictions.map(restriction => <p className="admin-notice" key={restriction}><ShieldAlert aria-hidden="true" />{restrictionText[restriction]}</p>)}
    </div>}
    <div className="admin-detail-grid">
      <section className="admin-detail-card" aria-labelledby="admin-profile-title">
        <h3 id="admin-profile-title">Profile</h3>
        <dl className="admin-info">
          <dt>First name</dt><dd>{user.firstName || 'Not set'}</dd>
          <dt>Last name</dt><dd>{user.lastName || 'Not set'}</dd>
          <dt>Username</dt><dd>{user.username}</dd>
          <dt>Work email</dt><dd>{user.email || 'Not set'}</dd>
          <dt>Email status</dt><dd>{user.emailVerified ? 'Verified' : 'Unverified'}</dd>
          <dt>Account ID</dt><dd className="admin-account-id">{user.userId}</dd>
        </dl>
        <div className="section-actions">{action('editName', 'Edit name')}{action('changeEmail', 'Change email')}</div>
        {(own || administrator) && <p className="muted">Administrator profile changes are handled by identity support.</p>}
        <div className="admin-action-row"><h3>Reservations</h3><dl className="admin-info"><dt>Upcoming reservations</dt><dd>{user.futureBookingCount}</dd></dl>
          <p>Booking and personal notification history are retained when access is disabled. Existing future reservations remain occupied.</p></div>
      </section>
      <section className="admin-detail-card" aria-labelledby="admin-security-title">
        <h3 id="admin-security-title">Access &amp; security</h3>
        <div className="admin-action-row"><strong>Account status</strong><p>{user.enabled ? 'Disabling ends access and active sessions.' : 'Enabling lets this user sign in again.'}</p>
          {user.enabled ? action('disable', 'Disable account', true) : action('enable', 'Enable account')}</div>
        <div className="admin-action-row"><strong>Application role</strong><p>{administrator ? 'Administrator access includes employee booking tools.' : 'Promotion requires a verified email and a completed sign-in.'}</p>
          {administrator ? action('demote', 'Demote to employee', true) : action('promote', 'Promote to administrator')}</div>
        <div className="admin-action-row"><strong>Password and setup</strong><p>{administrator ? 'Administrator credential recovery is handled by identity support.' : !user.enabled ? 'Enable the employee account before requesting a setup or reset email.' : 'Keycloak sends a time-limited action email to the account address.'}</p>
          {user.setupPending ? action('resendSetup', 'Resend setup email') : action('sendReset', 'Send reset email')}</div>
      </section>
    </div>
  </>
}

function AdminDirectory({ employeeId, active, onSessionExpired, onPermissionDenied }: {
  employeeId: string; active: boolean; onSessionExpired: () => void; onPermissionDenied: () => void
}) {
  const directory = useAdminDirectory(active, onSessionExpired, onPermissionDenied)
  const { list, detail, selectedId, filters, work, confirmation } = directory
  const listHeading = useRef<HTMLHeadingElement>(null)
  const detailHeading = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!active) return
    if (selectedId && detail.status === 'ready') detailHeading.current?.focus()
    if (!selectedId && list.status === 'ready' && returnFocus.current) {
      const opener = document.getElementById(`admin-details-${returnFocus.current}`)
      if (opener instanceof HTMLElement) opener.focus()
      else listHeading.current?.focus()
      returnFocus.current = null
    }
  }, [active, selectedId, detail.status, list.status])

  if (!active) return null
  if (directory.forbidden) return <AccessDenied onRetry={directory.retryAccess} />
  const locked = !!work
  const hasFilters = !!(filters.q.trim() || filters.role || filters.status)
  const result = list.status === 'ready' ? list.value : null
  const operationVisible = work && (!confirmation || work.stage !== 'submitting')
  return (
    <main>
      {!selectedId && <section className="hero admin-hero" aria-labelledby="admin-title">
        <div className="hero-content"><h1 id="admin-title">Users <em>&amp; roles</em></h1><p>Manage your team's accounts and access.</p></div>
        <button className="primary action-link" type="button" disabled={locked || !result} onClick={() => directory.open('create')}><Plus aria-hidden="true" />Add user</button>
      </section>}
      <div className="admin-directory-body">
        {operationVisible && <section className="admin-operation-notice" aria-label="Administration operation">
          <div role="status"><h3>{work.stage === 'needs_review' ? 'Change requires review' : work.stage === 'pending' || work.stage === 'submitting' ? 'Change pending' : 'Change outcome unconfirmed'}</h3>
            <strong>{work.label}</strong>
            <p>{work.stage === 'needs_review' ? 'Contact identity support with this operation reference. Further changes are paused until the outcome is resolved.'
              : work.notFound ? 'The operation has not been found. You can retry the same request safely with its original reference.'
                : 'Check the operation status before starting another change.'}</p>
            <code>{work.id}</code>
          </div>
          <div className="section-actions">
            <button className="quiet" type="button" disabled={work.stage === 'submitting' || directory.checkingOperation} onClick={directory.checkOperation}>{directory.checkingOperation ? 'Checking…' : 'Check status'}</button>
            {work.notFound && work.stage === 'unknown' && <button className="quiet" type="button" onClick={directory.retryOperation}>Retry same request</button>}
          </div>
        </section>}
        {selectedId ? <section aria-labelledby="admin-detail-title">
          <button className="quiet action-link admin-back" type="button" ref={detailHeading} onClick={() => directory.select(null)}><ArrowLeft aria-hidden="true" />Users directory</button>
          <h2 id="admin-detail-title" className="sr-only">User details</h2>
          {detail.status === 'loading' ? <StatePanel title="Loading user details…" message="Checking the current account and allowed actions." />
            : detail.status === 'failed' ? <StatePanel title="User details unavailable" message={detail.message} failed onRetry={directory.refresh} />
              : <UserDetails user={detail.value} employeeId={employeeId} locked={locked} onOpen={action => directory.open(action, detail.value)} />}
        </section> : <section aria-labelledby="directory-title">
          <div className="section-heading admin-directory-heading">
            <h2 id="directory-title" tabIndex={-1} ref={listHeading}>Directory</h2>
            <div className="section-actions"><span className="muted" aria-live="polite">{result ? `${result.total} ${result.total === 1 ? 'user' : 'users'}` : ''}</span>
              <button className="quiet icon-button" type="button" aria-label="Refresh directory" onClick={directory.refresh} disabled={list.status === 'loading'}><RefreshCw aria-hidden="true" /></button></div>
          </div>
          <div className="admin-directory-card">
            <div className="admin-filters">
              <label className="admin-search">Search users<span className="admin-search-field"><Search aria-hidden="true" /><input type="search" autoComplete="off" placeholder="Name, username or email" maxLength={100} value={filters.q} onChange={event => directory.changeFilters({ q: event.target.value })} /></span></label>
              <label>Role<select value={filters.role} onChange={event => directory.changeFilters({ role: event.target.value as DirectoryRole | '' })}><option value="">All roles</option><option value="employee">Employee</option><option value="administrator">Administrator</option></select></label>
              <label>Status<select value={filters.status} onChange={event => directory.changeFilters({ status: event.target.value as DirectoryStatus | '' })}><option value="">All statuses</option><option value="enabled">Enabled</option><option value="disabled">Disabled</option></select></label>
            </div>
            {list.status === 'loading' ? <StatePanel title="Loading users…" message="The directory is being retrieved from Keycloak." />
              : list.status === 'failed' ? <StatePanel title="Directory unavailable" message={list.message} failed onRetry={directory.refresh} />
                : result && (result.items.length === 0 ? <div className="admin-empty"><UsersRound aria-hidden="true" /><h3>{hasFilters ? 'No matching users' : 'No users found'}</h3><p>{hasFilters ? 'Try another search or clear your filters.' : 'Add an employee to get started.'}</p>
                  {hasFilters && <button type="button" className="quiet" onClick={() => directory.changeFilters({ q: '', role: '', status: '' })}>Clear filters</button>}</div>
                  : <table className="admin-table" aria-label="User directory" role="table">
                    <thead role="rowgroup"><tr role="row"><th scope="col">User</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
                    <tbody role="rowgroup">{result.items.map(user => <tr key={user.userId} role="row">
                      <td role="cell"><div className="admin-identity"><UserAvatar user={user} /><div><strong>{userDisplayName(user)} {user.userId === employeeId && <small>(You)</small>}</strong><span>{user.email || user.username}</span>{user.email && <span className="admin-username">{user.username}</span>}</div></div></td>
                      <td role="cell"><span className="admin-mobile-label" aria-hidden="true">Role</span><RoleChip role={user.role} /></td>
                      <td role="cell"><span className="admin-mobile-label" aria-hidden="true">Status</span><AccountStatus user={user} /></td>
                      <td role="cell"><button className="quiet admin-row-action" type="button" id={`admin-details-${user.userId}`} aria-label={`View ${user.username}`} onClick={() => { returnFocus.current = user.userId; directory.select(user.userId) }}>Details</button></td>
                    </tr>)}</tbody>
                  </table>)}
            {result && <div className="admin-pagination"><span aria-live="polite">{result.total ? `${(result.page - 1) * result.pageSize + 1}–${(result.page - 1) * result.pageSize + result.items.length} of ${result.total}` : '0 users'}</span>
              <div><button className="quiet icon-button" type="button" aria-label="Previous page" disabled={result.page === 1} onClick={() => directory.setPage(result.page - 1)}><ChevronLeft aria-hidden="true" /></button>
                <button className="quiet icon-button" type="button" aria-label="Next page" disabled={result.page * result.pageSize >= result.total} onClick={() => directory.setPage(result.page + 1)}><ChevronRight aria-hidden="true" /></button></div></div>}
          </div>
        </section>}
      </div>
      {confirmation && <AdminUserDialog key={`${confirmation.intent}-${confirmation.user?.userId ?? 'new'}`} intent={confirmation.intent} user={confirmation.user}
        busy={work?.stage === 'submitting'} error={confirmation.error} blocked={confirmation.stale} onClose={directory.close} onReload={directory.reloadConfirmation}
        onSubmit={directory.submit} fallbackFocusRef={selectedId ? detailHeading : listHeading} />}
    </main>
  )
}

export function AdminUsers({ allowed, employeeId, visible, active, onSessionExpired, onPermissionDenied }: {
  allowed: boolean; employeeId: string; visible: boolean; active: boolean; onSessionExpired: () => void; onPermissionDenied: () => void
}) {
  if (!allowed) return visible && active ? <AccessDenied /> : null
  return <AdminDirectory employeeId={employeeId} active={active} onSessionExpired={onSessionExpired} onPermissionDenied={onPermissionDenied} />
}
