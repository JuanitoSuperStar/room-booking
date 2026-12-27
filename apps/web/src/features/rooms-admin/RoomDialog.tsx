import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { Dialog } from '../../shared/ui/Dialog'
import { amenities, amenityLabel, previewDeactivation, RoomAdminError, type Amenity, type Metadata, type RoomCommand, type RoomDetail, type RoomImpact } from './roomAdminApi'

export type RoomIntent = 'create' | 'edit' | 'activate' | 'deactivate'
const invalidText = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u
function validText(value: string, min: number, max: number) {
  const text = value.trim()
  return !invalidText.test(value) && text.length >= min && text.length <= max
}

export function AmenityFields({ values, onChange, disabled = false }: { values: Amenity[]; onChange: (values: Amenity[]) => void; disabled?: boolean }) {
  return <fieldset className="admin-amenities" disabled={disabled}>
    <legend>Amenities</legend><div>{amenities.map(amenity => <label className="admin-check" key={amenity}>
      <input type="checkbox" checked={values.includes(amenity)} onChange={event => onChange(event.target.checked ? [...values, amenity] : values.filter(value => value !== amenity))} />{amenityLabel[amenity]}
    </label>)}</div>
  </fieldset>
}

export function RoomDialog({ intent, room, busy, error, stale, impactRevision, onClose, onReload, onSubmit, onAccessError, fallbackFocusRef }: {
  intent: RoomIntent; room: RoomDetail | null; busy: boolean; error?: string; stale?: boolean; impactRevision: number;
  onClose: () => void; onReload: () => void; onSubmit: (command: RoomCommand) => void;
  onAccessError: (error: RoomAdminError) => boolean; fallbackFocusRef: RefObject<HTMLElement | null>
}) {
  const [name, setName] = useState(room?.name ?? '')
  const [location, setLocation] = useState(room?.location ?? '')
  const [capacity, setCapacity] = useState(room?.capacity?.toString() ?? '')
  const [features, setFeatures] = useState<Amenity[]>(room?.amenities ?? [])
  const edited = useRef({ name: false, location: false, capacity: false, amenities: false })
  const [reason, setReason] = useState('')
  const [validation, setValidation] = useState('')
  const [preview, setPreview] = useState<{ value: RoomImpact; reason: string; revision: number } | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [expired, setExpired] = useState(false)
  const previewController = useRef<AbortController | null>(null)
  const creating = intent === 'create'
  const metadata = creating || intent === 'edit'
  const deactivating = intent === 'deactivate'
  const outdated = !!room && !!preview && (preview.value.version !== room.version || preview.reason !== reason.trim() || preview.revision !== impactRevision)
  const currentImpact = !outdated && !expired ? preview?.value : undefined
  const allowed = creating || !!room && (metadata || room.active === deactivating)
  const titles: Record<RoomIntent, string> = { create: 'Add room', edit: 'Edit room', activate: 'Activate room?', deactivate: 'Deactivate room?' }
  const labels: Record<RoomIntent, string> = { create: 'Create room', edit: 'Save changes', activate: 'Activate room', deactivate: 'Deactivate room' }
  useEffect(() => () => previewController.current?.abort(), [])
  useEffect(() => {
    if (!room) return
    if (!edited.current.name) setName(room.name)
    if (!edited.current.location) setLocation(room.location ?? '')
    if (!edited.current.capacity) setCapacity(room.capacity?.toString() ?? '')
    if (!edited.current.amenities) setFeatures(room.amenities)
  }, [room])
  useEffect(() => {
    if (!preview) return
    const elapsed = Date.parse(preview.value.expiresAt) - Date.now()
    if (elapsed <= 0) { setExpired(true); return }
    // The server validates the expiry during the actual transaction as well.
    const timer = window.setTimeout(() => { setExpired(true); setConfirmed(false) }, elapsed)
    return () => window.clearTimeout(timer)
  }, [preview])

  async function previewImpact() {
    if (!room || previewController.current || busy || stale || !allowed) return
    if (!validText(reason, 5, 200)) { setValidation('Enter a reason between 5 and 200 characters.'); return }
    const controller = new AbortController()
    previewController.current = controller
    // Reset consent before exposing a new preview. A passive reset can undo
    // the first click once the checkbox becomes interactive.
    setPreviewing(true); setValidation(''); setPreview(null); setConfirmed(false); setExpired(false)
    try {
      const value = await previewDeactivation(room.id, room.version, reason.trim(), controller.signal)
      if (!controller.signal.aborted) setPreview({ value, reason: reason.trim(), revision: impactRevision })
    } catch (error) {
      if (controller.signal.aborted) return
      const failure = error instanceof RoomAdminError ? error : new RoomAdminError(0, 'NETWORK_ERROR')
      if (!onAccessError(failure)) { setValidation(failure.message); if (failure.code === 'STALE_ROOM') onReload() }
    } finally {
      if (previewController.current === controller) previewController.current = null
      if (!controller.signal.aborted) setPreviewing(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || previewing || stale || !allowed) return
    setValidation('')
    if (metadata) {
      if (!validText(name, 1, 80)) return setValidation('Enter a room name between 1 and 80 characters.')
      const locationChanged = creating || location.trim() !== (room?.location ?? '')
      const capacityChanged = creating || capacity !== (room?.capacity?.toString() ?? '')
      if (locationChanged && !validText(location, 1, 120)) return setValidation('Enter a location between 1 and 120 characters.')
      if (capacityChanged && (!/^\d+$/.test(capacity) || Number(capacity) < 1 || Number(capacity) > 1000)) return setValidation('Enter a capacity between 1 and 1000 people.')
      if (creating) return onSubmit({ action: 'create', body: { name: name.trim(), location: location.trim(), capacity: Number(capacity), amenities: features } })
      if (!room) return
      const body: Partial<Metadata> = {}
      if (name.trim() !== room.name) body.name = name.trim()
      if (locationChanged) body.location = location.trim()
      if (capacityChanged) body.capacity = Number(capacity)
      if (features.length !== room.amenities.length || features.some(feature => !room.amenities.includes(feature))) body.amenities = features
      if (!Object.keys(body).length) return setValidation('Change at least one room detail before saving.')
      return onSubmit({ action: 'edit', roomId: room.id, body: { version: room.version, ...body } })
    }
    if (!room || !validText(reason, 5, 200)) return setValidation('Enter a reason between 5 and 200 characters.')
    if (deactivating && (!currentImpact || !confirmed || Date.parse(currentImpact.expiresAt) <= Date.now())) return setValidation('Preview and confirm the current reservation impact before deactivating.')
    onSubmit({ action: 'status', roomId: room.id, body: { version: room.version, active: !deactivating, reason: reason.trim(), ...(deactivating && currentImpact ? { impactToken: currentImpact.impactToken } : {}) } })
  }

  const locked = busy || previewing
  return <Dialog open title={titles[intent]} onClose={onClose} closeDisabled={busy} fallbackFocusRef={fallbackFocusRef}>
    <form className="admin-form" noValidate onSubmit={submit} onChange={() => setValidation('')}>
      <div className="dialog-body">
        {room ? <div className="admin-confirmation-target"><strong>{room.name}</strong><span>{room.location ?? 'Location not set'}</span><span className="admin-account-id">{room.id}</span></div> : <p className="muted">New rooms are active and available to employees immediately.</p>}
        {metadata ? <>
          <div className="admin-form-fields">
            <label className="admin-wide">Room name<input required maxLength={80} value={name} onChange={event => { edited.current.name = true; setName(event.target.value) }} disabled={locked} /></label>
            <label>Location<input required={creating || room?.location !== null} maxLength={120} value={location} onChange={event => { edited.current.location = true; setLocation(event.target.value) }} disabled={locked} placeholder={room?.location === null ? 'Not set' : 'e.g. Floor 2'} /></label>
            <label>Capacity<input type="number" required={creating || room?.capacity !== null} min={1} max={1000} value={capacity} onChange={event => { edited.current.capacity = true; setCapacity(event.target.value) }} disabled={locked} placeholder={room?.capacity === null ? 'Not set' : 'e.g. 8'} /></label>
          </div>
          <AmenityFields values={features} onChange={value => { edited.current.amenities = true; setFeatures(value) }} disabled={locked} />
        </> : <>
          <p>{deactivating ? 'This room will stop accepting new reservations. Existing reservations stay in place and remain occupied.' : 'This room will become available for new reservations according to its opening hours and occupancy.'}</p>
          <label>Reason<textarea required minLength={5} maxLength={200} value={reason} onChange={event => { setReason(event.target.value); setConfirmed(false) }} disabled={locked} placeholder="Explain this change (avoid sensitive information)" /></label>
          {deactivating && <>
            <button className="quiet" type="button" disabled={locked || stale || !allowed} onClick={previewImpact}>{previewing ? 'Checking impact…' : currentImpact ? 'Refresh impact preview' : 'Preview impact'}</button>
            {currentImpact && <div className="admin-impact"><p className="admin-notice"><strong>{currentImpact.affectedCount} affected {currentImpact.affectedCount === 1 ? 'reservation' : 'reservations'}.</strong> Existing reservations are retained. Nothing is canceled automatically.</p>
              {!!currentImpact.affectedRanges.length && <ul aria-label="Affected date and time ranges">{currentImpact.affectedRanges.map((range, index) => <li key={`${range.date}-${range.startTime}-${index}`}><strong>{range.date}</strong><span>{range.startTime}–{range.endTime}</span></li>)}</ul>}
              {currentImpact.affectedCount > currentImpact.affectedRanges.length && <p className="muted">Showing the first {currentImpact.affectedRanges.length} affected ranges.</p>}
              <label className="admin-check"><input type="checkbox" checked={confirmed} disabled={locked} onChange={event => setConfirmed(event.target.checked)} />I confirm this impact and want to deactivate the room.</label>
            </div>}
            {expired && <p className="admin-dialog-error" role="alert">The impact preview expired. Preview again before continuing.</p>}
          </>}
        </>}
        {(!allowed || stale) && <p className="admin-dialog-error" role="alert">The current room details must be reviewed before confirming this change again.</p>}
        {(validation || error) && <p className="admin-dialog-error" role="alert">{validation || error}</p>}
        {busy && <p role="status" className="muted">Saving room changes…</p>}
      </div>
      <div className="dialog-actions">
        <button className="quiet" type="button" onClick={onClose} disabled={busy}>Cancel</button>
        {stale && <button className="quiet" type="button" disabled={locked} onClick={onReload}>Reload details</button>}
        <button type="submit" className={deactivating ? 'destructive' : 'primary'} disabled={locked || stale || !allowed || deactivating && (!currentImpact || !confirmed)}>{labels[intent]}</button>
      </div>
    </form>
  </Dialog>
}
