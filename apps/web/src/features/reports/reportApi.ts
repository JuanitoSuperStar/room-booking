export type Filters = { from: string; to: string; rooms: string[] }
export type Bucket = {
  openMinutes: number
  reservedMinutes: number
  retainedMinutes: number
  utilization: number | null
}
type Gap = { startEpochMicroseconds: string; endEpochMicroseconds: string }
type Summary<T> = { elapsed: T; future: T; cancellations: number }
type RoomSummary = Summary<Bucket & { missing: Gap[] }>
type Breakdown = Summary<Bucket & { incomplete: boolean }>
export type Report = {
  from: string
  to: string
  scope: 'selected' | 'all'
  observedAt: string
  reportId: string
  expiresAt: string
  total: RoomSummary
  rooms: (RoomSummary & { id: string; name: string })[]
  weekdays: (Breakdown & { weekday: number })[]
  hours: (Breakdown & { hour: number })[]
}

const endpoint = '/api/admin/reports/utilization'

export class ReportError extends Error {
  constructor(readonly status: number) {
    super('Report request failed')
  }
}

async function request(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, cache: 'no-store', redirect: 'error' })
  if (!response.ok) throw new ReportError(response.status)
  return response
}

function validSummary(value: RoomSummary | Breakdown, detailed = true) {
  return Number.isSafeInteger(value.cancellations) && value.cancellations >= 0 &&
    [value.elapsed, value.future].every(bucket =>
      [bucket.openMinutes, bucket.reservedMinutes, bucket.retainedMinutes].every(n => Number.isFinite(n) && n >= 0) &&
      (bucket.utilization === null || (Number.isFinite(bucket.utilization) && bucket.utilization >= 0 && bucket.utilization <= 1)) &&
      ('missing' in bucket ? detailed && Array.isArray(bucket.missing) && bucket.missing.every(gap =>
        /^-?\d+$/.test(gap.startEpochMicroseconds) && /^-?\d+$/.test(gap.endEpochMicroseconds))
        : !detailed && typeof bucket.incomplete === 'boolean'))
}

export async function loadReport(filters: Filters, signal: AbortSignal): Promise<Report> {
  const params = new URLSearchParams({ from: filters.from, to: filters.to })
  for (const id of filters.rooms) params.append('roomId', id)
  const response = await request(endpoint + '?' + params, signal)
  const result: Report = await response.json()
  if (result.from !== filters.from || result.to !== filters.to || result.scope !== (filters.rooms.length ? 'selected' : 'all') ||
      !Number.isFinite(Date.parse(result.observedAt)) || !Number.isFinite(Date.parse(result.expiresAt)) ||
      !/^[a-f0-9-]{36}$/i.test(result.reportId) || !validSummary(result.total) ||
      !Array.isArray(result.rooms) || result.rooms.length > 100 || result.rooms.some(room =>
        typeof room.id !== 'string' || typeof room.name !== 'string' || !validSummary(room)) ||
      new Set(result.rooms.map(room => room.id)).size !== result.rooms.length ||
      (filters.rooms.length && (filters.rooms.length !== result.rooms.length ||
        !filters.rooms.every(id => result.rooms.some(room => room.id === id)))) ||
      !Array.isArray(result.weekdays) || result.weekdays.length !== 7 || result.weekdays.some((day, index) => day.weekday !== index + 1 || !validSummary(day, false)) ||
      !Array.isArray(result.hours) || result.hours.length !== 24 || result.hours.some((hour, index) => hour.hour !== index || !validSummary(hour, false))) {
    throw new Error('Invalid report response')
  }
  return result
}

export async function downloadCsv(reportId: string, signal: AbortSignal) {
  const response = await request(endpoint + '.csv?reportId=' + encodeURIComponent(reportId), signal)
  if (!/^text\/csv(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')) throw new Error('Invalid CSV response')
  const file = await response.blob()
  signal.throwIfAborted()
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = 'room-utilization.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
