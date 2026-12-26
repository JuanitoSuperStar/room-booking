import { ArrowLeft, ChevronLeft, ChevronRight, DoorOpen, Plus, RefreshCw, Search, ShieldAlert, ShieldX } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useMatch } from 'react-router-dom'
import { RoomSchedule } from './RoomSchedule'
import { useToast } from '../../shared/ui/Toast'
import { AmenityFields, RoomDialog, type RoomIntent } from './RoomDialog'
import { amenityLabel, executeRoomCommand, getRoom, listRooms, RoomAdminError, type Room, type RoomCommand, type RoomDetail, type RoomFilters, type RoomPage } from './roomAdminApi'

type Props = { allowed: boolean; visible: boolean; active: boolean; onSessionExpired: () => void; onPermissionDenied: () => void }
type Load<T> = { key: string; status: 'loading' } | { key: string; status: 'ready'; value: T } | { key: string; status: 'failed'; message: string }
type Confirmation = { intent: RoomIntent; room: RoomDetail | null; error?: string; stale?: boolean; impactRevision: number }
type Work = { key: string; command: RoomCommand; stage: 'submitting' | 'unknown'; label: string }
const initialFilters: RoomFilters = { q: '', location: '', minCapacity: '', amenities: [], status: '', page: 1 }
function failure(error: unknown) { return error instanceof RoomAdminError ? error : new RoomAdminError(0, 'NETWORK_ERROR') }
function label(command: RoomCommand, room: RoomDetail | null) {
  if (command.action === 'create') return `Create ${command.body.name}`
  return `${command.action === 'edit' ? 'Edit' : command.body.active ? 'Activate' : 'Deactivate'} ${room?.name ?? ''} · ${command.roomId}`
}
function AccessDenied({ onRetry }: { onRetry?: () => void }) {
  return <main><section className="hero"><div className="hero-content"><h1>Access denied</h1></div></section><div className="dashboard-body"><section className="admin-access-panel" aria-labelledby="rooms-access-title">
    <span className="room-icon"><ShieldX aria-hidden="true" /></span><h2 id="rooms-access-title">Administration is restricted</h2><p>You need administrator access to manage rooms.</p><div className="section-actions"><Link className="quiet action-link" to="/dashboard">Return to workspace</Link>{onRetry && <button type="button" className="quiet" onClick={onRetry}>Check access</button>}</div>
  </section></div></main>
}
function StatePanel({ title, message, failed = false, onRetry }: { title: string; message: string; failed?: boolean; onRetry?: () => void }) {
  return <div className="admin-empty" role={failed ? 'alert' : 'status'}>{failed ? <ShieldAlert aria-hidden="true" /> : <DoorOpen aria-hidden="true" />}<h3>{title}</h3><p>{message}</p>{onRetry && <button className="quiet" type="button" onClick={onRetry}>Retry</button>}</div>
}
function StatusChip({ active }: { active: boolean }) {
  return <span className="admin-chip admin-status-chip" data-state={active ? 'enabled' : 'disabled'}><span aria-hidden="true" />{active ? 'Active' : 'Inactive'}</span>
}
function AmenityTags({ room }: { room: Room }) {
  return room.amenities.length ? <div className="room-amenity-tags">{room.amenities.map(feature => <span className="admin-chip" key={feature}>{amenityLabel[feature]}</span>)}</div> : <span className="muted">None recorded</span>
}
function RoomDetails({ room, locked, onOpen }: { room: RoomDetail; locked: boolean; onOpen: (intent: RoomIntent) => void }) {
  return <><div className="admin-detail-heading"><span className="room-icon"><DoorOpen aria-hidden="true" /></span><div><h2>{room.name}</h2><p>{room.location ?? 'Location not set'}</p></div><div className="admin-detail-badges"><StatusChip active={room.active} /></div></div>
    {!room.active && <p className="admin-notice"><ShieldAlert aria-hidden="true" />This room is inactive. Existing reservations and history are retained.</p>}
    <div className="admin-detail-grid"><section className="admin-detail-card"><h3>Room profile</h3><dl className="admin-info"><dt>Room ID</dt><dd className="admin-account-id">{room.id}</dd><dt>Capacity</dt><dd>{room.capacity === null ? 'Not set' : `${room.capacity} people`}</dd><dt>Location</dt><dd>{room.location ?? 'Not set'}</dd><dt>Amenities</dt><dd><AmenityTags room={room} /></dd></dl><div className="section-actions"><button type="button" className="quiet" disabled={locked} onClick={() => onOpen('edit')}>Edit room</button></div></section>
      <section className="admin-detail-card"><h3>Reservation policy</h3><dl className="admin-info"><dt>Upcoming reservations</dt><dd>{room.futureBookingCount}</dd><dt>Office time</dt><dd>America/La_Paz (UTC−4)</dd><dt>Booking lengths</dt><dd>30, 60 or 90 min</dd></dl><div className="admin-action-row"><strong>Opening hours</strong>{locked ? <button className="quiet" disabled>Manage schedule</button> : <Link className="quiet action-link" to={`/admin/rooms/${encodeURIComponent(room.id)}/schedule`}>Manage schedule</Link>}</div><div className="admin-action-row"><strong>Room status</strong><p>{room.active ? 'Deactivating prevents new reservations and retains existing bookings.' : 'Activating allows new reservations during opening hours.'}</p><button type="button" className={room.active ? 'destructive' : 'primary'} disabled={locked} onClick={() => onOpen(room.active ? 'deactivate' : 'activate')}>{room.active ? 'Deactivate room' : 'Activate room'}</button></div></section></div>
  </>
}

function RoomDirectory({ active, onSessionExpired, onPermissionDenied }: Pick<Props, 'active' | 'onSessionExpired' | 'onPermissionDenied'>) {
  const notify = useToast()
  const [filters, setFilters] = useState(initialFilters)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [list, setList] = useState<Load<RoomPage>>({ key: '', status: 'loading' })
  const [detail, setDetail] = useState<Load<RoomDetail>>({ key: '', status: 'loading' })
  const [forbidden, setForbidden] = useState(false)
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [work, setWork] = useState<Work | null>(null)
  const workRef = useRef<Work | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const reloadRef = useRef<AbortController | null>(null)
  const [reloading, setReloading] = useState(false)
  const listHeading = useRef<HTMLHeadingElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef<string | null>(null)
  const updateWork = useCallback((value: Work | null) => { workRef.current = value; setWork(value) }, [])
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  const accessError = useCallback((error: RoomAdminError) => {
    if (error.status !== 401 && error.code !== 'ADMIN_REQUIRED') return false
    controllerRef.current?.abort(); controllerRef.current = null
    reloadRef.current?.abort(); reloadRef.current = null; setReloading(false)
    updateWork(null); setConfirmation(null); setSelectedId(null); setFilters(initialFilters)
    setList({ key: '', status: 'loading' }); setDetail({ key: '', status: 'loading' })
    if (error.status === 401) onSessionExpired()
    else { setForbidden(true); onPermissionDenied() }
    return true
  }, [onSessionExpired, onPermissionDenied, updateWork])
  useEffect(() => () => { controllerRef.current?.abort(); reloadRef.current?.abort() }, [])
  useEffect(() => {
    if (active) return
    reloadRef.current?.abort(); reloadRef.current = null; setReloading(false)
    setConfirmation(null); setList({ key: '', status: 'loading' }); setDetail({ key: '', status: 'loading' })
    if (controllerRef.current) {
      controllerRef.current.abort(); controllerRef.current = null
      const current = workRef.current
      if (current?.stage === 'submitting') updateWork({ ...current, stage: 'unknown' })
    }
  }, [active, updateWork])
  const listKey = JSON.stringify([filters, revision])
  const detailKey = `${selectedId ?? ''}:${revision}`
  useEffect(() => {
    if (!active || forbidden || selectedId) return
    const controller = new AbortController()
    setList({ key: listKey, status: 'loading' })
    void listRooms(filters, controller.signal).then(value => {
      if (controller.signal.aborted) return
      const lastPage = Math.max(1, Math.ceil(value.total / value.pageSize))
      if (filters.page > lastPage) { setFilters(current => ({ ...current, page: lastPage })); return }
      setList({ key: listKey, status: 'ready', value })
    }).catch(error => {
      if (controller.signal.aborted) return
      const err = failure(error)
      if (!accessError(err)) setList({ key: listKey, status: 'failed', message: err.message })
    })
    return () => controller.abort()
  }, [active, forbidden, selectedId, listKey, filters, accessError])
  useEffect(() => {
    if (!active || forbidden || !selectedId) return
    const controller = new AbortController()
    setDetail({ key: detailKey, status: 'loading' })
    void getRoom(selectedId, controller.signal).then(value => {
      if (!controller.signal.aborted) setDetail({ key: detailKey, status: 'ready', value })
    }).catch(error => {
      if (controller.signal.aborted) return
      const err = failure(error)
      if (!accessError(err)) setDetail({ key: detailKey, status: 'failed', message: err.message })
    })
    return () => controller.abort()
  }, [active, forbidden, selectedId, detailKey, accessError])
  const result = list.key === listKey && list.status === 'ready' ? list.value : null
  const currentRoom = detail.key === detailKey && detail.status === 'ready' ? detail.value : null
  useLayoutEffect(() => {
    if (!active) return
    if (selectedId && currentRoom) back.current?.focus()
    if (!selectedId && result && returnFocus.current) {
      const opener = document.getElementById(`room-details-${returnFocus.current}`)
      if (opener instanceof HTMLElement) opener.focus(); else listHeading.current?.focus()
      returnFocus.current = null
    }
  }, [active, selectedId, currentRoom, result])

  function changeFilters(patch: Partial<RoomFilters>) { setFilters(current => ({ ...current, ...patch, page: 1 })) }
  function open(intent: RoomIntent, room: RoomDetail | null = null) { if (!workRef.current) setConfirmation({ intent, room, impactRevision: 0 }) }
  async function reloadConfirmation() {
    if (!confirmation?.room || reloadRef.current || !active) return
    const controller = new AbortController()
    reloadRef.current = controller; setReloading(true)
    setConfirmation(current => current ? { ...current, stale: true } : null)
    try {
      const room = await getRoom(confirmation.room.id, controller.signal)
      if (controller.signal.aborted) return
      setDetail({ key: detailKey, status: 'ready', value: room })
      setConfirmation(current => current ? { ...current, room, stale: false, error: undefined, impactRevision: current.impactRevision + 1 } : null)
    } catch (error) {
      if (controller.signal.aborted) return
      const err = failure(error)
      if (!accessError(err)) setConfirmation(current => current ? { ...current, error: err.message, stale: true } : null)
    } finally {
      if (reloadRef.current === controller) reloadRef.current = null
      if (!controller.signal.aborted) setReloading(false)
    }
  }
  async function send(request: Work) {
    if (!active || controllerRef.current) return
    const controller = new AbortController(); controllerRef.current = controller
    updateWork({ ...request, stage: 'submitting' })
    setConfirmation(current => current ? { ...current, error: undefined } : null)
    try {
      const saved = await executeRoomCommand(request.command, request.key, controller.signal)
      if (controller.signal.aborted) return
      updateWork(null); setConfirmation(null); refresh()
      if (request.command.action === 'create') setSelectedId(saved.id)
      notify({ tone: 'success', message: request.command.action === 'create' ? 'Room created.' : request.command.action === 'edit' ? 'Room updated.' : request.command.body.active ? 'Room activated.' : 'Room deactivated. Existing reservations are retained.' })
    } catch (error) {
      if (controller.signal.aborted) return
      const err = failure(error)
      if (accessError(err)) return
      if (err.status === 0 || err.status >= 500) {
        updateWork({ ...request, stage: 'unknown' }); setConfirmation(null); refresh()
        notify({ tone: 'warning', message: 'The change could not be confirmed. Retry using the original reference.' }); return
      }
      updateWork(null)
      const stale = ['STALE_ROOM', 'ACTION_UNAVAILABLE', 'ROOM_NOT_FOUND'].includes(err.code)
      const impactChanged = err.code === 'IMPACT_CHANGED'
      if (stale) refresh()
      if (confirmation) setConfirmation(current => current ? { ...current, error: err.message, stale, impactRevision: current.impactRevision + (impactChanged ? 1 : 0) } : null)
      else { refresh(); notify({ tone: 'error', message: err.message }) }
    } finally { if (controllerRef.current === controller) controllerRef.current = null }
  }
  function submit(command: RoomCommand) {
    if (workRef.current) return
    const request: Work = { key: crypto.randomUUID(), command, stage: 'submitting', label: label(command, confirmation?.room ?? null) }
    void send(request)
  }
  if (!active) return null
  if (forbidden) return <AccessDenied onRetry={() => { setForbidden(false); refresh() }} />
  const hasFilters = Boolean(filters.q.trim() || filters.location.trim() || filters.minCapacity || filters.status || filters.amenities.length)
  return <main>
    {!selectedId && <section className="hero admin-hero" aria-labelledby="rooms-title"><div className="hero-content"><h1 id="rooms-title">Rooms <em>&amp; spaces</em></h1><p>Configure meeting rooms and how they can be reserved.</p></div><button type="button" className="primary action-link" disabled={!!work || !result} onClick={() => open('create')}><Plus aria-hidden="true" />Add room</button></section>}
    <div className="admin-directory-body">
      {work && (!confirmation || work.stage === 'unknown') && <section className="admin-operation-notice" aria-label="Room operation"><div role="status"><h3>{work.stage === 'unknown' ? 'Change outcome unconfirmed' : 'Change pending'}</h3><strong>{work.label}</strong><p>Retry the same request using the original reference before starting another change.</p><code>{work.key}</code></div><div className="section-actions"><button type="button" className="quiet" disabled={work.stage !== 'unknown'} onClick={() => void send(work)}>Retry same request</button><button type="button" className="quiet" onClick={refresh}>Reload for inspection</button></div></section>}
      {selectedId ? <section aria-labelledby="room-detail-title"><button className="quiet action-link admin-back" type="button" ref={back} onClick={() => { setSelectedId(null); refresh() }}><ArrowLeft aria-hidden="true" />Room directory</button><h2 id="room-detail-title" className="sr-only">Room details</h2>
        {currentRoom ? <RoomDetails room={currentRoom} locked={!!work} onOpen={intent => open(intent, currentRoom)} /> : detail.key === detailKey && detail.status === 'failed' ? <StatePanel title="Room details unavailable" message={detail.message} failed onRetry={refresh} /> : <StatePanel title="Loading room details…" message="Checking the current room information." />}</section>
      : <section aria-labelledby="rooms-directory-title"><div className="section-heading admin-directory-heading"><h2 id="rooms-directory-title" tabIndex={-1} ref={listHeading}>Room directory</h2><div className="section-actions"><span className="muted" aria-live="polite">{result ? `${result.total} ${result.total === 1 ? 'room' : 'rooms'}` : ''}</span><button type="button" className="quiet icon-button" aria-label="Refresh room directory" disabled={!result && list.status === 'loading'} onClick={refresh}><RefreshCw aria-hidden="true" /></button></div></div>
        <div className="admin-directory-card"><div className="admin-filters room-admin-filters">
          <label>Search rooms<span className="admin-search-field"><Search aria-hidden="true" /><input type="search" value={filters.q} maxLength={100} placeholder="Name or location" onChange={event => changeFilters({ q: event.target.value })} /></span></label>
          <label>Location<input value={filters.location} maxLength={120} placeholder="Any location" onChange={event => changeFilters({ location: event.target.value })} /></label>
          <label>Minimum capacity<input type="number" min={1} max={1000} value={filters.minCapacity} placeholder="Any" onChange={event => { const value = event.target.value; if (!value || /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 1000) changeFilters({ minCapacity: value }) }} /></label>
          <label>Status<select value={filters.status} onChange={event => changeFilters({ status: event.target.value as RoomFilters['status'] })}><option value="">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label>
          <AmenityFields values={filters.amenities} onChange={amenities => changeFilters({ amenities })} />
        </div>
        {!result ? list.key === listKey && list.status === 'failed' ? <StatePanel title="Directory unavailable" message={list.message} failed onRetry={refresh} /> : <StatePanel title="Loading rooms…" message="Retrieving the room directory." /> : result.items.length ? <table className="admin-table room-admin-table" aria-label="Room directory" role="table"><thead role="rowgroup"><tr role="row"><th scope="col">Room</th><th scope="col">Capacity</th><th scope="col">Amenities</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead><tbody role="rowgroup">{result.items.map(room => <tr role="row" key={room.id}>
          <td role="cell"><div className="admin-identity"><span className="room-icon"><DoorOpen aria-hidden="true" /></span><div><strong>{room.name}</strong><span>{room.location ?? 'Location not set'}</span><span className="admin-account-id">{room.id}</span></div></div></td>
          <td role="cell"><span className="admin-mobile-label" aria-hidden="true">Capacity</span>{room.capacity === null ? 'Not set' : `${room.capacity} people`}</td>
          <td role="cell"><span className="admin-mobile-label" aria-hidden="true">Amenities</span><AmenityTags room={room} /></td>
          <td role="cell"><span className="admin-mobile-label" aria-hidden="true">Status</span><StatusChip active={room.active} /></td>
          <td role="cell"><button type="button" className="quiet admin-row-action" id={`room-details-${room.id}`} aria-label={`View ${room.name}`} onClick={() => { returnFocus.current = room.id; setSelectedId(room.id) }}>Details</button></td>
        </tr>)}</tbody></table> : <div className="admin-empty"><DoorOpen aria-hidden="true" /><h3>{hasFilters ? 'No matching rooms' : 'No rooms found'}</h3><p>{hasFilters ? 'Try changing your filters.' : 'Add a room to get started.'}</p>{hasFilters && <button type="button" className="quiet" onClick={() => setFilters(initialFilters)}>Clear filters</button>}</div>}
        {result && <div className="admin-pagination"><span aria-live="polite">{result.total ? `${(result.page - 1) * result.pageSize + 1}–${(result.page - 1) * result.pageSize + result.items.length} of ${result.total}` : '0 rooms'}</span><div><button type="button" className="quiet icon-button" aria-label="Previous page" disabled={result.page === 1} onClick={() => setFilters(value => ({ ...value, page: result.page - 1 }))}><ChevronLeft aria-hidden="true" /></button><button type="button" className="quiet icon-button" aria-label="Next page" disabled={result.page * result.pageSize >= result.total} onClick={() => setFilters(value => ({ ...value, page: result.page + 1 }))}><ChevronRight aria-hidden="true" /></button></div></div>}
        </div></section>}
    </div>
    {confirmation && <RoomDialog intent={confirmation.intent} room={confirmation.room} busy={work?.stage === 'submitting' || reloading} error={confirmation.error} stale={confirmation.stale} impactRevision={confirmation.impactRevision} onClose={() => setConfirmation(null)} onReload={reloadConfirmation} onSubmit={submit} onAccessError={accessError} fallbackFocusRef={selectedId ? back : listHeading} />}
  </main>
}
export function AdminRooms({ allowed, active, visible, onSessionExpired, onPermissionDenied }: Props) {
  const schedule = useMatch('/admin/rooms/:roomId/schedule')
  const currentId = schedule?.params.roomId
  const [lastId, setLastId] = useState(currentId)
  if (currentId && lastId !== currentId) setLastId(currentId)
  if (!allowed) return visible && active ? <AccessDenied /> : null
  const id = currentId ?? lastId
  return <>
    <RoomDirectory active={active && visible && !schedule} onSessionExpired={onSessionExpired} onPermissionDenied={onPermissionDenied} />
    {id && <RoomSchedule active={active && visible && !!schedule} key={id} roomId={id}
      onSessionExpired={onSessionExpired} onPermissionDenied={onPermissionDenied} />}
  </>
}
