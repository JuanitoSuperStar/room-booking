import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, Plus } from 'lucide-react'
import { Dialog } from '../../shared/ui/Dialog'
import { useToast } from '../../shared/ui/Toast'
import { isCalendarDate, moveDate, officeDate } from '../availability/availability'
import { timeAfter } from '../bookings/booking'
import { getRoom, getSchedule, previewImpact, RoomAdminError, saveSchedule,
  type Closure, type Day, type Hours, type RoomDetail, type RoomImpact, type Schedule, type ScheduleEdit } from './roomAdminApi'

const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const times = Array.from({ length: 49 }, (_, i) => timeAfter('00:00', i * 30))
const kinds = { holiday: 'Holiday', maintenance: 'Maintenance', other: 'Other' }
type Editor = { weekly: Day[] } | { closure: Closure } | { remove: Closure }
type Props = { active: boolean; roomId: string; onSessionExpired: () => void; onPermissionDenied: () => void }

function TimeRange({ value, onChange }: { value: Hours; onChange: (window: Hours) => void }) {
  return <>
    <label>Start<select value={value.startTime} onChange={event => onChange({ ...value, startTime: event.target.value })}>
      {times.slice(0, -1).map(time => <option key={time}>{time}</option>)}
    </select></label>
    <label>End<select value={value.endTime} onChange={event => onChange({ ...value, endTime: event.target.value })}>
      {times.slice(1).map(time => <option key={time}>{time}</option>)}
    </select></label>
  </>
}

function WeeklyEditor({ weekly, onChange }: { weekly: Day[]; onChange: (weekly: Day[]) => void }) {
  return <div className="schedule-week">{weekly.map(day => {
    const name = days[day.weekday - 1]
    const update = (windows: Hours[]) => onChange(weekly.map(d => d === day ? { ...d, windows } : d))
    return <fieldset key={day.weekday}>
      <legend>{name}</legend>
      {!day.windows.length && <span className="muted">Closed</span>}
      {day.windows.map((window, i) => <div className="schedule-window" key={i}>
        <TimeRange value={window} onChange={next => update(day.windows.map((w, j) => i === j ? next : w))} />
        <button className="quiet" type="button" aria-label={`Remove ${name} window ${i + 1}`}
          onClick={() => update(day.windows.filter((_, j) => i !== j))}>Remove</button>
      </div>)}
      <button className="quiet action-link" type="button" disabled={day.windows.length >= 48}
        aria-label={`Add ${name} window`} onClick={() => update([...day.windows, { startTime: '08:00', endTime: '18:00' }])}>
        <Plus aria-hidden="true" />Add window
      </button>
    </fieldset>
  })}</div>
}

function validate(editor: Editor, reason: string): ScheduleEdit {
  if (reason.length < 5 || reason.length > 200) throw new Error('Enter a reason of 5–200 characters.')
  if ('weekly' in editor) {
    for (const day of editor.weekly) {
      const windows = [...day.windows].sort((a, b) => a.startTime.localeCompare(b.startTime))
      if (windows.some((w, i) => w.startTime >= w.endTime || i > 0 && windows[i - 1].endTime > w.startTime))
        throw new Error(days[day.weekday - 1] + ' needs ordered, non-overlapping windows.')
    }
    return { command: 'weekly', change: { weekly: editor.weekly, reason } }
  }
  if ('remove' in editor) return { command: 'closure_delete', change: { closureId: editor.remove.id, reason } }
  const { id, ...fields } = editor.closure
  if (!isCalendarDate(fields.date) || fields.startTime >= fields.endTime) throw new Error('Choose a valid date and an end after the start.')
  return id ? { command: 'closure_update', change: { ...fields, reason, closureId: id } }
    : { command: 'closure_create', change: { ...fields, reason } }
}

function ScheduleDialog({ active, room, initial, close, saved, onAccess, reload }: {
  reload: (signal: AbortSignal) => Promise<Schedule>
  active: boolean; room: RoomDetail; initial: Editor; close: () => void; saved: (edit: ScheduleEdit) => void; onAccess: (error: RoomAdminError) => void
}) {
  const [editor, setEditor] = useState(initial)
  const [baseline, setBaseline] = useState('weekly' in initial ? initial.weekly : [])
  const [conflicts, setConflicts] = useState<Day[]>([])
  const [reason, setReason] = useState('closure' in initial ? initial.closure.reason : '')
  const [preview, setPreview] = useState<{ edit: ScheduleEdit; impact: RoomImpact; key: string }>()
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [stale, setStale] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  const closure = 'closure' in editor ? editor.closure : undefined
  const title = 'weekly' in editor ? 'Weekly opening hours' : 'remove' in editor ? 'Remove closure' : closure?.id ? 'Edit closure' : 'Add closure'
  useEffect(() => () => pending.current?.abort(), [])
  function reset() {
    setConfirmed(false)
    setPreview(undefined)
    setError('')
  }
  useEffect(() => {
    if (!preview || uncertain || busy) return
    const timer = window.setTimeout(() => {
      reset()
      setError('Preview expired. Review the impact again.')
    }, Math.max(0, Date.parse(preview.impact.expiresAt) - Date.now()))
    return () => clearTimeout(timer)
  }, [preview, busy, uncertain])
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (conflicts.length || pending.current || preview && !confirmed && !uncertain) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      if (stale) {
        const latest = await reload(controller.signal)
        if ('weekly' in editor) {
          const changed: Day[] = []
          const weekly = latest.weekly.map((remote, index) => {
            const draft = editor.weekly[index]
            const original = JSON.stringify(baseline[index].windows)
            const proposed = JSON.stringify(draft.windows)
            const current = JSON.stringify(remote.windows)
            if (proposed === original) return remote
            if (current !== original && current !== proposed) changed.push(remote)
            return draft
          })
          setBaseline(latest.weekly)
          setEditor({ weekly })
          setConflicts(changed)
        }
        reset()
        setStale(false)
      } else if (!preview) {
        const edit = validate(editor, reason.trim())
        const impact = await previewImpact(room.id, room.version, edit.command, edit.change, controller.signal)
        setPreview({ edit, impact, key: crypto.randomUUID() })
      } else {
        await saveSchedule(room.id, preview.edit, preview.impact, preview.key, controller.signal)
        saved(preview.edit)
      }
    } catch (err) {
      if (controller.signal.aborted) return
      if (err instanceof RoomAdminError) {
        onAccess(err)
        if (preview && (!err.status || err.status >= 500)) {
          setUncertain(true)
          setError('Outcome unconfirmed. Retry with the same reference.')
          return
        }
        setUncertain(false)
        reset()
        setStale(stale || err.code === 'STALE_ROOM' || err.code === 'CLOSURE_NOT_FOUND')
      }
      setError(err instanceof Error ? err.message : 'Unable to save the schedule.')
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  const locked = busy || uncertain || stale
  const impact = preview?.impact
  return <Dialog open={active} title={title} onClose={close} closeDisabled={busy || uncertain}>
    <form className="admin-form" onSubmit={submit}>
      <div className="dialog-body">
        <div className="admin-confirmation-target"><strong>{room.name}</strong><span>Version {room.version} · Bolivia time</span></div>
        <fieldset className="schedule-fields" disabled={locked} onChange={reset}>
          {'weekly' in editor && <WeeklyEditor weekly={editor.weekly} onChange={weekly => { reset(); setEditor({ weekly }) }} />}
          {'remove' in editor && <p>{editor.remove.date} · {editor.remove.startTime}–{editor.remove.endTime} · {editor.remove.reason}</p>}
          {closure && <div className="admin-form-fields">
            <label>Date<input type="date" required value={closure.date} onChange={event => setEditor({ closure: { ...closure, date: event.target.value } })} /></label>
            <label>Type<select value={closure.kind} onChange={event => setEditor({ closure: { ...closure, kind: event.target.value as Closure['kind'] } })}>
              {Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select></label>
            <TimeRange value={closure} onChange={range => setEditor({ closure: { ...closure, ...range } })} />
            <button type="button" className="quiet" onClick={() => { reset(); setEditor({ closure: { ...closure, startTime: '00:00', endTime: '24:00' } }) }}>All day</button>
          </div>}
          <label>Reason<textarea required maxLength={200} value={reason} onChange={event => setReason(event.target.value)} /></label>
        </fieldset>
        {conflicts.length > 0 && <section className="admin-impact" role="alert">
          <strong>These days also changed on the server. Compare the current hours below with your draft above.</strong>
          {conflicts.map(day => <p key={day.weekday}>{days[day.weekday - 1]} · {day.windows.map(w =>
            `${w.startTime}–${w.endTime}`).join(' · ') || 'Closed'}</p>)}
          <button type="button" className="quiet" onClick={() => setConflicts([])}>Keep my hours for these days</button>
        </section>}
        {impact && <section className="admin-impact" aria-live="polite">
          <strong>{impact.affectedCount} affected reservations</strong>
          <p>Confirmed reservations stay in place and remain occupied.</p>
          {impact.affectedRanges.length > 0 && <ul>{impact.affectedRanges.map((range, index) =>
            <li key={index}>{range.date}<span>{range.startTime}–{range.endTime}</span></li>)}</ul>}
          {impact.affectedCount > 20 && <p>Showing the first 20 reservations.</p>}
          <label className="admin-check"><input type="checkbox" disabled={locked} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />I confirm the impact of this change.</label>
        </section>}
        {error && <p role="alert" className="admin-dialog-error">{error}</p>}
        {uncertain && <code>{preview?.key}</code>}
      </div>
      <div className="dialog-actions">
        <button className="quiet" type="button" disabled={busy || uncertain} onClick={close}>Cancel</button>
        <button className={'remove' in editor && preview ? 'destructive' : 'primary'} disabled={busy || conflicts.length > 0 || !!preview && !confirmed && !uncertain}>
          {busy ? 'Working…' : stale ? 'Reload schedule' : uncertain ? 'Retry same request' : preview ? 'Confirm change' : 'Preview impact'}
        </button>
      </div>
    </form>
  </Dialog>
}

export function RoomSchedule({ active, roomId, onSessionExpired, onPermissionDenied }: Props) {
  const notify = useToast()
  const [range, setRange] = useState(() => ({ from: officeDate(), to: moveDate(officeDate(), 30) }))
  const [dates, setDates] = useState(range)
  const [data, setData] = useState<{ room: RoomDetail; schedule: Schedule }>()
  const [editor, setEditor] = useState<Editor>()
  const [error, setError] = useState('')
  const [forbidden, setForbidden] = useState(false)
  const [revision, setRevision] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  function refresh() {
    setData(undefined)
    setError('')
    setRevision(value => value + 1)
  }
  function access(err: RoomAdminError) {
    if (err.status === 401) onSessionExpired()
    if (err.code === 'ADMIN_REQUIRED') {
      setData(undefined)
      setEditor(undefined)
      setForbidden(true)
      onPermissionDenied()
    }
  }
  useEffect(() => {
    if (!active || forbidden || editor) return
    const controller = new AbortController()
    if (!/^[a-zA-Z0-9._-]{1,200}$/.test(roomId) || roomId === '.' || roomId === '..') {
      setError('Room not found.')
      return
    }
    reload(controller.signal).catch(err => {
        if (controller.signal.aborted) return
        if (err instanceof RoomAdminError) access(err)
        setError(err.message)
      })
    return () => controller.abort()
  }, [active, forbidden, editor, roomId, range, revision, onSessionExpired, onPermissionDenied])
  async function reload(signal: AbortSignal) {
    const [room, schedule] = await Promise.all([getRoom(roomId, signal), getSchedule(roomId, range.from, range.to, signal)])
    signal.throwIfAborted()
    if (room.version !== schedule.version) throw new RoomAdminError(409, 'STALE_ROOM')
    setData({ room, schedule })
    return schedule
  }
  function filter(event: FormEvent) {
    event.preventDefault()
    if (!isCalendarDate(dates.from) || !isCalendarDate(dates.to) || dates.from > dates.to ||
        Date.parse(dates.to) - Date.parse(dates.from) > 365 * 86400000) {
      setError('Choose an inclusive date range of up to 366 days.')
      return
    }
    setRange(dates)
    refresh()
  }
  function close() {
    setEditor(undefined)
    refresh()
    heading.current?.focus()
  }
  function saved(edit: ScheduleEdit) {
    const date = 'date' in edit.change ? edit.change.date : undefined
    if (date && (date < range.from || date > range.to)) {
      const next = { from: date, to: moveDate(date, 30) }
      setRange(next)
      setDates(next)
    }
    close()
    notify({ tone: 'success', message: 'Schedule updated. Confirmed reservations remain in place.' })
  }
  if (forbidden) return active ? <main><section className="admin-access-panel">
    <h2 role="alert">Administration is restricted</h2>
    <button className="quiet" onClick={() => { setForbidden(false); refresh() }}>Check access</button>
  </section></main> : null
  return <main hidden={!active} inert={!active}>
    <section className="hero admin-hero">
      <div className="hero-content">
        <h1 ref={heading} tabIndex={-1}>{data?.room.name ?? 'Room'} <em>schedule</em></h1>
        <p>America/La_Paz (UTC−4) · 30-minute intervals</p>
      </div>
    </section>
    <div className="dashboard-body">
      <Link to="/admin/rooms" className="quiet action-link admin-back"><ArrowLeft aria-hidden="true" />Room directory</Link>
      {error && <div role="alert" className="admin-dialog-error">{error} {!data && <button className="quiet" onClick={refresh}>Retry</button>}</div>}
      {!data && !error && <p role="status">Loading schedule…</p>}
      {data && <div className="admin-detail-grid schedule-grid">
        <section className="admin-detail-card">
          <div className="section-heading"><h3>Weekly hours</h3><button className="quiet" onClick={() => setEditor({ weekly: data.schedule.weekly })}>Edit hours</button></div>
          {data.schedule.weekly.map(day => <div className="schedule-day" key={day.weekday}>
            <strong>{days[day.weekday - 1]}</strong>
            <div>{day.windows.length ? day.windows.map(w => <span key={w.startTime}>{w.startTime}–{w.endTime}</span>) : <span className="muted">Closed</span>}</div>
          </div>)}
        </section>
        <section className="admin-detail-card">
          <div className="section-heading"><h3>Closures</h3>
            <button className="primary" onClick={() => setEditor({ closure: { id: '', date: range.from, startTime: '00:00', endTime: '24:00', kind: 'holiday', reason: '' } })}>Add closure</button>
          </div>
          <form className="admin-form schedule-filter" onSubmit={filter}>
            <label>From<input type="date" required value={dates.from} onChange={e => setDates({ ...dates, from: e.target.value })} /></label>
            <label>To<input type="date" required value={dates.to} onChange={e => setDates({ ...dates, to: e.target.value })} /></label>
            <button className="quiet">Apply</button>
          </form>
          {!data.schedule.closures.length && <p className="muted">No closures in this period.</p>}
          {data.schedule.closures.map(closure => <article className="admin-action-row" key={closure.id}>
            <strong>{closure.date} · {kinds[closure.kind]}</strong>
            <span>{closure.startTime}–{closure.endTime}</span><p>{closure.reason}</p>
            <div className="section-actions">
              <button className="quiet" onClick={() => setEditor({ closure })}>Edit</button>
              <button className="quiet" onClick={() => setEditor({ remove: closure })}>Remove</button>
            </div>
          </article>)}
        </section>
        {editor && <ScheduleDialog reload={reload} active={active} initial={editor} room={data.room} close={close} saved={saved} onAccess={access} />}
      </div>}
    </div>
  </main>
}
