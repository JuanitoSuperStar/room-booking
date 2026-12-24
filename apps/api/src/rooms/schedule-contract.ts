import { calendarDate, type Window } from './availability'
import { integer, invalid, object, text } from './room-contract'

export type ScheduleAction = 'weekly' | 'closure_create' | 'closure_update' | 'closure_delete'
export type ScheduleChange = {
  action: ScheduleAction; version: number; reason: string; closureId?: string
  weekly?: { weekday: number; windows: Window[] }[]
  date?: string; kind?: string; startTime?: string; endTime?: string
}

export function closureId(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)) invalid()
  return value.toLowerCase()
}

function date(value: unknown) {
  if (typeof value !== 'string' || !calendarDate(value)) invalid()
  return value
}

export function scheduleRange(query: unknown) {
  const input = object(query, ['from', 'to'])
  const from = date(input.from), to = date(input.to)
  if (to < from || Date.parse(to) - Date.parse(from) > 365 * 86400000) invalid()
  return { from, to }
}

function window(value: unknown): Window {
  const { startTime, endTime } = object(value, ['startTime', 'endTime'])
  const grid = /^(?:[01]\d|2[0-3]):(?:00|30)$/
  if (typeof startTime !== 'string' || typeof endTime !== 'string' || !grid.test(startTime) ||
    !(grid.test(endTime) || endTime === '24:00') || startTime >= endTime) invalid()
  return { startTime, endTime }
}

function weekly(value: unknown) {
  if (!Array.isArray(value) || value.length !== 7) invalid()
  const days = value.map(day => {
    const input = object(day, ['weekday', 'windows'])
    if (!Array.isArray(input.windows) || input.windows.length > 48) invalid()
    const ordered = input.windows.map(window).sort((a, b) => a.startTime.localeCompare(b.startTime))
    const windows: Window[] = []
    for (const next of ordered) {
      const previous = windows.at(-1)
      if (previous && next.startTime < previous.endTime) invalid()
      if (previous && next.startTime === previous.endTime) previous.endTime = next.endTime
      else windows.push(next)
    }
    return { weekday: integer(input.weekday, 7), windows }
  }).sort((a, b) => a.weekday - b.weekday)
  if (days.some((day, i) => day.weekday !== i + 1)) invalid()
  return days
}

function normalize(action: unknown, version: unknown, value: unknown, target?: string): ScheduleChange {
  if (action !== 'weekly' && action !== 'closure_create' && action !== 'closure_update' && action !== 'closure_delete') invalid()
  const fields = action === 'weekly' ? ['weekly'] : action === 'closure_delete' ? [] : ['date', 'kind', 'startTime', 'endTime']
  const hasTarget = action === 'closure_update' || action === 'closure_delete'
  const input = object(value, ['reason', ...fields, ...(hasTarget && !target ? ['closureId'] : [])])
  const change: ScheduleChange = { action, version: integer(version, 2147483647), reason: text(input.reason, 5, 200) }
  if (hasTarget) change.closureId = closureId(target ?? input.closureId)
  if (action === 'weekly') return { ...change, weekly: weekly(input.weekly) }
  if (action === 'closure_delete') return change
  const { kind, startTime, endTime } = input
  if (kind !== 'holiday' && kind !== 'maintenance' && kind !== 'other') invalid()
  const day = date(input.date)
  if (day === '9999-12-31' && endTime === '24:00') invalid()
  return { ...change, date: day, kind, ...window({ startTime, endTime }) }
}

export function schedulePreview(body: unknown) {
  const input = object(body, ['version', 'command', 'change'])
  return normalize(input.command, input.version, input.change)
}

export function scheduleCommand(action: ScheduleAction, body: unknown, target?: string) {
  const { version, impactToken, ...input } = object(body, ['version', 'impactToken', 'weekly', 'date', 'kind', 'startTime', 'endTime', 'reason'])
  if (typeof impactToken !== 'string' || !/^\d{1,16}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(impactToken)) invalid()
  return { change: normalize(action, version, input, target), impactToken }
}
