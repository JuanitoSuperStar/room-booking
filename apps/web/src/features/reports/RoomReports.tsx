import { Download, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { isCalendarDate, officeDate } from '../availability/availability'
import { listRooms, RoomAdminError, type Room } from '../rooms-admin/roomAdminApi'
import { downloadCsv, loadReport, ReportError, type Bucket, type Filters, type Report } from './reportApi'

type Props = { active: boolean; onSessionExpired: () => void; onPermissionDenied: () => void }
type MetricsValue = Bucket & ({ missing: unknown[] } | { incomplete: boolean })
type Summary = { elapsed: MetricsValue; future: MetricsValue; cancellations: number }
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

const observationTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/La_Paz', day: 'numeric', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

function gapInstant(value: string) {
  const micros = BigInt(value)
  const remainder = (micros % 1_000_000n + 1_000_000n) % 1_000_000n
  const date = new Date(Number((micros - remainder) / 1000n))
  return date.toISOString().replace('.000Z', '.' + remainder.toString().padStart(6, '0') + 'Z')
}

function Metrics({ value }: { value: MetricsValue }) {
  const incomplete = 'missing' in value ? value.missing.length > 0 : value.incomplete
  return <dl className="report-metrics">
    <div><dt>Utilization</dt><dd>{value.utilization === null ? '—' : (value.utilization * 100).toFixed(2) + '%'}</dd></div>
    <div><dt>Open (min)</dt><dd>{value.openMinutes.toFixed(2)}</dd></div>
    <div><dt>Reserved (min)</dt><dd>{value.reservedMinutes.toFixed(2)}</dd></div>
    <div><dt>Retained (min)</dt><dd>{value.retainedMinutes.toFixed(2)}</dd></div>
    {incomplete && <div className="report-note"><dt>Coverage</dt><dd>Incomplete · known minutes only</dd></div>}
    {!incomplete && !value.openMinutes && <div className="report-note"><dt>Availability</dt><dd>No opening time</dd></div>}
  </dl>
}

function SummaryCard({ title, value }: { title: string; value: Summary }) {
  return <section className="report-card">
    <div className="section-heading"><h3>{title}</h3><span>{value.cancellations} cancellations</span></div>
    <div className="report-periods">
      <div><h4>Past use</h4><Metrics value={value.elapsed} /></div>
      <div><h4>Future demand</h4><Metrics value={value.future} /></div>
    </div>
  </section>
}

function Results({ report }: { report: Report }) {
  const [group, setGroup] = useState('rooms')
  const [period, setPeriod] = useState<'elapsed' | 'future'>('elapsed')
  const groups = group === 'weekdays'
    ? report.weekdays.map(day => ({ label: weekdays[day.weekday - 1], value: day }))
    : report.hours.map(hour => ({ label: String(hour.hour).padStart(2, '0') + ':00', value: hour }))
  return <>
    <SummaryCard title={report.scope === 'all' ? 'All rooms' : 'Selected rooms'} value={report.total} />
    <div className="report-controls">
      <label>Breakdown
        <select value={group} onChange={event => setGroup(event.target.value)}>
          <option value="rooms">By room</option>
          <option value="weekdays">By weekday</option>
          <option value="hours">By hour</option>
        </select>
      </label>
      {group !== 'rooms' && <label>Period
        <select value={period} onChange={event => setPeriod(event.target.value === 'future' ? 'future' : 'elapsed')}>
          <option value="elapsed">Past use</option><option value="future">Future demand</option>
        </select>
      </label>}
    </div>
    {group === 'rooms' ? report.rooms.map(room => <div key={room.id}>
      <SummaryCard title={room.name + ' · ' + room.id} value={room} />
      {(['elapsed', 'future'] as const).map(period => room[period].missing.length > 0 && (
        <details key={period} className="report-gaps">
          <summary>{period === 'elapsed' ? 'Past' : 'Future'} coverage gaps ({room[period].missing.length})</summary>
          <ul>{room[period].missing.map(gap => <li key={gap.startEpochMicroseconds}>
            {gapInstant(gap.startEpochMicroseconds)} – {gapInstant(gap.endEpochMicroseconds)}
          </li>)}</ul>
        </details>
      ))}
    </div>) : <div className="report-breakdown">
      {groups.map(({ label, value }) => <section key={label} className="report-card">
        <div className="section-heading"><h3>{label}</h3><span>{value.cancellations} cancellations</span></div>
        <Metrics value={value[period]} />
      </section>)}
    </div>}
  </>
}

export function RoomReports({ active, onSessionExpired, onPermissionDenied }: Props) {
  const [filters, setFilters] = useState<Filters>(() => {
    const today = officeDate()
    return { from: today.slice(0, 8) + '01', to: today, rooms: [] }
  })
  const [rooms, setRooms] = useState<Room[]>([])
  const [roomFailure, setRoomFailure] = useState(false)
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'load' | 'export' | null>(null)
  const request = useRef<{ controller: AbortController; download: boolean } | null>(null)

  useEffect(() => {
    if (!report) return
    const timer = setTimeout(() => {
      if (request.current?.download) {
        request.current.controller.abort()
        request.current = null
        setBusy(null)
      }
      setReport(null)
      setError('This report expired. Run the report again before downloading.')
    }, Math.max(0, Date.parse(report.expiresAt) - Date.now()))
    return () => clearTimeout(timer)
  }, [report])

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    async function loadRooms() {
      const items: Room[] = []
      let page = 1
      do {
        const result = await listRooms({ page, q: '', minCapacity: '', location: '', status: '', amenities: [] }, controller.signal)
        items.push(...result.items)
        if (items.length >= result.total) break
        page++
      } while (!controller.signal.aborted)
      if (!controller.signal.aborted) {
        setRooms(items)
        setRoomFailure(false)
      }
    }
    loadRooms().catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof RoomAdminError && error.status === 401) onSessionExpired()
      else if (error instanceof RoomAdminError && error.status === 403) onPermissionDenied()
      else setRoomFailure(true)
    })
    return () => {
      controller.abort()
      request.current?.controller.abort()
      request.current = null
      setBusy(null)
    }
  }, [active, onSessionExpired, onPermissionDenied])

  function change(next: Partial<Filters>) {
    setFilters({ ...filters, ...next })
    setReport(null)
    setError('')
  }

  async function submit(event?: FormEvent, download = false) {
    event?.preventDefault()
    if (!active || request.current) return
    if (!isCalendarDate(filters.from) || !isCalendarDate(filters.to) || filters.from > filters.to ||
        Date.parse(filters.to) - Date.parse(filters.from) >= 366 * 86_400_000 || filters.rooms.length > 100) {
      setError('Select up to 366 days and 100 rooms.')
      return
    }
    const controller = new AbortController()
    request.current = { controller, download }
    setBusy(download ? 'export' : 'load')
    setError('')
    try {
      if (download && report) await downloadCsv(report.reportId, controller.signal)
      else {
        setReport(null)
        const next = await loadReport(filters, controller.signal)
        if (!controller.signal.aborted) setReport(next)
      }
    } catch (error) {
      if (controller.signal.aborted) return
      const status = error instanceof ReportError ? error.status : 0
      if (status === 401 || status === 403) {
        setReport(null)
        if (status === 401) onSessionExpired()
        else onPermissionDenied()
      } else if (status === 410) {
        setReport(null)
        setError('This report expired. Run the report again before downloading.')
      } else if (status === 400) setError('Check the selected rooms or choose a shorter period.')
      else setError(download ? 'Unable to download the CSV. Try again.' : 'Unable to load the report. Try again.')
    } finally {
      if (request.current?.controller === controller) {
        request.current = null
        setBusy(null)
      }
    }
  }

  return <main className="room-reports">
    <div className="dashboard-body">
      <h1>Room utilization</h1>
      <form className="report-controls report-card" onSubmit={event => void submit(event)}>
        <label>From<input type="date" required value={filters.from} disabled={!!busy} onChange={event => change({ from: event.target.value })} /></label>
        <label>To<input type="date" required value={filters.to} disabled={!!busy} onChange={event => change({ to: event.target.value })} /></label>
        <details className="report-selection">
          <summary>{filters.rooms.length ? filters.rooms.length + ' selected rooms' : 'All rooms'}</summary>
          <fieldset disabled={!!busy}>
            <legend>Rooms</legend>
            <button type="button" className="quiet" onClick={() => change({ rooms: [] })}>Select all rooms</button>
            {rooms.map(room => <label key={room.id}>
              <input type="checkbox" checked={filters.rooms.includes(room.id)} onChange={event => change({
                rooms: event.target.checked ? [...filters.rooms, room.id] : filters.rooms.filter(id => id !== room.id),
              })} />
              {room.name} · {room.id}{room.active ? '' : ' · Inactive'}
            </label>)}
          </fieldset>
        </details>
        <button type="submit" className="primary" disabled={!!busy || !active}>
          <RefreshCw aria-hidden="true" size={16} /> {busy === 'load' ? 'Loading…' : 'Run report'}
        </button>
      </form>
      {roomFailure && <p role="alert">Unable to load room choices. Refresh the page to retry.</p>}
      {error && <p role="alert">{error}</p>}
      {report && <>
        <div className="section-heading">
          <p>Observed <time dateTime={report.observedAt} title={report.observedAt}>
            {observationTime.format(new Date(report.observedAt))}
          </time> · Bolivia time</p>
          <button type="button" className="quiet" disabled={!!busy || !active} onClick={() => void submit(undefined, true)}>
            <Download aria-hidden="true" size={16} /> {busy === 'export' ? 'Downloading…' : 'Download CSV'}
          </button>
        </div>
        <Results report={report} />
      </>}
    </div>
  </main>
}
