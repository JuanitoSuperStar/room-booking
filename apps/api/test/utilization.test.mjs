import test from 'node:test'
import assert from 'node:assert/strict'
import { calculateUtilization } from '../dist/reports/utilization.js'

const date = '2030-01-07'
const at = time => date + 'T' + time + '-04:00'
const midnight = at('00:00:00')
const policy = (room_id, startTime = '08:00', endTime = '18:00') => ({
  room_id, coverage_start: midnight, effective_at: midnight, version: 1,
  active: true, weekly: [{ weekday: 1, windows: [{ startTime, endTime }] }], closures: [],
})
const booking = (room_id, start, end, canceled = false) => ({
  room_id, starts_at: at(start), ends_at: at(end), canceled,
})
function report(policies, bookings = [], options = {}) {
  const rooms = [...new Set(policies.map(p => p.room_id))]
  const coverage = rooms.map(room_id => ({ room_id, started_at: midnight, ended_at: null }))
  const capture = { rooms, policies, bookings, coverage, observedAt: at('23:00:00'), ...options }
  return calculateUtilization(capture, rooms.map(id => ({ id, name: 'Renamed', createdAt: options.createdAt ?? null })), date, date)
}

test('overlapping maintenance counts once and retained time stays outside utilization', () => {
  const room = policy('a')
  room.closures = [
    { date, startMinute: 720, endMinute: 810 },
    { date, startMinute: 780, endMinute: 840 },
  ]
  const { elapsed } = report([room], [booking('a', '08:00:00', '12:30:00'), booking('a', '14:00:00', '16:00:00')]).total
  assert.deepEqual(elapsed, { openMinutes: 480, reservedMinutes: 360, retainedMinutes: 30, utilization: 0.75, missing: [] })
})

test('aggregate by minutes, count a move at its destination and cancellations by final start', () => {
  const result = report([policy('a', '08:00', '09:00'), policy('b', '08:00', '11:00')], [
    booking('a', '08:00:00', '09:00:00'), booking('b', '09:00:00', '10:00:00'),
    booking('b', '10:00:00', '11:00:00', true),
    { ...booking('a', '00:00:00', '01:00:00', true), starts_at: '2030-01-06T23:30:00-04:00' },
  ])
  assert.equal(result.total.elapsed.utilization, 0.5)
  assert.equal(result.total.cancellations, 1)
  assert.equal(result.rooms[1].cancellations, 1)
})

test('midday changes preserve morning hours and the current label', () => {
  const { rooms } = report([policy('a'), {
    ...policy('a', '14:00'), effective_at: at('12:00:00'), version: 2,
  }])
  assert.equal(rooms.length, 1)
  assert.equal(rooms[0].name, 'Renamed')
  assert.equal(rooms[0].elapsed.openMinutes, 480)
})

test('ongoing bookings split at the observation instant to the microsecond', () => {
  const result = report([policy('a')], [booking('a', '11:00:00', '13:00:00')], {
    observedAt: at('12:00:00.000001'),
  })
  assert.equal(result.total.elapsed.reservedMinutes, 3600000001 / 60000000)
  assert.equal(result.total.future.reservedMinutes, 3599999999 / 60000000)
})

test('unknown migration history and recovery gaps withhold rates, unlike known creation', () => {
  const noon = at('12:00:00')
  const room = { ...policy('a'), coverage_start: noon, effective_at: noon }
  const coverage = [{ room_id: 'a', started_at: noon, ended_at: null }]
  const unknown = report([room], [], { coverage }).total.elapsed
  assert.equal(unknown.openMinutes, 360)
  assert.equal(unknown.utilization, null)
  assert.equal(unknown.missing.length, 1)
  assert.equal(report([room], [], { coverage, createdAt: noon }).total.elapsed.utilization, 0)
  const recovered = report([policy('a'), room], [], {
    coverage: [{ room_id: 'a', started_at: midnight, ended_at: at('10:00:00') }, ...coverage],
  }).total.elapsed
  assert.equal(recovered.openMinutes, 480)
  assert.equal(recovered.utilization, null)
})

test('inactive periods and tied revisions respect half-open boundaries', () => {
  const room = policy('a')
  const changes = [
    room,
    { ...room, effective_at: at('11:59:59.999999'), version: 2, active: false },
    { ...room, effective_at: at('12:00:00.000001'), version: 3, active: false },
    { ...room, effective_at: at('12:00:00.000001'), version: 4 },
  ]
  assert.equal(report(changes).total.elapsed.openMinutes, 599.9999999666667)
  assert.equal(report([{ ...room, active: false }]).total.elapsed.utilization, null)
})

function historical(date, weekday, windows, closures = [], bookings = []) {
  const room = {
    ...policy('a'), weekly: [{ weekday, windows: windows.map(([startTime, endTime]) => ({ startTime, endTime })) }], closures,
    coverage_start: '1900-01-01T00:00:00Z', effective_at: '1900-01-01T00:00:00Z',
  }
  const capture = {
    observedAt: '2030-01-01T00:00:00Z', rooms: ['a'], policies: [room],
    coverage: [{ room_id: 'a', started_at: room.coverage_start, ended_at: null }], bookings,
  }
  return calculateUtilization(capture, [{ id: 'a', name: 'Room', createdAt: null }], date, date).total.elapsed
}

test('historical La Paz offsets include seconds and use later transition boundaries', () => {
  const historicalDay = historical('1931-01-01', 4, [['00:00', '01:00']], [], [{
    room_id: 'a', starts_at: '1931-01-01T04:32:36Z', ends_at: '1931-01-01T05:32:36Z', canceled: false,
  }])
  assert.equal(historicalDay.reservedMinutes, 60)
  assert.equal(historicalDay.openMinutes, 60)
  assert.equal(historical('1931-10-15', 4, [['00:00', '02:00']]).openMinutes, 60)
  const overlap = historical('1931-10-15', 4, [['00:00', '00:30'], ['01:00', '01:30']], [], [{
    room_id: 'a', starts_at: '1931-10-15T04:32:36Z', ends_at: '1931-10-15T05:02:36Z', canceled: false,
  }])
  assert.equal(overlap.openMinutes, 30)
  assert.equal(overlap.reservedMinutes, 30)
  assert.equal(historical('1932-03-20', 7, [['23:00', '24:00']]).openMinutes, 87.4)
  assert.equal(historical('1932-03-20', 7, [['23:00', '24:00']], [
    { date: '1932-03-20', startMinute: 1410, endMinute: 1430 },
  ]).openMinutes, 40)
})

test('report filters require valid inclusive dates and a unique bounded room scope', async () => {
  const { parseReportQuery } = await import('../dist/reports/reports.controller.js')
  const path = '/api/admin/reports/utilization?from=2024-01-01&to=2024-12-31'
  assert.deepEqual(parseReportQuery(path), { from: '2024-01-01', to: '2024-12-31', rooms: null })
  assert.deepEqual(parseReportQuery(path + '&roomId=A&roomId=B').rooms, ['A', 'B'])
  const rooms = Array.from({ length: 100 }, (_, index) => '&roomId=' + index).join('')
  assert.equal(parseReportQuery(path + rooms).rooms.length, 100)
  for (const suffix of ['&roomId=', '&roomId=..', '&roomId=%FF', '&roomId=A&roomId=A', '&roomId[]=A',
    '&from=2024-01-01', '&unknown=1', rooms + '&roomId=100']) {
    assert.throws(() => parseReportQuery(path + suffix), { status: 400 })
  }
  for (const dates of ['from=2024-01-01', 'from=2024-01-01&to=2025-01-01', 'from=2024-02-30&to=2024-03-01',
    'from=2024-01-02&to=2024-01-01', 'from=0000-01-01&to=0000-01-01']) {
    assert.throws(() => parseReportQuery('/api/admin/reports/utilization?' + dates), { status: 400 })
  }
})

test('report capture retries once in a fresh transaction and never exposes failed input', async () => {
  const { captureReport } = await import('../dist/reports/reports.repository.js')
  const query = { from: date, to: date, rooms: ['a'] }
  async function run(failures, status, attempts) {
    const events = []
    let count = 0
    const pool = {
      async connect() {
        const id = ++count
        return {
          async query(sql) {
            if (sql.startsWith('SET LOCAL')) events.push('bounded')
            if (sql.includes('read_room_utilization')) {
              const code = failures[id - 1]
              if (code) throw Object.assign(new Error('private details'), { code })
              return { rows: [{ input: { id } }] }
            }
            if (['BEGIN', 'ROLLBACK', 'COMMIT'].includes(sql)) events.push(sql)
            return { rowCount: 1 }
          },
          release() { events.push('release') },
        }
      },
    }
    const result = captureReport(pool, {}, query)
    if (status) {
      await assert.rejects(result, error => error.status === status && !JSON.stringify(error.getResponse()).includes('private details'))
    } else assert.deepEqual(await result, { id: attempts })
    assert.equal(count, attempts)
    assert.equal(events.filter(event => event === 'bounded').length, attempts)
    assert.equal(events.filter(event => event === 'release').length, attempts)
    assert.equal(events.filter(event => event === 'COMMIT').length, status ? 0 : 1)
    assert.equal(events.filter(event => event === 'ROLLBACK').length, status ? attempts : attempts - 1)
  }
  await run(['40001'], null, 2)
  await run(['40P01', '40001'], 503, 2)
  await run(['55P03'], 503, 1)
  await run(['57014'], 503, 1)
  await run(['P0001'], 503, 1)
})

test('weekday and hourly breakdowns partition known time, split bookings and withhold incomplete rates', () => {
  const noon = at('12:00:00')
  const room = { ...policy('a'), coverage_start: noon, effective_at: noon }
  const result = report([room], [
    booking('a', '12:30:00', '13:30:00'), booking('a', '15:00:00', '16:00:00', true),
  ], {
    coverage: [{ room_id: 'a', started_at: noon, ended_at: null }], observedAt: at('13:15:00'),
  })
  assert.equal(result.weekdays[0].elapsed.incomplete, true)
  assert.equal(result.weekdays[0].elapsed.utilization, null)
  assert.equal(result.weekdays[0].future.incomplete, false)
  assert.equal(result.hours[11].elapsed.incomplete, true)
  assert.equal(result.hours[12].elapsed.utilization, 0.5)
  assert.equal(result.hours[13].elapsed.reservedMinutes, 15)
  assert.equal(result.hours[13].future.reservedMinutes, 15)
  assert.equal(result.hours[15].cancellations, 1)
  for (const period of ['elapsed', 'future']) {
    for (const groups of [result.weekdays, result.hours]) {
      for (const metric of ['openMinutes', 'reservedMinutes', 'retainedMinutes']) {
        assert.equal(groups.reduce((sum, group) => sum + group[period][metric], 0), result.total[period][metric])
      }
    }
  }
})

test('exports preserve the displayed report across subsequent changes and expire with the original session', async () => {
  const { ReportCache, reportCsv } = await import('../dist/reports/report-export.js')
  let now = 1_000_000
  const cache = new ReportCache(() => now)
  const actor = { employeeId: 'admin', generation: 2, sessionId: 'current' }
  const result = { ...report([policy('a')], [booking('a', '08:00:00', '09:00:00')]), scope: 'all' }
  result.rooms[0].name = '  =SUM(1,"2")'
  const { reportId } = cache.store(actor, result)
  const csv = reportCsv(cache.read(actor, reportId))
  assert.ok(csv.includes('"\'  =SUM(1,""2"")"'))
  assert.ok(csv.includes('"600.00","60.00","0.00","10.00"'))
  assert.ok(csv.includes('"Weekday 1"'))
  assert.ok(csv.includes('"Hour 08"'))
  result.rooms[0].name = 'Changed'
  result.total.elapsed.openMinutes = 0
  assert.equal(reportCsv(cache.read(actor, reportId)), csv)
  for (const change of [{ employeeId: 'other' }, { generation: 3 }, { sessionId: 'different' }]) {
    assert.throws(() => cache.read({ ...actor, ...change }, reportId), { status: 410 })
  }
  now += 299_999
  assert.equal(reportCsv(cache.read(actor, reportId)), csv)
  now++
  assert.throws(() => cache.read(actor, reportId), { status: 410 })
  const ids = Array.from({ length: 4 }, () => cache.store(actor, result).reportId)
  assert.throws(() => cache.read(actor, ids[0]), { status: 410 })
  assert.equal(cache.read(actor, ids[3]).rooms[0].name, 'Changed')
})

test('CSV includes coverage gaps and neutralizes spreadsheet prefixes', async () => {
  const { reportCsv } = await import('../dist/reports/report-export.js')
  const noon = at('12:00:00')
  const room = { ...policy('a'), coverage_start: noon, effective_at: noon }
  const result = { ...report([room], [], { coverage: [{ room_id: 'a', started_at: noon, ended_at: null }] }), scope: 'selected' }
  const [gap] = result.rooms[0].elapsed.missing
  for (const prefix of ['=', '+', '-', '@', '\t=']) {
    result.rooms[0].name = prefix + 'room'
    const csv = reportCsv(result)
    assert.ok(csv.includes('"\'' + prefix + 'room"'))
    assert.ok(csv.includes('"' + gap.startEpochMicroseconds + '","' + gap.endEpochMicroseconds + '"'))
    assert.ok(csv.includes('"Incomplete"'))
  }
})
