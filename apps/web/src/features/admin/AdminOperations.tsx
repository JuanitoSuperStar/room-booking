import { Fragment, useEffect, useRef, useState } from 'react'
import { useMatch } from 'react-router-dom'
import { Dialog } from '../../shared/ui/Dialog'
import { useToast } from '../../shared/ui/Toast'
import { listRooms, request, RoomAdminError } from '../rooms-admin/roomAdminApi'
import { AdminApiError, listUsers } from './adminApi'

type Booking = {
  id: string; employeeId: string; roomId: string; roomName: string; roomLocation: string | null
  date: string; startTime: string; endTime: string; durationMinutes: number
  status: string; version: number; canceledAt: string | null; allowedActions: string[]
}
type Event = {
  id: string; area: string; action: string; actorId: string | null; targetId: string | null; targetKind: string
  outcome: string; reason: string | null; createdAt: string; summary: Record<string, unknown>
}
type Page = { items: (Booking | Event)[]; page: number; pageSize: number; total: number }
type Props = {
  allowed: boolean; active: boolean; onPermissionDenied: () => void; onSessionExpired: () => void; onChanged: () => void
}
type Pending = { booking: Booking; key: string; reason: string }
const labels = { employeeId: 'Employee ID', roomId: 'Room', actorId: 'Actor ID', targetId: 'Target ID',
  area: 'Area', action: 'Action', outcome: 'Outcome', status: 'Status', from: 'From', to: 'To' }
const choices: Record<string, string[]> = {
  area: ['user', 'room', 'schedule', 'booking'],
  outcome: ['intent', 'denied', 'completed', 'partial', 'failure', 'recovery', 'redacted'],
  status: ['upcoming', 'in_progress', 'completed', 'canceled'],
}
const label = (value: string) => value.replaceAll('_', ' ')
const localTime = (value: string) => new Date(value).toLocaleString('en-US', { timeZone: 'America/La_Paz' })
const interval = (item: Booking) => item.date + ' · ' + item.startTime + '–' + item.endTime

function Filters({ audit, applied, onApply, onAccess }: {
  applied: boolean
  audit: boolean; onApply: (filters: Record<string, string>) => void; onAccess: (err: unknown) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [employees, setEmployees] = useState<{ id: string; name: string }[]>([])
  const [rooms, setRooms] = useState<{ id: string; name: string }[]>([])
  const [search, setSearch] = useState('')
  const [employeeId, setEmployee] = useState('')
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => {
    if (audit) return
    const controller = new AbortController()
    async function load() {
      const options = []
      for (let page = 1; ; page++) {
        const result = await listRooms({ page, q: '', location: '', minCapacity: '', status: '', amenities: [] }, controller.signal)
        options.push(...result.items)
        if (options.length >= result.total) break
      }
      if (!controller.signal.aborted) setRooms(options)
    }
    load().catch(err => {
      if (!controller.signal.aborted) {
        onAccess(err)
        setError('Room directory unavailable. You can still filter by room ID.')
      }
    })
    return () => { controller.abort(); pending.current?.abort() }
  }, [audit])
  function clearEmployee() {
    pending.current?.abort()
    setEmployee('')
    setEmployees([])
    setError('')
  }

  async function findEmployee() {
    clearEmployee()
    const controller = new AbortController()
    pending.current = controller
    try {
      const result = await listUsers({ q: search, page: 1, pageSize: 20 }, controller.signal)
      if (controller.signal.aborted) return
      setEmployees(result.items.map(user => ({ id: user.userId,
        name: [user.firstName, user.lastName].filter(Boolean).join(' ') || user.userId })))
      if (!result.items.length) setError('No matching employees.')
    } catch (err) {
      if (!controller.signal.aborted) { onAccess(err); setError('Employee search unavailable. Try again.') }
    }
  }
  const fields = audit ? ['area', 'action', 'actorId', 'targetId', 'outcome'] : ['roomId', 'status']
  return <>
    <button className="quiet operations-toggle" type="button" aria-expanded={expanded} aria-controls="operations-filters"
      onClick={() => setExpanded(!expanded)}>Filters{applied && ' · Active'}</button>
    <form id="operations-filters" className="admin-filters operations-filters" data-expanded={expanded} onSubmit={event => {
      event.preventDefault()
      const entries = Array.from(new FormData(event.currentTarget).entries())
      const filters = Object.fromEntries(entries.map(([key, value]) => [key, String(value).trim()]).filter(([, value]) => value))
      if (filters.from && filters.to && filters.from > filters.to) { setError('Choose an end date on or after the start date.'); return }
      setError('')
      onApply(filters)
    }} onReset={() => {
      pending.current?.abort()
      setEmployee(''); setSearch(''); setEmployees([]); setError(''); onApply({})
    }}>
      {!audit && <>
        <label>Find employee<input value={search} onChange={event => {
          clearEmployee()
          setSearch(event.target.value)
        }} onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          if (search.trim()) void findEmployee()
        }} /></label>
        <button type="button" className="quiet" disabled={!search.trim()} onClick={findEmployee}>Search employees</button>
        <label>Employee ID<input name="employeeId" value={employeeId} onChange={event => setEmployee(event.target.value)} /></label>
        {!!employees.length && <label>Matching employees<select value={employeeId} onChange={event => setEmployee(event.target.value)}>
          <option value="">Choose an employee</option>
          {employees.map(user => <option key={user.id} value={user.id}>{user.name} · {user.id}</option>)}
        </select></label>}
      </>}
      {[...fields, 'from', 'to'].map(field => <label key={field}>{labels[field as keyof typeof labels]}
        {choices[field] ? <select name={field}><option value="">All</option>
          {choices[field].map(value => <option value={value} key={value}>{label(value)}</option>)}
        </select> : <input name={field} type={field === 'from' || field === 'to' ? 'date' : 'text'}
          list={field === 'roomId' ? 'admin-booking-rooms' : undefined} />}
      </label>)}
      <datalist id="admin-booking-rooms">{rooms.map(room => <option value={room.id} key={room.id}>{room.name}</option>)}</datalist>
      <div className="section-actions"><button className="primary">Apply filters</button>
        <button type="reset" className="quiet">Clear filters</button></div>
      {error && <p role="alert">{error}</p>}
    </form>
  </>
}

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const summaryLabels: Record<string, string> = {
  nameChanged: 'Room name changed',
  locationChanged: 'Location changed',
  amenitiesChanged: 'Amenities changed',
  beforeActive: 'Previously active',
  afterActive: 'Active after change',
  beforeCapacity: 'Previous capacity',
  afterCapacity: 'New capacity',
  affectedCount: 'Affected reservations',
}

function SummaryValue({ value }: { value: unknown }) {
  if (Array.isArray(value)) return <ul>{value.map(day => <li key={day.weekday}>
    {weekdays[day.weekday - 1]} · {day.windows.map((window: { startTime: string; endTime: string }) =>
      window.startTime + '–' + window.endTime).join(' · ') || 'Closed'}
  </li>)}</ul>
  if (value === null) return <span>Not set</span>
  if (typeof value === 'boolean') return <span>{value ? 'Yes' : 'No'}</span>
  return <span>{String(value)}</span>
}

function Details({ item }: { item: Booking | Event }) {
  const fields = 'employeeId' in item
    ? { Booking: item.id, Employee: item.employeeId, Room: item.roomName, Location: item.roomLocation ?? 'Not set',
      Interval: interval(item), Duration: item.durationMinutes + ' minutes', Status: label(item.status),
      Version: item.version, ...(item.canceledAt ? { Canceled: localTime(item.canceledAt) } : {}) }
    : { Event: item.id, Area: item.area, Action: label(item.action), Actor: item.actorId ?? 'System',
      Target: item.targetKind + ' · ' + (item.targetId ?? 'Not assigned'), Outcome: item.outcome, Time: localTime(item.createdAt),
      ...(item.reason ? { Reason: item.reason } : {}) }
  return <>
    <dl className="admin-info">{Object.entries(fields).map(([name, value]) =>
      <Fragment key={name}><dt>{name}</dt><dd>{value}</dd></Fragment>)}</dl>
    {'summary' in item && <section className="operation-summary"><h3>Summary</h3>
      {Object.entries(item.summary ?? {}).map(([field, value]) => <div key={field}>
        <strong>{summaryLabels[field] ?? field.replace(/([A-Z])/g, ' $1')}</strong> <SummaryValue value={value} />
      </div>)}
    </section>}
  </>
}

function Operations({ audit, active, onPermissionDenied, onSessionExpired, onChanged }: Props & { audit: boolean }) {
  const notify = useToast()
  const [filters, setFilters] = useState<Record<string, string>>({})
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<Page>()
  const [selected, setSelected] = useState<Booking | Event>()
  const [reason, setReason] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [pending, setPending] = useState<Pending>()
  const [error, setError] = useState('')
  const [dialogError, setDialogError] = useState('')
  const [denied, setDenied] = useState(false)
  const list = useRef<AbortController | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [stale, setStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const detail = useRef<AbortController | null>(null)
  const save = useRef<AbortController | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const root = '/api/admin/' + (audit ? 'audit' : 'bookings')
  function refresh() {
    setError('')
    setResult(undefined)
    setRevision(value => value + 1)
  }
  function close() {
    detail.current?.abort()
    setDetailLoading(false)
    setSelected(undefined)
    setReason('')
    setConfirming(false)
    setStale(false)
    setDialogError('')
  }
  function access(err: unknown) {
    if (!(err instanceof RoomAdminError || err instanceof AdminApiError) || err.status !== 401 && err.code !== 'ADMIN_REQUIRED') return
    list.current?.abort()
    save.current?.abort()
    save.current = null
    setBusy(false)
    close()
    setFilters({})
    setPage(1)
    setResult(undefined)
    setPending(undefined)
    setDenied(true)
    if (err.status === 401) onSessionExpired()
    else onPermissionDenied()
  }
  useEffect(() => () => { save.current?.abort(); detail.current?.abort() }, [])
  useEffect(() => {
    if (!active || denied) return
    const controller = new AbortController()
    list.current = controller
    setError('')
    setResult(undefined)
    const query = new URLSearchParams({ ...filters, page: String(page), pageSize: '20' })
    request(root + '?' + query, 200, controller.signal).then(value => {
      if (controller.signal.aborted) return
      const data = value as Page
      if (!Array.isArray(data?.items) || !Number.isSafeInteger(data.total) || data.total < 0 || data.page !== page || data.pageSize !== 20)
        throw new RoomAdminError(0, 'INVALID_RESPONSE')
      const lastPage = Math.max(1, Math.ceil(data.total / 20))
      if (page > lastPage) setPage(lastPage)
      else setResult(data)
    }).catch(err => {
      if (controller.signal.aborted) return
      access(err)
      setError(err.message)
    })
    return () => controller.abort()
  }, [active, denied, filters, page, revision, root])
  async function open(item: Booking | Event) {
    setSelected(item)
    setDialogError('')
    if (!('employeeId' in item)) return
    setDetailLoading(true)
    setStale(true)
    detail.current?.abort()
    const controller = new AbortController()
    detail.current = controller
    try {
      const booking = await request(root + '/' + encodeURIComponent(item.id), 200, controller.signal) as Booking
      if (controller.signal.aborted) return
      if (booking?.id !== item.id || booking.employeeId !== item.employeeId || !Array.isArray(booking.allowedActions)) throw new RoomAdminError(0, 'INVALID_RESPONSE')
      setSelected(booking)
      setStale(false)
    } catch (err) {
      if (!controller.signal.aborted) {
        access(err)
        setDialogError(err instanceof RoomAdminError ? err.message : 'Unable to load booking.')
      }
    } finally {
      if (!controller.signal.aborted) setDetailLoading(false)
    }
  }
  async function cancel(booking: Booking) {
    if (save.current || !active) return
    if (stale || !booking.allowedActions.includes('cancel')) return
    const operation = pending ?? { key: crypto.randomUUID(), booking, reason: reason.trim() }
    const controller = new AbortController()
    save.current = controller
    setPending(operation)
    setBusy(true)
    setDialogError('')
    try {
      const value = await request(root + '/' + encodeURIComponent(booking.id) + '/cancel', 200, controller.signal, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operation.key },
        body: JSON.stringify({ version: operation.booking.version, reason: operation.reason }),
      }) as Booking
      if (controller.signal.aborted) return
      if (value?.id !== booking.id || value.status !== 'canceled' || value.version !== booking.version + 1)
        throw new RoomAdminError(0, 'INVALID_RESPONSE')
      setPending(undefined)
      close()
      refresh()
      onChanged()
      notify({ tone: 'success', message: 'Booking canceled. The employee has been notified.' })
    } catch (err) {
      if (controller.signal.aborted) return
      access(err)
      if (!(err instanceof RoomAdminError) || !err.status || err.status >= 500) {
        setDialogError('Outcome unconfirmed. Retry with the original reference.')
      } else {
        setPending(undefined)
        setConfirming(false)
        setStale(err.status === 409 || err.status === 404)
        setDialogError(err.message)
        refresh()
      }
    } finally {
      save.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  if (!active) return null
  if (denied) return <main><section className="admin-access-panel"><h2 role="alert">Administration is restricted</h2>
    <button className="quiet" onClick={() => { setDenied(false); refresh() }}>Check access</button></section></main>
  const booking = selected && 'employeeId' in selected ? selected : null
  return <main>
    <section className="hero admin-hero"><div className="hero-content">
      <h1>{audit ? 'Audit' : 'Room'} <em>{audit ? 'history' : 'bookings'}</em></h1>
      <p>Bolivia time · UTC−4</p>
    </div></section>
    <div className="admin-directory-body">
      <section className="admin-directory-card">
        <div className="section-heading operations-heading">
          <h2 ref={heading} tabIndex={-1}>{audit ? 'Administrative events' : 'Booking overview'}</h2>
          <button className="quiet" onClick={refresh}>Refresh</button>
        </div>
        <Filters audit={audit} applied={Object.keys(filters).length > 0} onAccess={access} onApply={values => { setFilters(values); setPage(1); refresh() }} />
        {error && <div className="message failure"><p role="alert">{error}</p><button className="quiet" onClick={refresh}>Retry</button></div>}
        {!error && !result && <p role="status" className="message">Loading…</p>}
        {result && <>
          {!result.items.length && <p className="message" role="status">No matching {audit ? 'events' : 'bookings'}.</p>}
          <ul className="operations-list">{result.items.map(item => <li key={item.id}>
            {'employeeId' in item ? <>
              <div><strong>{item.roomName}</strong><span>{interval(item)}</span></div>
              <div><span>Employee</span><span>{item.employeeId}</span></div>
              <span className="history-status" data-status={item.status}>{label(item.status)}</span>
            </> : <>
              <div><strong>{item.area} · {label(item.action)}</strong><span>{localTime(item.createdAt)}</span></div>
              <div><span>{item.targetKind}</span><span>{item.targetId ?? 'Not assigned'}</span></div>
              <span className="admin-chip">{item.outcome}</span>
            </>}
            <button className="quiet" aria-label={'Details for ' + item.id} onClick={() => void open(item)}>Details</button>
          </li>)}</ul>
          <div className="admin-pagination"><span aria-live="polite">Page {page} · {result.total} results</span>
            <div className="section-actions">
              <button className="quiet" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous page</button>
              <button className="quiet" disabled={page * 20 >= result.total} onClick={() => setPage(page + 1)}>Next page</button>
            </div>
          </div>
        </>}
      </section>
    </div>
    {selected && <Dialog open title={confirming ? 'Cancel on behalf of employee?' : audit ? 'Audit event' : 'Booking details'}
      onClose={close} closeDisabled={!!pending} fallbackFocusRef={heading}>
      <div className="dialog-body">
        <Details item={selected} />
        {detailLoading && <p role="status">Checking booking…</p>}
        {dialogError && <p role="alert" className="admin-dialog-error">{dialogError}</p>}
        {booking && confirming && <div className="admin-form">
          <label>Reason<textarea value={reason} maxLength={200} disabled={!!pending} onChange={e => setReason(e.target.value)} /></label>
          <p>Use 5–200 characters without private information. The employee will receive a cancellation notification.</p>
          {pending && <code>{pending.key}</code>}
        </div>}
      </div>
      {booking && <div className="dialog-actions">
        {stale && <button className="quiet" disabled={detailLoading} onClick={() => void open(booking)}>Reload booking</button>}
        {confirming ? <>
          <button className="quiet" disabled={!!pending} onClick={() => setConfirming(false)}>Keep booking</button>
          <button className="destructive" disabled={busy || stale || reason.trim().length < 5} onClick={() => void cancel(booking)}>
            {busy ? 'Saving…' : pending ? 'Retry same request' : 'Confirm cancellation'}
          </button>
        </> : booking.allowedActions.includes('cancel') && <button className="destructive" disabled={stale}
          onClick={() => setConfirming(true)}>Cancel booking</button>}
      </div>}
    </Dialog>}
  </main>
}

export function AdminOperations(props: Props) {
  const bookings = !!useMatch('/admin/bookings')
  const audit = !!useMatch('/admin/audit')
  if (!props.allowed) return props.active && (bookings || audit) ? <main><h1>Access denied</h1></main> : null
  return <>
    <Operations {...props} audit={false} active={props.active && bookings} />
    <Operations {...props} audit active={props.active && audit} />
  </>
}
