import { GoneException, ServiceUnavailableException } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import type { SessionActor } from '../auth/session-state'
import type { calculateUtilization } from './utilization'

type Aggregate = ReturnType<typeof calculateUtilization> & { scope: 'all' | 'selected' }
type Entry = { owner: string; expires: number; bytes: number; report: Aggregate }

function owner(actor: SessionActor) {
  return JSON.stringify([actor.employeeId, actor.generation, actor.sessionId])
}

export class ReportCache {
  private readonly entries = new Map<string, Entry>()
  private bytes = 0

  constructor(private readonly now = Date.now) {}

  private remove(id: string) {
    const entry = this.entries.get(id)
    if (!entry) return
    this.bytes -= entry.bytes
    this.entries.delete(id)
  }

  store(actor: SessionActor, report: Aggregate) {
    const now = this.now()
    const encoded = JSON.stringify(report)
    const bytes = Buffer.byteLength(encoded)
    if (bytes > 2 * 1024 * 1024) throw new ServiceUnavailableException('The report is too large to export.')
    const key = owner(actor)
    const session: string[] = []
    for (const [id, entry] of this.entries) {
      if (entry.expires <= now) this.remove(id)
      else if (entry.owner === key) session.push(id)
    }
    if (session.length >= 3) this.remove(session[0])
    while (this.entries.size >= 64 || this.bytes + bytes > 16 * 1024 * 1024) {
      this.remove(this.entries.keys().next().value!)
    }
    const reportId = randomUUID()
    const expires = now + 300_000
    this.entries.set(reportId, { owner: key, expires, bytes, report: JSON.parse(encoded) })
    this.bytes += bytes
    return { ...report, reportId, expiresAt: new Date(expires).toISOString() }
  }

  read(actor: SessionActor, id: string) {
    const entry = this.entries.get(id)
    if (entry && entry.expires <= this.now()) this.remove(id)
    if (!entry || !this.entries.has(id) || entry.owner !== owner(actor)) {
      throw new GoneException('Refresh the report before exporting.')
    }
    return entry.report
  }
}

function field(value: string | number) {
  const text = String(value)
  const safe = typeof value === 'string' && /^[\s\u0000-\u001f\u007f-\u009f]*[=+@-]/u.test(text) ? "'" + text : text
  return '"' + safe.replaceAll('"', '""') + '"'
}

export function reportCsv(report: Aggregate) {
  const lines: string[] = []
  function row(values: (string | number)[]) {
    lines.push(values.map(field).join(','))
  }
  row(['From', 'To', 'Scope', 'Observed at', 'Group', 'Room ID', 'Room name', 'Period',
    'Open minutes', 'Reserved minutes', 'Retained minutes', 'Utilization (%)', 'Coverage',
    'Cancellations', 'Missing start (epoch microseconds)', 'Missing end (epoch microseconds)'])
  const filters = [report.from, report.to, report.scope, report.observedAt]
  function metrics(group: string, id: string, name: string, value: Aggregate['total'] | Aggregate['hours'][number] | Aggregate['weekdays'][number]) {
    for (const period of ['elapsed', 'future'] as const) {
      const bucket = value[period]
      const incomplete = 'incomplete' in bucket ? bucket.incomplete : bucket.missing.length > 0
      row([...filters, group, id, name, period, bucket.openMinutes.toFixed(2), bucket.reservedMinutes.toFixed(2),
        bucket.retainedMinutes.toFixed(2), bucket.utilization === null ? '' : (bucket.utilization * 100).toFixed(2),
        incomplete ? 'Incomplete' : 'Complete', period === 'elapsed' ? value.cancellations : '', '', ''])
      if ('missing' in bucket && id) {
        for (const gap of bucket.missing) {
          row([...filters, 'Gap', id, name, period, '', '', '', '', 'Incomplete', '', gap.startEpochMicroseconds, gap.endEpochMicroseconds])
        }
      }
    }
  }
  metrics('Total', '', '', report.total)
  for (const room of report.rooms) metrics('Room', room.id, room.name, room)
  for (const day of report.weekdays) metrics('Weekday ' + day.weekday, '', '', day)
  for (const hour of report.hours) metrics('Hour ' + String(hour.hour).padStart(2, '0'), '', '', hour)
  return lines.join('\r\n') + '\r\n'
}
