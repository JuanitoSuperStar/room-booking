type Window = { startTime: string; endTime: string }
type Policy = {
  room_id: string
  coverage_start: string
  effective_at: string
  version: number
  active: boolean
  weekly: { weekday: number; windows: Window[] }[]
  closures: { date: string; startMinute: number; endMinute: number }[]
}

type Capture = {
  observedAt: string
  rooms: string[]
  coverage: { room_id: string; started_at: string; ended_at: string | null }[]
  policies: Policy[]
  bookings: { room_id: string; starts_at: string; ends_at: string; canceled: boolean }[]
}

type Room = { id: string; name: string; createdAt: string | null }
type Interval = { start: bigint; end: bigint }
const minute = 60_000_000n
const dayMs = 86_400_000
const zone = new Intl.DateTimeFormat('en', { timeZone: 'America/La_Paz', timeZoneName: 'longOffset' })

function offset(time: number) {
  const name = zone.formatToParts(time).find(part => part.type === 'timeZoneName')?.value
  const match = name?.match(/^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/)
  if (!match) throw new Error('Invalid office time zone offset')
  const [, sign, hours, minutes, seconds = '0'] = match
  return (sign === '-' ? -1 : 1) * (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000
}

// Civil dates use UTC arithmetic for calendar iteration only. Resolve each
// boundary independently, choosing the later instant in a gap or overlap.
function resolveBoundary(civil: number) {
  const before = offset(civil - dayMs)
  const after = offset(civil + dayMs)
  if (before === after) return BigInt(civil - before) * 1000n
  const earlier = civil - Math.max(before, after)
  const later = civil - Math.min(before, after)
  const resolved = offset(later) === civil - later || offset(earlier) !== civil - earlier ? later : earlier
  return BigInt(resolved) * 1000n
}

function instant(value: string) {
  const fraction = value.match(/\.(\d{1,6})/)?.[1] ?? ''
  return BigInt(Date.parse(value.replace(/\.\d+/, ''))) * 1000n + BigInt(fraction.padEnd(6, '0'))
}

function clock(value: string) {
  const [hours, minutes] = value.split(':').map(Number)
  return (hours * 60 + minutes) * 60_000
}

function intersect(a: Interval, b: Interval) {
  return { start: a.start > b.start ? a.start : b.start, end: a.end < b.end ? a.end : b.end }
}

function duration({ start, end }: Interval) {
  return end > start ? end - start : 0n
}

function openings(boundary: typeof resolveBoundary, policy: Policy, period: Interval, midnight: number, date: string, weekday: number) {
  if (!policy.active) return []
  const windows = policy.weekly.find(entry => entry.weekday === weekday)?.windows ?? []
  const closures = policy.closures.filter(c => c.date === date).sort((a, b) => a.startMinute - b.startMinute)
  const result: Interval[] = []
  for (const window of windows) {
    const open = intersect(period, { start: boundary(midnight + clock(window.startTime)), end: boundary(midnight + clock(window.endTime)) })
    let start = open.start
    for (const closure of closures) {
      const closed = intersect(open, {
        start: boundary(midnight + closure.startMinute * 60_000),
        end: boundary(midnight + closure.endMinute * 60_000),
      })
      if (closed.end <= start || closed.start >= open.end) continue
      if (closed.start > start) result.push({ start, end: closed.start })
      start = closed.end
    }
    if (start < open.end) result.push({ start, end: open.end })
  }
  // A skipped civil hour can map distinct windows to the same instants.
  result.sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0)
  const merged: Interval[] = []
  for (const window of result) {
    const previous = merged.at(-1)
    if (!previous || window.start > previous.end) merged.push(window)
    else if (window.end > previous.end) previous.end = window.end
  }
  return merged
}

function bucket() {
  return { open: 0n, reserved: 0n, retained: 0n, missing: [] as Interval[] }
}

// Capture returns non-overlapping reservations in start order. Skip earlier
// reservations so a long report does not rescan the entire history each day.
function overlapping(bookings: Interval[], period: Interval) {
  let low = 0
  let high = bookings.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (bookings[middle].end <= period.start) low = middle + 1
    else high = middle
  }
  let end = low
  while (end < bookings.length && bookings[end].start < period.end) end++
  return bookings.slice(low, end)
}

function measure(target: ReturnType<typeof bucket>, period: Interval, windows: Interval[], bookings: Interval[]) {
  if (!duration(period)) return
  const occupied = bookings.reduce((sum, booking) => sum + duration(intersect(period, booking)), 0n)
  let reserved = 0n
  for (const window of windows) {
    const open = intersect(period, window)
    target.open += duration(open)
    for (const booking of bookings) reserved += duration(intersect(open, booking))
  }
  target.reserved += reserved
  target.retained += occupied - reserved
}

function present(value: ReturnType<typeof bucket>) {
  const { open, reserved, retained, missing } = value
  return {
    openMinutes: Number(open) / Number(minute),
    reservedMinutes: Number(reserved) / Number(minute),
    retainedMinutes: Number(retained) / Number(minute),
    utilization: missing.length || !open ? null : Number(reserved) / Number(open),
    missing: missing.map(({ start, end }) => ({
      startEpochMicroseconds: start.toString(), endEpochMicroseconds: end.toString(),
    })),
  }
}

function combine(values: ReturnType<typeof bucket>[]) {
  const total = bucket()
  for (const value of values) {
    total.open += value.open
    total.reserved += value.reserved
    total.retained += value.retained
    total.missing.push(...value.missing)
  }
  return present(total)
}

function breakdown(size: number) {
  return Array.from({ length: size }, () => ({ elapsed: bucket(), future: bucket(), cancellations: 0 }))
}

function splitByHour(boundary: typeof resolveBoundary, period: Interval, visit: (slice: Interval, weekday: number, hour: number) => void) {
  const time = Math.floor(Number(period.start) / 1000)
  const local = time + offset(time)
  for (let midnight = Math.floor(local / dayMs) * dayMs; boundary(midnight) < period.end; midnight += dayMs) {
    const weekday = new Date(midnight).getUTCDay() || 7
    for (let hour = 0; hour < 24; hour++) {
      const civil = midnight + hour * 3_600_000
      const slice = intersect(period, { start: boundary(civil), end: boundary(civil + 3_600_000) })
      if (duration(slice)) visit(slice, weekday, hour)
    }
  }
}

function calculateRoom(boundary: typeof resolveBoundary, capture: Capture, room: Room, range: Interval, observed: bigint,
  weekdays: ReturnType<typeof breakdown>, hours: ReturnType<typeof breakdown>) {
  const elapsed = bucket()
  const future = bucket()
  const start = room.createdAt ? intersect(range, { start: instant(room.createdAt), end: range.end }).start : range.start
  const bookings = capture.bookings.filter(b => b.room_id === room.id)
  let cancellations = 0
  for (const booking of bookings) {
    if (!booking.canceled) continue
    const scheduled = instant(booking.starts_at)
    if (scheduled < start || scheduled >= range.end) continue
    cancellations++
    const time = Math.floor(Number(scheduled) / 1000)
    const local = new Date(time + offset(time))
    weekdays[(local.getUTCDay() || 7) - 1].cancellations++
    hours[local.getUTCHours()].cancellations++
  }
  const active = bookings.filter(b => !b.canceled).map(b => ({ start: instant(b.starts_at), end: instant(b.ends_at) }))
  const policies = new Map<string, Policy[]>()
  for (const policy of capture.policies) {
    if (policy.room_id !== room.id) continue
    const versions = policies.get(policy.coverage_start) ?? []
    versions.push(policy)
    policies.set(policy.coverage_start, versions)
  }
  let cursor = start

  function gap(end: bigint) {
    if (cursor >= end) return
    const split = observed < end ? observed : end
    if (cursor < split) elapsed.missing.push({ start: cursor, end: split })
    if (end > observed) future.missing.push({ start: cursor > observed ? cursor : observed, end })
    splitByHour(boundary, { start: cursor, end }, (slice, weekday, hour) => {
      for (const group of [weekdays[weekday - 1], hours[hour]]) {
        if (slice.start < observed && !group.elapsed.missing.length) group.elapsed.missing.push(slice)
        if (slice.end > observed && !group.future.missing.length) group.future.missing.push(slice)
      }
    })
    cursor = end
  }

  for (const coverage of capture.coverage.filter(c => c.room_id === room.id)) {
    const covered = intersect({ start, end: range.end }, {
      start: instant(coverage.started_at),
      end: coverage.ended_at ? instant(coverage.ended_at) : range.end,
    })
    if (!duration(covered)) continue
    const revisions = policies.get(coverage.started_at) ?? []
    for (const [index, policy] of revisions.entries()) {
      const next = revisions[index + 1]
      const period = intersect(covered, {
        start: instant(policy.effective_at),
        end: next ? instant(next.effective_at) : covered.end,
      })
      if (!duration(period)) continue
      gap(period.start)
      const time = Math.floor(Number(period.start) / 1000)
      const local = time + offset(time)
      for (let midnight = Math.floor(local / dayMs) * dayMs; boundary(midnight) < period.end; midnight += dayMs) {
        const calendar = new Date(midnight)
        const slice = intersect(period, { start: boundary(midnight), end: boundary(midnight + dayMs) })
        const windows = openings(boundary, policy, slice, midnight, calendar.toISOString().slice(0, 10), calendar.getUTCDay() || 7)
        const relevant = overlapping(active, slice)
        const past = { start: slice.start, end: observed < slice.end ? observed : slice.end }
        const upcoming = { start: observed > slice.start ? observed : slice.start, end: slice.end }
        const weekday = weekdays[(calendar.getUTCDay() || 7) - 1]
        measure(elapsed, past, windows, relevant)
        measure(future, upcoming, windows, relevant)
        measure(weekday.elapsed, past, windows, relevant)
        measure(weekday.future, upcoming, windows, relevant)
        if (!windows.length && !relevant.length) continue
        splitByHour(boundary, slice, (interval, _, hour) => {
          measure(hours[hour].elapsed, intersect(interval, past), windows, relevant)
          measure(hours[hour].future, intersect(interval, upcoming), windows, relevant)
        })
      }
      cursor = period.end
    }
  }
  gap(range.end)
  return { id: room.id, name: room.name, elapsed, future, cancellations }
}

export function calculateUtilization(capture: Capture, metadata: Room[], from: string, to: string) {
  const boundaries = new Map<number, bigint>()
  function boundary(civil: number) {
    const cached = boundaries.get(civil)
    if (cached !== undefined) return cached
    const value = resolveBoundary(civil)
    boundaries.set(civil, value)
    return value
  }
  const range = { start: boundary(Date.parse(from)), end: boundary(Date.parse(to) + dayMs) }
  const observed = instant(capture.observedAt)
  const weekdays = breakdown(7)
  const hours = breakdown(24)
  const rooms = capture.rooms.map(id => {
    const room = metadata.find(item => item.id === id)
    if (!room) throw new Error('Missing room metadata')
    return calculateRoom(boundary, capture, room, range, observed, weekdays, hours)
  })
  function summarize(group: ReturnType<typeof breakdown>[number]) {
    function metrics(value: ReturnType<typeof bucket>) {
      const { missing, ...result } = present(value)
      return { ...result, incomplete: missing.length > 0 }
    }
    return { elapsed: metrics(group.elapsed), future: metrics(group.future), cancellations: group.cancellations }
  }
  return {
    weekdays: weekdays.map((group, index) => ({ weekday: index + 1, ...summarize(group) })),
    hours: hours.map((group, hour) => ({ hour, ...summarize(group) })),
    from, to, observedAt: capture.observedAt,
    rooms: rooms.map(room => ({ ...room, elapsed: present(room.elapsed), future: present(room.future) })),
    total: {
      elapsed: combine(rooms.map(room => room.elapsed)),
      future: combine(rooms.map(room => room.future)),
      cancellations: rooms.reduce((sum, room) => sum + room.cancellations, 0),
    },
  }
}
