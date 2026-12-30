import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import { deleteFixtureSeries } from '../../../tests/room-fixtures.mjs'

const connectionString = process.env.DATABASE_URL
if (!connectionString) throw new Error('DATABASE_URL is required for database tests.')

const pool = new pg.Pool({ connectionString })
after(() => pool.end())

test('the demo seed leaves the three configured rooms', async () => {
  const { rows } = await pool.query("SELECT id, name FROM rooms WHERE id IN ('room-andes','room-sajama','room-tunari') ORDER BY id")
  assert.deepEqual(rows, [
    { id: 'room-andes', name: 'Andes' },
    { id: 'room-sajama', name: 'Sajama' },
    { id: 'room-tunari', name: 'Tunari' },
  ])
})

test('an employee identity is unique within its OIDC issuer', async () => {
  const client = await pool.connect()
  const insertEmployee = (issuer, subject) => client.query(
    'INSERT INTO employees (oidc_issuer, oidc_subject) VALUES ($1, $2) RETURNING id',
    [issuer, subject],
  )
  const issuer = 'https://identity.example.test/realms/room-booking'
  const otherIssuer = 'https://other-identity.example.test/realms/room-booking'

  try {
    await client.query('BEGIN')
    const first = await insertEmployee(issuer, 'employee-one')
    const second = await insertEmployee(issuer, 'employee-two')
    const other = await insertEmployee(otherIssuer, 'employee-one')
    assert.equal(new Set([first.rows[0].id, second.rows[0].id, other.rows[0].id]).size, 3)
    await assert.rejects(insertEmployee(issuer, 'employee-one'), {
      code: '23505',
      constraint: 'employees_oidc_identity_unique',
    })
  } finally {
    try {
      await client.query('ROLLBACK')
    } finally {
      client.release()
    }
  }
})

async function createBookingFixtures(t) {
  const employeeId = randomUUID()
  const otherEmployeeId = randomUUID()
  const roomId = `test-${randomUUID()}`
  const otherRoomId = `test-${randomUUID()}`

  const fixtureRooms = [roomId, otherRoomId]

  t.after(async () => {
    const series = await pool.query('SELECT id FROM booking_series WHERE employee_id=$1', [employeeId])
    for (const row of series.rows) await deleteFixtureSeries(pool, row.id)
    await pool.query('DELETE FROM domain_audit WHERE actor_id=$1', [employeeId])
    await pool.query('DELETE FROM domain_commands WHERE actor_id=$1', [employeeId])
    await pool.query('DELETE FROM bookings WHERE room_id = ANY($1::text[])', [fixtureRooms])
    await pool.query('DELETE FROM rooms WHERE id = ANY($1::text[])', [fixtureRooms])
    await pool.query('DELETE FROM room_policy_history WHERE room_id = ANY($1::text[])', [fixtureRooms])
    await pool.query('DELETE FROM room_policy_coverage WHERE room_id = ANY($1::text[])', [fixtureRooms])
    await pool.query("DELETE FROM app_sessions WHERE sess->>'employeeId' IN ($1, $2)", [employeeId, otherEmployeeId])
    await pool.query('DELETE FROM employees WHERE id IN ($1, $2)', [employeeId, otherEmployeeId])
  })

  await pool.query(
    `INSERT INTO employees (id, oidc_issuer, oidc_subject)
     VALUES ($1, $3, $1::uuid::text), ($2, $3, $2::uuid::text)`,
    [employeeId, otherEmployeeId, 'https://identity.example.test/realms/room-booking'],
  )
  await pool.query(
    "INSERT INTO rooms (id, name) VALUES ($1, 'Test room'), ($2, 'Other test room')",
    [roomId, otherRoomId],
  )
  async function session(id) {
    const actor = { employeeId: id, sessionId: randomUUID(), generation: 0, role: 'employee',
      expiresAt: Date.now() + 3600000, issuer: 'https://identity.example.test/realms/room-booking', subject: id }
    await pool.query("UPDATE employees SET access_role='employee' WHERE id=$1", [id])
    await pool.query("INSERT INTO app_sessions(sid,sess,expire) VALUES($1,$2,clock_timestamp()+interval '1 hour')",
      [actor.sessionId, { ...actor, verified: true, roles: ['employee'] }])
    return actor
  }
  return { employeeId, otherEmployeeId, roomId, otherRoomId, fixtureRooms, actor: await session(employeeId), otherActor: await session(otherEmployeeId) }
}

function insertBooking(client, roomId, employeeId, start, end) {
  return client.query(
    `INSERT INTO bookings (room_id, employee_id, starts_at, ends_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT ON CONSTRAINT bookings_no_room_overlap DO NOTHING
     RETURNING id`,
    [roomId, employeeId, `2030-01-07T${start}:00-04:00`, `2030-01-07T${end}:00-04:00`],
  )
}

async function waitForBlockingTransaction(transaction, waitingPid, blockerPid = null) {
  const deadline = performance.now() + 5_000
  while (performance.now() < deadline) {
    const { rows: [{ blocked }] } = await transaction.query(
      'SELECT COALESCE($2::int, pg_backend_pid()) = ANY(pg_blocking_pids($1)) AS blocked',
      [waitingPid, blockerPid],
    )
    if (blocked) return
    await delay(20)
  }
  assert.fail('The expected transaction did not block.')
}

test('concurrent overlapping inserts persist only one booking', async (t) => {
  const { employeeId, otherEmployeeId, roomId, actor, otherActor } = await createBookingFixtures(t)
  const first = new pg.Client({ connectionString, statement_timeout: 10_000 })
  const second = new pg.Client({ connectionString, statement_timeout: 10_000 })

  try {
    await Promise.all([first.connect(), second.connect()])
    const { rows: [{ pid: secondPid }] } = await second.query('SELECT pg_backend_pid() AS pid')
    await first.query('BEGIN')
    const { rows: inserted } = await insertBooking(first, roomId, employeeId, '10:00', '11:00')
    assert.equal(inserted.length, 1)

    const overlapping = insertBooking(second, roomId, otherEmployeeId, '10:30', '11:30')
      .then(({ rows }) => rows, (error) => error)

    // Wait for PostgreSQL to report contention before allowing the first insert to commit.
    await waitForBlockingTransaction(first, secondPid)
    await first.query('COMMIT')
    assert.deepEqual(await overlapping, [])

    const { rows: persisted } = await pool.query('SELECT id FROM bookings WHERE room_id = $1', [
      roomId,
    ])
    assert.deepEqual(persisted, inserted)
  } finally {
    await Promise.all([first.end(), second.end()])
  }
})

test('bookings can be adjacent, overlap in separate rooms, and reuse a canceled slot', async (t) => {
  const { employeeId, roomId, otherRoomId } = await createBookingFixtures(t)

  const initial = await insertBooking(pool, roomId, employeeId, '10:00', '11:00')
  const adjacent = await insertBooking(pool, roomId, employeeId, '11:00', '11:30')
  const otherRoom = await insertBooking(pool, otherRoomId, employeeId, '10:00', '11:30')
  assert.equal(initial.rowCount, 1)
  assert.equal(adjacent.rowCount, 1)
  assert.equal(otherRoom.rowCount, 1)

  await pool.query('UPDATE bookings SET canceled_at = now() WHERE id = $1', [initial.rows[0].id])
  const replacement = await insertBooking(pool, roomId, employeeId, '10:00', '11:00')
  assert.equal(replacement.rowCount, 1)
  const { rows } = await pool.query('SELECT canceled_at FROM bookings WHERE id = $1', [
    initial.rows[0].id,
  ])
  assert.ok(rows[0].canceled_at instanceof Date)

  await assert.rejects(insertBooking(pool, roomId, employeeId, '14:00', '14:15'), {
    code: '23514',
    constraint: 'bookings_valid_duration',
  })
})

test('cancellation checks the clock after obtaining the owner’s row lock', async t => {
  const { employeeId, otherEmployeeId, roomId, actor, otherActor } = await createBookingFixtures(t)
  const { rows: [{ id }] } = await pool.query(`
    WITH boundary AS (SELECT clock_timestamp() + interval '2 seconds' AS start_at)
    INSERT INTO bookings (room_id, employee_id, starts_at, ends_at)
    SELECT $1, $2, start_at, start_at + interval '30 minutes' FROM boundary
    RETURNING id
  `, [roomId, employeeId])
  const locker = new pg.Client({ connectionString, statement_timeout: 10_000 })
  const canceller = new pg.Client({ connectionString, statement_timeout: 10_000 })

  try {
    await Promise.all([locker.connect(), canceller.connect()])
    const { rows: [{ pid }] } = await canceller.query('SELECT pg_backend_pid() AS pid')
    await locker.query('BEGIN')
    await locker.query('SELECT id FROM bookings WHERE id = $1 FOR UPDATE', [id])
    assert.equal((await locker.query('SELECT starts_at > clock_timestamp() AS future FROM bookings WHERE id = $1', [id])).rows[0].future, true)
    const waiting = canceller.query('SELECT public.cancel_employee_booking($1,$2) AS outcome', [actor, id])
    // The cancellation must wait for the row before the clock reaches its start.
    await waitForBlockingTransaction(locker, pid)
    await locker.query(`
      SELECT pg_sleep(greatest(0, extract(epoch FROM starts_at - clock_timestamp()) + 0.05))
      FROM bookings WHERE id = $1
    `, [id])
    await locker.query('COMMIT')
    assert.deepEqual((await waiting).rows, [{ outcome: 'started' }])
    assert.equal((await pool.query('SELECT canceled_at FROM bookings WHERE id = $1', [id])).rows[0].canceled_at, null)
    assert.deepEqual((await pool.query('SELECT event_type FROM notifications WHERE booking_id = $1', [id])).rows, [{ event_type: 'BOOKING_CONFIRMED' }])
    assert.deepEqual((await pool.query('SELECT public.cancel_employee_booking($1,$2) AS outcome', [otherActor, id])).rows, [{ outcome: 'not_found' }])
  } finally {
    await Promise.all([locker.end(), canceller.end()])
  }
})

test('notification events are transactional, unique and removed with their booking', async t => {
  const { employeeId, otherEmployeeId, roomId, actor, otherActor } = await createBookingFixtures(t)
  const events = id => pool.query('SELECT event_type, read_at FROM notifications WHERE booking_id = $1 ORDER BY event_type', [id])
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows: [rolledBack] } = await insertBooking(client, roomId, employeeId, '09:00', '09:30')
    assert.equal((await client.query('SELECT count(*)::int AS count FROM notifications WHERE booking_id = $1', [rolledBack.id])).rows[0].count, 1)
    await client.query('ROLLBACK')
    assert.equal((await events(rolledBack.id)).rowCount, 0)

    const { rows: [booking] } = await insertBooking(pool, roomId, employeeId, '10:00', '10:30')
    const { rows: [other] } = await insertBooking(pool, roomId, otherEmployeeId, '11:00', '11:30')
    assert.deepEqual((await events(booking.id)).rows, [{ event_type: 'BOOKING_CONFIRMED', read_at: null }])
    await client.query('BEGIN')
    await client.query('SELECT public.cancel_employee_booking($1,$2)', [actor, booking.id])
    assert.equal((await client.query('SELECT count(*)::int AS count FROM notifications WHERE booking_id = $1', [booking.id])).rows[0].count, 2)
    await client.query('ROLLBACK')
    assert.equal((await events(booking.id)).rowCount, 1)

    await pool.query('SELECT public.cancel_employee_booking($1,$2)', [actor, booking.id])
    await pool.query('SELECT public.cancel_employee_booking($1,$2)', [actor, booking.id])
    assert.deepEqual((await events(booking.id)).rows.map(row => row.event_type), ['BOOKING_CANCELED', 'BOOKING_CONFIRMED'])
    await assert.rejects(pool.query("UPDATE notifications SET booking_id=$2 WHERE booking_id=$1 AND event_type='BOOKING_CONFIRMED'",
      [booking.id, other.id]), { code: '23503', constraint: 'notifications_event_ref_fk' })
    await pool.query('SELECT public.read_all_employee_notifications($1)', [employeeId])
    assert.ok((await events(booking.id)).rows.every(row => row.read_at instanceof Date))
    assert.deepEqual((await events(other.id)).rows, [{ event_type: 'BOOKING_CONFIRMED', read_at: null }])
    await pool.query('DELETE FROM bookings WHERE id = $1', [booking.id])
    assert.equal((await events(booking.id)).rowCount, 0)
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
})

test('private history uses exact start and end boundaries and preserves captured room labels', async t => {
  const { roomId, employeeId, otherEmployeeId, actor } = await createBookingFixtures(t)
  await insertBooking(pool, roomId, employeeId, '10:00', '10:30')
  await insertBooking(pool, roomId, otherEmployeeId, '10:30', '11:00')
  await pool.query("UPDATE rooms SET name='Renamed', active=false WHERE id=$1", [roomId])
  const status = async time => {
    const { rows } = await pool.query('SELECT status FROM public.booking_history_rows($1,$2)', [employeeId, '2030-01-07T' + time + '-04:00'])
    return rows.map(row => row.status)
  }
  assert.deepEqual(await status('09:59:59'), ['upcoming'])
  assert.deepEqual(await status('10:00:00'), ['in_progress'])
  assert.deepEqual(await status('10:30:00'), ['completed'])
  const { rows: [{ data }] } = await pool.query('SELECT public.employee_booking_history($1,NULL,NULL,NULL,NULL,1,20) AS data', [actor])
  assert.equal(data.total, 1)
  assert.equal(data.items[0].roomName, 'Test room')
  assert.equal(data.items[0].roomActive, false)
  await pool.query('UPDATE bookings SET canceled_at=now() WHERE employee_id=$1', [employeeId])
  assert.deepEqual(await status('10:30:00'), ['canceled'])
})

test('new rooms receive defaults once and closure exclusions are scoped to a room and date', async t => {
  const { roomId, otherRoomId } = await createBookingFixtures(t)
  const { rows } = await pool.query('SELECT weekday,start_minute,end_minute FROM room_weekly_windows WHERE room_id=$1 ORDER BY weekday', [roomId])
  assert.deepEqual(rows, [1, 2, 3, 4, 5].map(weekday => ({ weekday, start_minute: 480, end_minute: 1080 })))
  const close = (room, start, end) => pool.query(`INSERT INTO room_closures(room_id,date,start_minute,end_minute,kind,reason)
    VALUES ($1,'2030-01-07',$2,$3,'maintenance','Repair display')`, [room, start, end])
  await close(roomId, 480, 540)
  await close(roomId, 540, 600)
  await close(otherRoomId, 480, 540)
  await assert.rejects(close(roomId, 510, 570), { code: '23P01' })
  await assert.rejects(close(roomId, 605, 630), { code: '23514' })
  await pool.query('DELETE FROM room_weekly_windows WHERE room_id=$1', [roomId])
  await pool.query("INSERT INTO rooms(id,name) VALUES ($1,'Test room') ON CONFLICT DO NOTHING", [roomId])
  assert.equal((await pool.query('SELECT * FROM room_weekly_windows WHERE room_id=$1', [roomId])).rowCount, 0)
})

test('the last supported date excludes bookings ending in year 10000', async t => {
  const { actor, roomId } = await createBookingFixtures(t)
  await pool.query('UPDATE room_weekly_windows SET end_minute=1440 WHERE room_id=$1 AND weekday=5', [roomId])
  const date = '9999-12-31'
  const { rows: [{ agenda }] } = await pool.query('SELECT public.room_availability($1,$2,$3) AS agenda', [actor, roomId, date])
  assert.equal(agenda.openWindows[0].endTime, '23:30')
  assert.equal(agenda.slots.at(-1).status, 'closed')
  assert.equal(agenda.slots.at(-2).status, 'available')
  const book = start => pool.query('SELECT public.create_employee_booking($1,$2,$3,$4,30,NULL)', [actor, roomId, date, start])
  await assert.rejects(book('23:30'), { message: 'INVALID_BOOKING' })
  await book('23:00')
})

test('room policy history is private and captures defaults, closures and lifecycle changes once', async t => {
  const { actor, roomId } = await createBookingFixtures(t)
  actor.role = 'administrator'
  await pool.query("UPDATE employees SET access_role='administrator' WHERE id=$1", [actor.employeeId])
  await pool.query('UPDATE app_sessions SET sess=$2 WHERE sid=$1',
    [actor.sessionId, { ...actor, verified: true, assurance: '2', roles: ['employee', 'administrator'] }])
  const history = async () => (await pool.query(
    'SELECT version,name,active,weekly,closures FROM room_policy_history WHERE room_id=$1 ORDER BY version', [roomId])).rows
  const [initial] = await history()
  assert.equal(initial.weekly.length, 7)
  assert.deepEqual(initial.weekly[0].windows, [{ startTime: '08:00', endTime: '18:00' }])
  assert.deepEqual(initial.closures, [])
  const { rows: [coverage] } = await pool.query(`SELECT origin,started_at=effective_at AS baseline
    FROM room_policy_coverage JOIN room_policy_history USING(room_id) WHERE room_id=$1`, [roomId])
  assert.deepEqual(coverage, { origin: 'creation', baseline: true })

  for (const role of ['room_booking_app', 'room_booking_mail']) {
    const { rows: [grants] } = await pool.query(`SELECT
      has_table_privilege($1,'public.room_policy_history','SELECT,INSERT,UPDATE,DELETE') AS history,
      has_table_privilege($1,'public.room_policy_coverage','SELECT,INSERT,UPDATE,DELETE') AS coverage,
      has_function_privilege($1,'public.record_room_policy(text,timestamptz,text)','EXECUTE') AS capture`, [role])
    assert.deepEqual(grants, { history: false, coverage: false, capture: false })
  }

  const schedule = async (change, key = randomUUID()) => {
    const { rows: [{ preview }] } = await pool.query('SELECT public.preview_room_schedule($1,$2,$3) AS preview', [actor, roomId, change])
    const { rows: [{ receipt }] } = await pool.query('SELECT public.apply_room_schedule($1,$2,$3,$4,$5,$6,$7) AS receipt',
      [actor, key, 'a'.repeat(64), roomId, change, preview.digest, preview.expiresAtMs])
    return receipt
  }
  const reason = 'Private maintenance note'
  const closure = { date: '2030-01-07', startTime: '12:00', endTime: '14:00', kind: 'maintenance', reason }
  const created = await schedule({ ...closure, version: 1, action: 'closure_create' })
  const closureId = created.body.closure.id
  await schedule({ ...closure, closureId, endTime: '15:00', version: 2, action: 'closure_update' })
  await schedule({ closureId, reason, version: 3, action: 'closure_delete' })

  const command = (action, data, key, impact) => pool.query('SELECT public.apply_room_command($1,$2,$3,$4,$5,$6,$7,$8)',
    [actor, key, 'b'.repeat(64), action, roomId, data, impact?.digest, impact?.expiresAtMs])
  const key = randomUUID()
  await command('edit', { version: 4, name: 'Renamed' }, key)
  await command('edit', { version: 4, name: 'Renamed' }, key)
  const { rows: [{ preview }] } = await pool.query('SELECT public.preview_room_deactivation($1,$2,$3) AS preview', [actor, roomId, 5])
  await command('status', { version: 5, active: false, reason }, randomUUID(), preview)
  await command('status', { version: 6, active: true, reason }, randomUUID())
  const snapshots = await history()
  assert.deepEqual(snapshots.map(row => row.version), [1, 2, 3, 4, 5, 6, 7])
  assert.deepEqual(snapshots[1].closures, [{ date: closure.date, startMinute: 720, endMinute: 840 }])
  assert.equal(snapshots[2].closures[0].endMinute, 900)
  assert.deepEqual(snapshots[3].closures, [])
  assert.equal(snapshots[3].name, initial.name)
  assert.equal(snapshots[4].name, 'Renamed')
  assert.deepEqual(snapshots.slice(-2).map(row => row.active), [false, true])

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("UPDATE room_policy_history SET effective_at='infinity' WHERE room_id=$1 AND version=7", [roomId])
    await client.query('SAVEPOINT before_change')
    const failedKey = randomUUID()
    await assert.rejects(client.query('SELECT public.apply_room_command($1,$2,$3,$4,$5,$6,NULL,NULL)',
      [actor, failedKey, 'c'.repeat(64), 'edit', roomId, { version: 7, name: 'Failed' }]), /clock regression/)
    await client.query('ROLLBACK TO before_change')
    assert.equal((await client.query('SELECT version FROM rooms WHERE id=$1', [roomId])).rows[0].version, 7)
    for (const table of ['domain_commands', 'domain_audit']) {
      assert.equal((await client.query('SELECT 1 FROM ' + table + ' WHERE operation_id=$1', [failedKey])).rowCount, 0)
    }
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
})

test('an expired schedule preview cannot commit and competing edits share the room version', async t => {
  const { actor, roomId } = await createBookingFixtures(t)
  actor.role = 'administrator'
  await pool.query("UPDATE employees SET access_role='administrator' WHERE id=$1", [actor.employeeId])
  await pool.query('UPDATE app_sessions SET sess=$2 WHERE sid=$1',
    [actor.sessionId, { ...actor, verified: true, assurance: '2', roles: ['employee', 'administrator'] }])
  const change = { version: 1, action: 'weekly', reason: 'Closed for renovations',
    weekly: Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, windows: [] })) }
  const { rows: [{ preview }] } = await pool.query('SELECT public.preview_room_schedule($1,$2,$3) AS preview', [actor, roomId, change])
  const apply = (expiry, key = randomUUID()) => pool.query('SELECT public.apply_room_schedule($1,$2,$3,$4,$5,$6,$7) AS receipt',
    [actor, key, 'a'.repeat(64), roomId, change, preview.digest, expiry])
  await assert.rejects(apply(1), { message: 'IMPACT_CHANGED' })
  const outcomes = await Promise.allSettled([apply(preview.expiresAtMs), apply(preview.expiresAtMs)])
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(outcomes.find(result => result.status === 'rejected').reason.message, 'STALE_ROOM')
  assert.equal((await pool.query('SELECT version FROM rooms WHERE id=$1', [roomId])).rows[0].version, 2)
  const { rows: versions } = await pool.query('SELECT version,weekly FROM room_policy_history WHERE room_id=$1 ORDER BY version', [roomId])
  assert.deepEqual(versions.map(row => row.version), [1, 2])
  assert.deepEqual(versions[1].weekly, change.weekly)
  assert.equal((await pool.query('SELECT * FROM room_weekly_windows WHERE room_id=$1', [roomId])).rowCount, 0)
})

const moveSql = 'SELECT public.reschedule_employee_booking($1,$2,$3,$4,1,$5,$6,$7,30) AS booking'

async function moveFixture(t, cutoff = false, bind = false) {
  const fixture = await createBookingFixtures(t)
  const { actor, employeeId, roomId, otherRoomId } = fixture
  if (bind) await bindMailbox(employeeId)
  const { rows: [original] } = cutoff
    ? await pool.query(`INSERT INTO bookings (room_id,employee_id,starts_at,ends_at)
        SELECT $1,$2,start,start+interval '30 minutes' FROM (SELECT clock_timestamp()+interval '2 seconds' AS start) times
        RETURNING id`, [roomId, employeeId])
    : await insertBooking(pool, roomId, employeeId, '09:00', '09:30')
  const { rows: [confirmation] } = await pool.query(
    'UPDATE notifications SET read_at=clock_timestamp() WHERE booking_id=$1 RETURNING id,read_at', [original.id])
  const params = [actor, randomUUID(), 'a'.repeat(64), original.id, otherRoomId, '2030-01-07', '10:00']
  const verify = async (expected, canceled = false) => {
    const { rows: [state] } = await pool.query(`SELECT room_id,version,canceled_at,
      (SELECT count(*)::int FROM domain_commands WHERE actor_id=$2) AS receipts,
      (SELECT count(*)::int FROM booking_events WHERE booking_id=$1) AS events,
      (SELECT count(*)::int FROM notifications WHERE booking_id=$1) AS notifications
      FROM bookings WHERE id=$1`, [original.id, employeeId])
    assert.equal(state.room_id, expected ? otherRoomId : roomId)
    assert.equal(!!state.canceled_at, canceled)
    assert.equal(state.receipts, expected)
    assert.equal(state.version, 1 + expected + Number(canceled))
    assert.equal(state.events, state.version)
    assert.equal(state.notifications, state.version)
    const { rows } = await pool.query('SELECT id,read_at FROM notifications WHERE id=$1', [confirmation.id])
    assert.deepEqual(rows, [confirmation])
  }
  return { ...fixture, params, id: original.id, verify }
}

async function waitForMove(params, hold, beforeCommit, sql = moveSql) {
  const locker = await pool.connect()
  const mover = await pool.connect()
  try {
    await locker.query('BEGIN')
    await hold(locker)
    const { rows: [{ pid }] } = await mover.query('SELECT pg_backend_pid() AS pid')
    const waiting = mover.query(sql, params).then(result => result.rows[0].booking, error => error)
    await waitForBlockingTransaction(locker, pid)
    await beforeCommit?.(locker)
    await locker.query('COMMIT')
    return await waiting
  } finally {
    await locker.query('ROLLBACK')
    locker.release()
    mover.release()
  }
}

test('reschedule waits for a cancellation and rolls back its command and event', async t => {
  const { actor, id, params, verify } = await moveFixture(t)
  const result = await waitForMove(params, client => client.query('SELECT public.cancel_employee_booking($1,$2)', [actor, id]))
  assert.equal(result.message, 'STALE_BOOKING')
  await verify(0, true)
})

test('reschedule rechecks the destination after a concurrent closure', async t => {
  const { otherRoomId, params, verify } = await moveFixture(t)
  const result = await waitForMove(params, async client => {
    await client.query('SELECT id FROM rooms WHERE id=$1 FOR UPDATE', [otherRoomId])
    await client.query(`INSERT INTO room_closures(room_id,date,start_minute,end_minute,kind,reason)
      VALUES($1,'2030-01-07',600,630,'maintenance','Display repair')`, [otherRoomId])
  })
  assert.equal(result.message, 'ROOM_CLOSED')
  await verify(0)
})

test('reschedule preserves the original when a competing creation commits first', async t => {
  const { otherActor, otherRoomId, params, verify } = await moveFixture(t)
  const result = await waitForMove(params, client => client.query(
    "SELECT public.create_employee_booking($1,$2,'2030-01-07','10:00',30,NULL)", [otherActor, otherRoomId]))
  assert.equal(result.code, '23P01')
  await verify(0)
})

test('same-key reschedules replay one receipt and preserve the confirmation read timestamp', async t => {
  const { params, verify } = await moveFixture(t)
  const result = await waitForMove(params, async client => {
    const { rows: [saved] } = await client.query(moveSql, params)
    assert.equal(saved.booking.version, 2)
  })
  assert.equal(result.version, 2)
  assert.deepEqual(result, (await pool.query(moveSql, params)).rows[0].booking)
  await verify(1)
})

test('reschedule checks the original start after waiting for its booking lock', async t => {
  const { id, params, verify } = await moveFixture(t, true)
  const result = await waitForMove(params, client => client.query('SELECT id FROM bookings WHERE id=$1 FOR UPDATE', [id]),
    client => client.query("SELECT pg_sleep(greatest(0, extract(epoch FROM starts_at-clock_timestamp()) + 0.05)) FROM bookings WHERE id=$1", [id]))
  assert.equal(result.message, 'BOOKING_STARTED')
  await verify(0)
})

test('administrative cancellation preserves private titles, records one actor event and replays once', async t => {
  const { actor, otherActor, roomId, otherEmployeeId } = await createBookingFixtures(t)
  actor.role = 'administrator'
  await pool.query("UPDATE employees SET access_role='administrator' WHERE id=$1", [actor.employeeId])
  await pool.query('UPDATE app_sessions SET sess=$2 WHERE sid=$1',
    [actor.sessionId, { ...actor, verified: true, assurance: '2', roles: ['employee', 'administrator'] }])
  const { rows: [{ id }] } = await pool.query(`INSERT INTO bookings(room_id,employee_id,starts_at,ends_at,title)
    VALUES ($1,$2,'2030-01-07 10:00-04','2030-01-07 10:30-04','Private topic') RETURNING id`, [roomId, otherEmployeeId])
  await pool.query('UPDATE rooms SET active=false WHERE id=$1', [roomId])
  await pool.query('UPDATE employees SET access_blocked=true WHERE id=$1', [otherEmployeeId])
  const detail = subject => pool.query('SELECT public.admin_booking_detail($1,$2) AS data', [subject,id])
  await assert.rejects(detail(otherActor), { message: 'AUTHENTICATION_REQUIRED' })
  const { rows: [{ data: before }] } = await detail(actor)
  assert.equal(before.status, 'upcoming')
  assert.ok(!Object.hasOwn(before, 'title'))
  const params = [actor, randomUUID(), 'f'.repeat(64), id, 1, 'Room maintenance']
  const cancel = () => pool.query('SELECT public.admin_cancel_booking($1,$2,$3,$4,$5,$6) AS data', params)
  const [first, replay] = await Promise.all([cancel(), cancel()])
  assert.deepEqual(first.rows, replay.rows)
  assert.equal(first.rows[0].data.status, 'canceled')
  assert.equal(first.rows[0].data.version, 2)
  const { rows: events } = await pool.query(`SELECT e.actor_id,e.actor_kind,e.canceled_by_administration
    FROM booking_events e JOIN notifications n ON n.event_id=e.id
    WHERE e.booking_id=$1 AND e.type='BOOKING_CANCELED'`, [id])
  assert.deepEqual(events, [{ actor_id: actor.employeeId, actor_kind: 'administrator', canceled_by_administration: true }])
  const { rows: [{ data: audit }] } = await pool.query(`SELECT public.admin_audit_list(
    $1,'booking','cancel',$2,$3,'completed',NULL,NULL,1,20) AS data`, [actor, actor.employeeId, id])
  assert.equal(audit.total, 1)
  assert.equal(audit.items[0].summary.beforeStatus, 'upcoming')
  assert.ok(!JSON.stringify([audit, first.rows]).includes('Private topic'))
  params[1] = randomUUID()
  await assert.rejects(cancel(), { message: 'ACTION_UNAVAILABLE' })
})

test('user audit shows completed email changes without exposing addresses or treating intentions as changes', async t => {
  const { actor, otherEmployeeId } = await createBookingFixtures(t)
  actor.role = 'administrator'
  await pool.query("UPDATE employees SET access_role='administrator' WHERE id=$1", [actor.employeeId])
  await pool.query('UPDATE app_sessions SET sess=$2 WHERE sid=$1',
    [actor.sessionId, { ...actor, verified: true, assurance: '2', roles: ['employee', 'administrator'] }])
  t.after(() => pool.query('DELETE FROM management_audit WHERE actor_id=$1', [actor.employeeId]))
  const address = 'private@example.test'
  const details = { fields: ['email', 'emailVerified', 'requiredActions'], email: address }
  await pool.query(`INSERT INTO management_audit(operation_id,actor_id,target_id,action,event,reason,details)
    VALUES ($1,$2,NULL,'create','intent',NULL,NULL),
      ($3,$2,$4,'profile','completion',$5,$6),
      ($7,$2,$4,'profile','failure',$5,$6),
      ($8,$2,$4,'create','completion',$5,$6),
      ($9,$2,$4,$5,$5,$5,$6),
      ($10,$2,$4,'profile','recovery',NULL,NULL)`,
    [randomUUID(), actor.employeeId, randomUUID(), otherEmployeeId, address, details, randomUUID(), randomUUID(), randomUUID(), randomUUID()])
  const { rows: [{ data }] } = await pool.query(`SELECT public.admin_audit_list(
    $1,'user',NULL,$2,NULL,NULL,NULL,NULL,1,20) AS data`, [actor, actor.employeeId])
  assert.equal(data.total, 6)
  assert.equal(data.items.find(item => item.action === 'redacted').outcome, 'redacted')
  assert.ok(!Object.hasOwn(data.items.find(item => item.outcome === 'recovery').summary, 'emailChanged'))
  assert.equal(data.items.find(item => item.outcome === 'intent').targetId, null)
  assert.deepEqual(data.items.filter(item => item.summary.emailChanged).map(item => [item.action, item.outcome]),
    [['profile', 'completed']])
  assert.ok(!JSON.stringify(data).includes(address))
})

const adminCancelSql = 'SELECT public.admin_cancel_booking($1,$2,$3,$4,1,$5) AS booking'

async function adminCancelFixture(t, cutoff = false, bind = false) {
  const fixture = await moveFixture(t, cutoff, bind)
  const { otherActor: admin, id } = fixture
  admin.role = 'administrator'
  await pool.query("UPDATE employees SET access_role='administrator' WHERE id=$1", [admin.employeeId])
  await pool.query('UPDATE app_sessions SET sess=$2 WHERE sid=$1',
    [admin.sessionId, { ...admin, verified: true, assurance: '2', roles: ['employee', 'administrator'] }])
  t.after(async () => {
    await pool.query('DELETE FROM domain_audit WHERE actor_id=$1', [admin.employeeId])
    await pool.query('DELETE FROM domain_commands WHERE actor_id=$1', [admin.employeeId])
  })
  const params = [admin, randomUUID(), 'b'.repeat(64), id, 'Room maintenance']
  const verifyRollback = async () => {
    await fixture.verify(0)
    const { rows: [counts] } = await pool.query(`SELECT
      (SELECT count(*)::int FROM domain_audit WHERE actor_id=$1) AS audits,
      (SELECT count(*)::int FROM domain_commands WHERE actor_id=$1) AS commands`, [admin.employeeId])
    assert.deepEqual(counts, { audits: 0, commands: 0 })
  }
  return { ...fixture, admin, params, verifyRollback }
}

test('administrative cancellation rechecks the actor after a pending demotion or session expiry', async t => {
  for (const change of ['demotion', 'expiry']) {
    const { admin, params, verifyRollback } = await adminCancelFixture(t)
    const result = await waitForMove(params, async client => {
      if (change === 'demotion') {
        await client.query("UPDATE employees SET access_role='employee',access_generation=access_generation+1 WHERE id=$1", [admin.employeeId])
      } else {
        await client.query("UPDATE app_sessions SET expire=clock_timestamp()-interval '1 second' WHERE sid=$1", [admin.sessionId])
      }
    }, undefined, adminCancelSql)
    assert.equal(result.message, 'AUTHENTICATION_REQUIRED')
    await verifyRollback()
  }
})

test('administrative cancellation rolls back after the start passes during a booking lock wait', async t => {
  const { id, params, verifyRollback } = await adminCancelFixture(t, true)
  const result = await waitForMove(params, client => client.query('SELECT id FROM bookings WHERE id=$1 FOR UPDATE', [id]),
    client => client.query("SELECT pg_sleep(greatest(0, extract(epoch FROM starts_at-clock_timestamp()) + 0.05)) FROM bookings WHERE id=$1", [id]),
    adminCancelSql)
  assert.equal(result.message, 'BOOKING_STARTED')
  await verifyRollback()
})

test('administrative cancellation waits for the target employee lock used by directory changes', async t => {
  const { employeeId, params } = await adminCancelFixture(t)
  const count = async client => (await client.query('SELECT public.employee_future_booking_count($1) AS total', [employeeId])).rows[0].total
  const result = await waitForMove(params, client => client.query('SELECT id FROM employees WHERE id=$1 FOR UPDATE', [employeeId]),
    async client => assert.equal(await count(client), 1), adminCancelSql)
  assert.equal(result.status, 'canceled')
  assert.equal(await count(pool), 0)
})

test('administrator projections require scoped grants while helpers and private tables remain restricted', async () => {
  const { rows } = await pool.query(`SELECT proname, prosecdef, proconfig,
    has_function_privilege('room_booking_app',p.oid,'EXECUTE') AS allowed,
    EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND proname IN ('admin_booking_list','admin_booking_detail','admin_cancel_booking',
      'admin_audit_list','admin_booking_rows','audit_week')`)
  assert.equal(rows.length, 6)
  for (const row of rows) {
    const entry = row.proname.startsWith('admin_') && row.proname !== 'admin_booking_rows'
    assert.equal(row.allowed, entry)
    assert.equal(row.prosecdef, entry)
    assert.equal(row.public_execute, false)
    assert.ok(row.proconfig.includes('search_path=pg_catalog, pg_temp'))
  }
  const { rows: [grants] } = await pool.query(`SELECT
    has_table_privilege('room_booking_app','public.booking_email_jobs','SELECT,INSERT,UPDATE,DELETE') AS email_access,
    has_table_privilege('room_booking_app','public.domain_audit','SELECT,INSERT,UPDATE,DELETE') AS domain_access,
    has_table_privilege('room_booking_app','public.management_audit','SELECT,UPDATE,DELETE') AS management_access,
    has_column_privilege('room_booking_app','public.bookings','title','SELECT') AS title_access`)
  assert.deepEqual(grants, { email_access: false, domain_access: false, management_access: false, title_access: false })
})

test('booking email follows committed inbox events and the verified owner binding', async t => {
  const { employeeId, otherEmployeeId, roomId } = await createBookingFixtures(t)
  const bind = digest => pool.query(
    "UPDATE employees SET recipient_digest=$2,recipient_client_id='client-uuid',last_verified_sign_in_at=clock_timestamp() WHERE id=$1",
    [employeeId, digest],
  )
  const binding = async () => (await pool.query(
    'SELECT recipient_digest, recipient_revision FROM employees WHERE id=$1', [employeeId],
  )).rows[0]
  const jobs = async () => (await pool.query(
    `SELECT j.recipient_revision, e.type FROM booking_email_jobs j JOIN booking_events e ON e.id=j.event_id
     WHERE j.employee_id=$1 ORDER BY e.version`, [employeeId],
  )).rows

  await insertBooking(pool, roomId, otherEmployeeId, '08:00', '08:30')
  assert.equal((await pool.query('SELECT count(*) FROM booking_email_jobs WHERE employee_id=$1', [otherEmployeeId])).rows[0].count, '0')
  await bind('a'.repeat(64))
  const initial = await binding()
  assert.match(initial.recipient_digest, /^[a-f0-9]{64}$/)
  await bind('a'.repeat(64))
  assert.deepEqual(await binding(), initial)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await insertBooking(client, roomId, employeeId, '09:00', '09:30')
    await client.query('ROLLBACK')
  } finally {
    client.release()
  }
  assert.deepEqual(await jobs(), [])
  const { rows: [booking] } = await insertBooking(pool, roomId, employeeId, '09:00', '09:30')
  await pool.query('UPDATE bookings SET canceled_at=clock_timestamp() WHERE id=$1', [booking.id])
  assert.deepEqual(await jobs(), ['BOOKING_CONFIRMED', 'BOOKING_CANCELED'].map(type => ({
    type, recipient_revision: initial.recipient_revision,
  })))
  await bind('b'.repeat(64))
  await bind('a'.repeat(64))
  assert.ok((await binding()).recipient_revision > initial.recipient_revision)
  await pool.query('UPDATE employees SET access_blocked=true WHERE id=$1', [employeeId])
  await pool.query('UPDATE employees SET access_blocked=false WHERE id=$1', [employeeId])
  assert.equal((await binding()).recipient_digest, null)
  await insertBooking(pool, roomId, employeeId, '10:00', '10:30')
  assert.equal((await jobs()).length, 2)
})

async function assertIsolatedQueue() {
  const { rows: [queue] } = await pool.query('SELECT count(*)::int AS total FROM booking_email_jobs')
  assert.equal(queue.total, 0, 'Use an isolated test database with an empty mail queue and stop the mail worker')
}

test('email claims fence stale workers, serialize booking revisions and quarantine a lost sender', async t => {
  const { employeeId, roomId } = await createBookingFixtures(t)
  await assertIsolatedQueue()
  const digest = 'a'.repeat(64)
  await pool.query(`UPDATE employees SET recipient_digest=$2, recipient_client_id='client-a',
    last_verified_sign_in_at=clock_timestamp() WHERE id=$1`, [employeeId, digest])
  const { rows: [booking] } = await insertBooking(pool, roomId, employeeId, '09:00', '09:30')
  await pool.query('UPDATE bookings SET canceled_at=clock_timestamp() WHERE id=$1', [booking.id])

  const claim = async () => (await pool.query('SELECT public.claim_booking_email() AS job')).rows[0].job
  const authorize = async job => (await pool.query(
    "SELECT public.authorize_booking_email($1,$2,$3,'employee') AS event", [job.id, job.token, digest],
  )).rows[0].event
  const expire = job => pool.query(
    "UPDATE booking_email_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1", [job.id],
  )
  const workers = await Promise.all([claim(), claim()])
  assert.equal(workers.filter(Boolean).length, 1)
  const initial = workers.find(Boolean)
  await expire(initial)
  const current = await claim()
  assert.equal(current.id, initial.id)
  assert.notEqual(current.token, initial.token)
  assert.equal(await authorize(initial), null)
  assert.equal((await authorize(current)).type, 'BOOKING_CONFIRMED')
  await expire(current)
  assert.equal(await claim(), null)
  assert.equal((await pool.query('SELECT state FROM booking_email_jobs WHERE id=$1', [current.id])).rows[0].state, 'uncertain')
  await pool.query("SELECT public.reconcile_booking_email($1,'not_accepted')", [current.id])
  const recovered = await claim()
  assert.equal(recovered.id, current.id)
  assert.equal((await authorize(recovered)).type, 'BOOKING_CONFIRMED')
  await pool.query("SELECT public.finish_booking_email($1,$2,'accepted')", [recovered.id, recovered.token])
  const cancellation = await claim()
  assert.notEqual(cancellation.id, current.id)
  await pool.query("UPDATE employees SET recipient_client_id='client-b' WHERE id=$1", [employeeId])
  assert.equal(await authorize(cancellation), null)
  assert.equal((await pool.query('SELECT state FROM booking_email_jobs WHERE id=$1', [cancellation.id])).rows[0].state, 'suppressed')
})

test('email retries are bounded and preserve the booking and inbox', async t => {
  await assertIsolatedQueue()
  const { employeeId, roomId } = await createBookingFixtures(t)
  await pool.query(`UPDATE employees SET recipient_digest=$2, recipient_client_id='client-a',
    last_verified_sign_in_at=clock_timestamp() WHERE id=$1`, [employeeId, 'a'.repeat(64)])
  const { rows: [booking] } = await insertBooking(pool, roomId, employeeId, '09:00', '09:30')
  for (const minutes of [1, 5, 15, 0]) {
    const { rows: [{ job }] } = await pool.query('SELECT public.claim_booking_email() AS job')
    await pool.query("SELECT public.finish_booking_email($1,$2,'retry')", [job.id, job.token])
    const { rows: [state] } = await pool.query(`SELECT state, round(extract(epoch FROM due_at-clock_timestamp())/60)::int AS minutes
      FROM booking_email_jobs WHERE id=$1`, [job.id])
    if (minutes) {
      assert.deepEqual(state, { state: 'pending', minutes })
      await pool.query('UPDATE booking_email_jobs SET due_at=clock_timestamp() WHERE id=$1', [job.id])
    } else assert.equal(state.state, 'failed')
  }
  assert.equal((await pool.query('SELECT public.claim_booking_email() AS job')).rows[0].job, null)
  assert.equal((await pool.query('SELECT count(*) FROM notifications WHERE booking_id=$1', [booking.id])).rows[0].count, '1')
})

test('mail worker cannot access private tables or operator recovery', async () => {
  const { rows: [grants] } = await pool.query(`SELECT
    has_table_privilege('room_booking_mail','public.employees','SELECT,INSERT,UPDATE,DELETE') AS employees,
    has_table_privilege('room_booking_mail','public.bookings','SELECT,INSERT,UPDATE,DELETE') AS bookings,
    has_table_privilege('room_booking_mail','public.booking_email_jobs','SELECT,INSERT,UPDATE,DELETE') AS queue,
    has_function_privilege('room_booking_mail','public.reconcile_booking_email(uuid,text)','EXECUTE') AS recovery,
    has_function_privilege('room_booking_mail','public.claim_booking_email()','EXECUTE') AS claim,
    has_function_privilege('room_booking_app','public.claim_booking_email()','EXECUTE') AS app_claim`)
  assert.deepEqual(grants, { employees: false, bookings: false, queue: false, recovery: false, claim: true, app_claim: false })
})

const defaultPreferences = {
  version: 1, confirmation: true, cancellation: true, reschedule: true, reminder: false, reminderMinutes: 30,
}
async function readPreferences(actor) {
  return (await pool.query('SELECT public.employee_notification_preferences($1) AS settings', [actor])).rows[0].settings
}
async function savePreferences(actor, input) {
  const values = [actor, input.version, input.confirmation, input.cancellation, input.reschedule, input.reminder, input.reminderMinutes]
  return (await pool.query('SELECT public.save_notification_preferences($1,$2,$3,$4,$5,$6,$7) AS settings', values)).rows[0].settings
}

test('concurrent preference saves preserve ownership, versioning and identical retries', async t => {
  const { actor, otherActor } = await createBookingFixtures(t)
  assert.deepEqual(await readPreferences(actor), defaultPreferences)
  assert.deepEqual(await savePreferences(actor, defaultPreferences), defaultPreferences)
  const updates = [
    { ...defaultPreferences, confirmation: false },
    { ...defaultPreferences, cancellation: false, reminder: true, reminderMinutes: 15 },
  ]
  const results = await Promise.allSettled(updates.map(input => savePreferences(actor, input)))
  const winner = results.findIndex(result => result.status === 'fulfilled')
  assert.notEqual(winner, -1)
  assert.equal(results[1 - winner].reason?.message, 'STALE_PREFERENCES')
  const saved = { ...updates[winner], version: 2 }
  assert.deepEqual(await savePreferences(actor, updates[winner]), saved)
  assert.deepEqual(await savePreferences(actor, saved), saved)
  assert.deepEqual(await readPreferences(otherActor), defaultPreferences)
  await assert.rejects(savePreferences({ ...actor, employeeId: otherActor.employeeId }, saved), { message: 'AUTHENTICATION_REQUIRED' })
  await assert.rejects(savePreferences(actor, { ...saved, reminderMinutes: 20 }), { message: 'INVALID_PREFERENCES' })
  assert.deepEqual(await savePreferences(actor, { ...saved, reminderMinutes: 60 }), { ...saved, version: 3, reminderMinutes: 60 })
  await assert.rejects(savePreferences(actor, { ...saved, version: 1, reminderMinutes: 60 }), { message: 'STALE_PREFERENCES' })
})

test('opting out suppresses claimed and queued mail, preserves inbox and prevents future mail', async t => {
  await assertIsolatedQueue()
  const { actor, employeeId, roomId, otherRoomId } = await createBookingFixtures(t)
  const digest = 'b'.repeat(64)
  await pool.query(`UPDATE employees SET recipient_digest=$2,recipient_client_id='client-a',
    last_verified_sign_in_at=clock_timestamp() WHERE id=$1`, [employeeId, digest])
  const { rows: [booking] } = await insertBooking(pool, roomId, employeeId, '09:00', '09:30')
  const { rows: [{ job }] } = await pool.query('SELECT public.claim_booking_email() AS job')
  await pool.query(moveSql, [actor, randomUUID(), 'a'.repeat(64), booking.id, otherRoomId, '2030-01-07', '10:00'])
  await pool.query('UPDATE notifications SET read_at=clock_timestamp() WHERE booking_id=$1', [booking.id])
  const readInbox = async () => (await pool.query('SELECT * FROM notifications WHERE booking_id=$1 ORDER BY event_type', [booking.id])).rows
  const before = await readInbox()
  const disabled = { ...defaultPreferences, confirmation: false, cancellation: false, reschedule: false }
  await savePreferences(actor, disabled)
  assert.deepEqual(await readInbox(), before)
  await pool.query('UPDATE bookings SET canceled_at=clock_timestamp() WHERE id=$1', [booking.id])
  await insertBooking(pool, roomId, employeeId, '11:00', '11:30')
  await savePreferences(actor, { ...defaultPreferences, version: 2 })
  const { rows: [result] } = await pool.query("SELECT public.authorize_booking_email($1,$2,$3,'employee') AS event",
    [job.id, job.token, digest])
  assert.equal(result.event, null)
  const { rows } = await pool.query('SELECT state, claim_token FROM booking_email_jobs WHERE employee_id=$1', [employeeId])
  assert.deepEqual(rows, [{ state: 'suppressed', claim_token: null }, { state: 'suppressed', claim_token: null }])
  assert.equal((await readInbox()).length, 3)
  await insertBooking(pool, roomId, employeeId, '12:00', '12:30')
  const { rows: [fresh] } = await pool.query("SELECT count(*) FROM booking_email_jobs WHERE employee_id=$1 AND state='pending'", [employeeId])
  assert.equal(fresh.count, '1')
})

test('preferences remain private to the application functions', async () => {
  const { rows: [grants] } = await pool.query(`SELECT
    has_table_privilege('room_booking_app','public.notification_preferences','SELECT,INSERT,UPDATE,DELETE') AS app_table,
    has_table_privilege('room_booking_mail','public.notification_preferences','SELECT,INSERT,UPDATE,DELETE') AS mail_table,
    has_function_privilege('room_booking_app','public.employee_notification_preferences(jsonb)','EXECUTE') AS app_read,
    has_function_privilege('room_booking_mail','public.employee_notification_preferences(jsonb)','EXECUTE') AS mail_read`)
  assert.deepEqual(grants, { app_table: false, mail_table: false, app_read: true, mail_read: false })
})

test('opt-out fences retries across dispatch and reconciliation without losing delivery evidence', async t => {
  await assertIsolatedQueue()
  const { actor, employeeId, roomId } = await createBookingFixtures(t)
  const digest = 'a'.repeat(64)
  await pool.query(`UPDATE employees SET recipient_digest=$2,recipient_client_id='client-a',
    last_verified_sign_in_at=clock_timestamp() WHERE id=$1`, [employeeId, digest])
  const claim = async () => (await pool.query('SELECT public.claim_booking_email() AS job')).rows[0].job
  let version = 1
  const optOutAndBack = async () => {
    await savePreferences(actor, { ...defaultPreferences, version: version++, confirmation: false })
    await savePreferences(actor, { ...defaultPreferences, version: version++ })
  }
  for (const [index, outcome] of ['retry-first', 'retry-after', 'accepted', 'uncertain', 'lost', 'uncertain-first'].entries()) {
    await insertBooking(pool, roomId, employeeId, `${10 + index}:00`, `${10 + index}:30`)
    const job = await claim()
    const { rows: [authorized] } = await pool.query("SELECT public.authorize_booking_email($1,$2,$3,'employee') AS event",
      [job.id, job.token, digest])
    assert.equal(authorized.event.type, 'BOOKING_CONFIRMED')
    const finish = result => pool.query('SELECT public.finish_booking_email($1,$2,$3)', [job.id, job.token, result])
    const state = async () => (await pool.query('SELECT state FROM booking_email_jobs WHERE id=$1', [job.id])).rows[0].state
    if (outcome === 'retry-first') await finish('retry')
    if (outcome === 'uncertain-first') await finish('uncertain')
    await optOutAndBack()
    if (outcome === 'retry-after') await finish('retry')
    if (outcome === 'accepted') await finish('accepted')
    if (outcome === 'uncertain') await finish('uncertain')
    if (outcome === 'lost') {
      await pool.query("UPDATE booking_email_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1", [job.id])
      assert.equal(await claim(), null)
    }
    if (['uncertain', 'lost', 'uncertain-first'].includes(outcome)) {
      assert.equal(await state(), 'uncertain')
      await pool.query("SELECT public.reconcile_booking_email($1,'not_accepted')", [job.id])
    }
    assert.equal(await state(), outcome === 'accepted' ? 'accepted' : 'suppressed')
    assert.equal(await claim(), null)
  }
})

const reminderSettings = {
  ...defaultPreferences, confirmation: false, cancellation: false, reschedule: false, reminder: true,
}
async function bindMailbox(employeeId, digest = 'c'.repeat(64)) {
  await pool.query(`UPDATE employees SET recipient_digest=$2,recipient_client_id='client-a',
    last_verified_sign_in_at=clock_timestamp() WHERE id=$1`, [employeeId, digest])
}
async function reminderJobs(bookingId) {
  return (await pool.query(`SELECT j.id,j.state,j.due_at,j.attempts,j.recipient_revision,ev.version
    FROM booking_email_jobs j JOIN booking_events ev ON ev.id=j.event_id
    WHERE ev.booking_id=$1 AND j.channel='reminder' ORDER BY ev.version`, [bookingId])).rows
}
async function claimMail() {
  return (await pool.query('SELECT public.claim_booking_email() AS job')).rows[0].job
}
async function authorizeReminder(job) {
  return (await pool.query("SELECT public.authorize_booking_email($1,$2,$3,'employee') AS event",
    [job.id, job.token, 'c'.repeat(64)])).rows[0].event
}
async function finishReminder(job, outcome) {
  return pool.query('SELECT public.finish_booking_email($1,$2,$3)', [job.id, job.token, outcome])
}

test('reminders follow the current booking revision and both cancellation paths', async t => {
  const { actor, employeeId, roomId, otherRoomId } = await createBookingFixtures(t)
  await bindMailbox(employeeId)
  await savePreferences(actor, reminderSettings)
  const { rows: [booking] } = await insertBooking(pool, roomId, employeeId, '11:00', '11:30')
  assert.equal((await reminderJobs(booking.id))[0].due_at.toISOString(), '2030-01-07T14:30:00.000Z')
  const move = [actor, randomUUID(), 'a'.repeat(64), booking.id, otherRoomId, '2030-01-07', '13:00']
  await pool.query(moveSql, move)
  await pool.query(moveSql, move)
  const jobs = await reminderJobs(booking.id)
  assert.deepEqual(jobs.map(job => job.state), ['suppressed', 'pending'])
  assert.equal(jobs[1].due_at.toISOString(), '2030-01-07T16:30:00.000Z')
  await pool.query('SELECT public.cancel_employee_booking($1,$2)', [actor, booking.id])
  assert.deepEqual((await reminderJobs(booking.id)).map(job => job.state), ['suppressed', 'suppressed'])

  const admin = await adminCancelFixture(t, false, true)
  await savePreferences(admin.actor, reminderSettings)
  assert.equal((await reminderJobs(admin.id))[0].state, 'pending')
  await pool.query(adminCancelSql, admin.params)
  assert.equal((await reminderJobs(admin.id))[0].state, 'suppressed')
})

test('the first binding survives opt-out but never follows a changed or missing address', async t => {
  const { actor, employeeId, roomId } = await createBookingFixtures(t)
  const book = async start => (await insertBooking(pool, roomId, employeeId, start + ':00', start + ':30')).rows[0].id
  const unbound = await book('08')
  await bindMailbox(employeeId)
  const original = await book('09')
  const legacy = await book('10')
  await pool.query('DELETE FROM booking_reminder_bindings WHERE event_id IN (SELECT id FROM booking_events WHERE booking_id=$1)', [legacy])
  await bindMailbox(employeeId, 'b'.repeat(64))
  const current = await book('11')
  await savePreferences(actor, reminderSettings)
  assert.deepEqual(await reminderJobs(unbound), [])
  assert.deepEqual(await reminderJobs(original), [])
  assert.equal((await reminderJobs(legacy))[0].state, 'pending')
  const [initial] = await reminderJobs(current)
  await savePreferences(actor, { ...reminderSettings, version: 2, reminder: false })
  assert.equal((await reminderJobs(current))[0].state, 'suppressed')
  await savePreferences(actor, { ...reminderSettings, version: 3, reminderMinutes: 15 })
  const [restored] = await reminderJobs(current)
  assert.equal(restored.id, initial.id)
  assert.equal(restored.state, 'pending')
  assert.equal(restored.due_at.toISOString(), '2030-01-07T14:45:00.000Z')
  await bindMailbox(employeeId, 'a'.repeat(64))
  await bindMailbox(employeeId, 'b'.repeat(64))
  await savePreferences(actor, { ...reminderSettings, version: 4, reminderMinutes: 60 })
  assert.equal((await reminderJobs(current))[0].state, 'suppressed')
  assert.equal((await reminderJobs(legacy))[0].state, 'suppressed')
})

test('reminder due time and dispatch fence an obsolete claim after a lead change', async t => {
  await assertIsolatedQueue()
  const { actor, employeeId, roomId } = await createBookingFixtures(t)
  await bindMailbox(employeeId)
  await savePreferences(actor, { ...reminderSettings, reminderMinutes: 60 })
  const { rows: [booking] } = await insertBooking(pool, roomId, employeeId, '11:00', '11:30')
  const [first] = await reminderJobs(booking.id)
  assert.equal(first.due_at.toISOString(), '2030-01-07T14:00:00.000Z')
  await pool.query('UPDATE booking_email_jobs SET due_at=clock_timestamp() WHERE id=$1', [first.id])
  const claim = await claimMail()
  await savePreferences(actor, { ...reminderSettings, version: 2, reminderMinutes: 15 })
  assert.equal(await authorizeReminder(claim), null)
  const [rescheduled] = await reminderJobs(booking.id)
  assert.equal(rescheduled.due_at.toISOString(), '2030-01-07T14:45:00.000Z')
  assert.equal(await claimMail(), null)
  await pool.query('UPDATE booking_email_jobs SET due_at=clock_timestamp() WHERE id=$1', [first.id])
  const next = await claimMail()
  assert.equal((await authorizeReminder(next)).type, 'BOOKING_REMINDER')
  await finishReminder(next, 'accepted')
  await savePreferences(actor, { ...reminderSettings, version: 3 })
  assert.deepEqual((await reminderJobs(booking.id)).map(job => job.state), ['accepted'])
  assert.equal(await claimMail(), null)
})

test('late reminders expire at the start before sending, retry or operator recovery', async t => {
  await assertIsolatedQueue()
  const { actor, employeeId, roomId } = await createBookingFixtures(t)
  await bindMailbox(employeeId)
  await savePreferences(actor, reminderSettings)
  const { rows: [booking] } = await insertBooking(pool, roomId, employeeId, '11:00', '11:30')
  const { rows: [event] } = await pool.query('SELECT id FROM booking_events WHERE booking_id=$1', [booking.id])
  const scheduleAt = time => pool.query('SELECT public.schedule_booking_reminder($1,$2,30,$3)', [employeeId, event.id, time])
  await scheduleAt('2030-01-07T14:30:00.001Z')
  assert.equal((await reminderJobs(booking.id))[0].state, 'suppressed')
  await scheduleAt('2030-01-07T14:30:00.000Z')
  assert.equal((await reminderJobs(booking.id))[0].state, 'pending')
  const [job] = await reminderJobs(booking.id)
  const due = async () => {
    await pool.query("UPDATE booking_email_jobs SET state='pending',due_at=clock_timestamp() WHERE id=$1", [job.id])
    return claimMail()
  }
  const setStart = time => pool.query('UPDATE booking_events SET starts_at=$1 WHERE id=$2', [time, event.id])
  const claim = await due()
  await setStart('2020-01-07T15:00:00Z')
  assert.equal(await authorizeReminder(claim), null)
  assert.equal((await reminderJobs(booking.id))[0].state, 'expired')
  await setStart('2030-01-07T15:00:00Z')
  const retry = await due()
  assert.equal((await authorizeReminder(retry)).type, 'BOOKING_REMINDER')
  await pool.query("UPDATE booking_events SET starts_at=clock_timestamp()+interval '10 seconds' WHERE id=$1", [event.id])
  await finishReminder(retry, 'retry')
  assert.equal((await reminderJobs(booking.id))[0].state, 'expired')
  await setStart('2030-01-07T15:00:00Z')
  const lost = await due()
  assert.equal((await authorizeReminder(lost)).type, 'BOOKING_REMINDER')
  await pool.query("UPDATE booking_email_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1", [job.id])
  await setStart('2020-01-07T15:00:00Z')
  assert.equal(await claimMail(), null)
  assert.equal((await reminderJobs(booking.id))[0].state, 'uncertain')
  await pool.query("SELECT public.reconcile_booking_email($1,'not_accepted')", [job.id])
  assert.equal((await reminderJobs(booking.id))[0].state, 'expired')
})

test('a reminder can pass a held event email and survives lead changes without reviving terminal work', async t => {
  await assertIsolatedQueue()
  const { actor, roomId, employeeId } = await createBookingFixtures(t)
  await bindMailbox(employeeId)
  await savePreferences(actor, { ...defaultPreferences, reminder: true })
  const { rows: [booking] } = await insertBooking(pool, roomId, employeeId, '11:00', '11:30')
  const confirmation = await claimMail()
  await pool.query("SELECT public.authorize_booking_email($1,$2,$3,'employee')", [confirmation.id, confirmation.token, 'c'.repeat(64)])
  await finishReminder(confirmation, 'uncertain')
  const [job] = await reminderJobs(booking.id)
  await pool.query('UPDATE booking_email_jobs SET due_at=clock_timestamp() WHERE id=$1', [job.id])
  const reminder = await claimMail()
  assert.equal(reminder.id, job.id)
  assert.equal((await authorizeReminder(reminder)).type, 'BOOKING_REMINDER')
  await finishReminder(reminder, 'uncertain')
  await savePreferences(actor, { ...defaultPreferences, version: 2, reminder: true, reminderMinutes: 60 })
  assert.equal((await reminderJobs(booking.id))[0].state, 'uncertain')
  await pool.query("SELECT public.reconcile_booking_email($1,'not_accepted')", [job.id])
  assert.equal(await claimMail(), null)
  await pool.query('UPDATE booking_email_jobs SET due_at=clock_timestamp() WHERE id=$1', [job.id])
  const retry = await claimMail()
  assert.equal(retry.id, job.id)
  assert.equal((await authorizeReminder(retry)).type, 'BOOKING_REMINDER')
  await finishReminder(retry, 'failed')
  await savePreferences(actor, { ...defaultPreferences, version: 3, reminder: true, reminderMinutes: 15 })
  assert.equal((await reminderJobs(booking.id))[0].state, 'failed')
  assert.equal(await claimMail(), null)
})

test('a revised lead delays in-flight retries and operator recovery without erasing backoff', async t => {
  await assertIsolatedQueue()
  const { actor, roomId, employeeId } = await createBookingFixtures(t)
  await bindMailbox(employeeId)
  let version = 1
  const lead = minutes => savePreferences(actor, { ...reminderSettings, version: version++, reminderMinutes: minutes })
  await lead(60)
  for (const [index, outcome] of ['retry-first', 'retry-after', 'uncertain-first', 'uncertain-after'].entries()) {
    const hour = 10 + index
    const { rows: [booking] } = await insertBooking(pool, roomId, employeeId, hour + ':00', hour + ':30')
    const [initial] = await reminderJobs(booking.id)
    await pool.query('UPDATE booking_email_jobs SET due_at=clock_timestamp() WHERE id=$1', [initial.id])
    const claim = await claimMail()
    assert.equal((await authorizeReminder(claim)).type, 'BOOKING_REMINDER')
    const result = outcome.startsWith('retry') ? 'retry' : 'uncertain'
    if (outcome.endsWith('first')) await finishReminder(claim, result)
    await lead(15)
    if (outcome.endsWith('after')) await finishReminder(claim, result)
    if (result === 'uncertain') {
      assert.equal((await reminderJobs(booking.id))[0].state, 'uncertain')
      await pool.query("SELECT public.reconcile_booking_email($1,'not_accepted')", [claim.id])
    }
    const [current] = await reminderJobs(booking.id)
    assert.equal(current.state, 'pending')
    assert.equal(current.due_at.toISOString(), `2030-01-07T${hour + 3}:45:00.000Z`)
    assert.equal(await claimMail(), null)
    await pool.query('UPDATE bookings SET canceled_at=clock_timestamp() WHERE id=$1', [booking.id])
    await lead(60)
  }
  const { rows: [booking] } = await insertBooking(pool, roomId, employeeId, '15:00', '15:30')
  const [job] = await reminderJobs(booking.id)
  await pool.query('UPDATE booking_email_jobs SET due_at=clock_timestamp() WHERE id=$1', [job.id])
  const claim = await claimMail()
  await authorizeReminder(claim)
  await finishReminder(claim, 'retry')
  await pool.query("UPDATE booking_email_jobs SET retry_after='2030-01-07 14:45-04' WHERE id=$1", [job.id])
  await lead(30)
  assert.equal((await reminderJobs(booking.id))[0].due_at.toISOString(), '2030-01-07T18:45:00.000Z')
})

async function capture(client, rooms, from = '2030-01-07', to = from) {
  const { rows: [{ report }] } = await client.query(
    'SELECT public.capture_report_input($1,$2,$3) AS report', [rooms, from, to])
  return report
}

async function observePending(rooms, write, finish = 'COMMIT', interval = []) {
  const writer = await pool.connect()
  const reader = await pool.connect()
  let pending
  try {
    await writer.query('BEGIN')
    await write(writer)
    const { rows: [{ pid }] } = await reader.query('SELECT pg_backend_pid() AS pid')
    pending = capture(reader, rooms, ...interval)
    await waitForBlockingTransaction(writer, pid)
    await writer.query(finish)
    return await pending
  } finally {
    await writer.query('ROLLBACK')
    await pending?.catch(() => {})
    reader.release()
    writer.release()
  }
}

test('report capture waits for policy decisions and observes only committed revisions', async t => {
  const { roomId, otherRoomId } = await createBookingFixtures(t)
  const rename = client => client.query(
    "UPDATE rooms SET version=version+1,name='Changed' WHERE id=$1", [roomId])
  const { rows: [{ from, to }] } = await pool.query(`SELECT
    ((clock_timestamp() AT TIME ZONE 'America/La_Paz')::date - 1)::text AS "from",
    ((clock_timestamp() AT TIME ZONE 'America/La_Paz')::date + 1)::text AS "to"`)
  const rolledBack = await observePending([roomId], rename, 'ROLLBACK', [from, to])
  assert.deepEqual(rolledBack.policies.map(p => p.version), [1])
  const committed = await observePending([roomId], rename, 'COMMIT', [from, to])
  assert.deepEqual(committed.policies.map(p => p.version), [1, 2])
  assert.ok(committed.policies[1].effective_at <= committed.observedAt)
  const repeated = await capture(pool, [roomId], from, to)
  assert.deepEqual(repeated.policies, committed.policies)
  const later = await capture(pool, [roomId], to)
  assert.deepEqual(later.policies, [committed.policies[1]])
  const { rows: [{ precise }] } = await pool.query(`SELECT effective_at=$2::timestamptz AS precise
    FROM room_policy_history WHERE room_id=$1 AND version=2`, [roomId, committed.policies[1].effective_at])
  assert.equal(precise, true)

  const reader = await pool.connect()
  try {
    await reader.query('BEGIN')
    await capture(reader, [roomId])
    await capture(pool, [roomId])
    await pool.query("UPDATE rooms SET version=version+1,name='Independent' WHERE id=$1", [otherRoomId])
    const writer = await pool.connect()
    try {
      await writer.query('BEGIN')
      await writer.query("SET LOCAL lock_timeout='100ms'")
      await assert.rejects(rename(writer), { code: '55P03' })
    } finally {
      await writer.query('ROLLBACK')
      writer.release()
    }
  } finally {
    await reader.query('ROLLBACK')
    reader.release()
  }
  await rename(pool)
})

test('catalog capture waits for creation but selected rooms remain independent', async t => {
  const { roomId } = await createBookingFixtures(t)
  const id = 'test-' + randomUUID()
  t.after(async () => {
    await pool.query('DELETE FROM room_policy_history WHERE room_id=$1', [id])
    await pool.query('DELETE FROM room_policy_coverage WHERE room_id=$1', [id])
    await pool.query('DELETE FROM rooms WHERE id=$1', [id])
  })
  const create = async client => {
    await client.query("INSERT INTO rooms(id,name) VALUES ($1,'Pending')", [id])
    assert.deepEqual((await capture(pool, [roomId])).rooms, [roomId])
  }
  assert.ok(!(await observePending(null, create, 'ROLLBACK')).rooms.includes(id))
  assert.ok((await observePending(null, create)).rooms.includes(id))
})

test('report capture waits on both rooms of a move and on cancellation', async t => {
  const { roomId, otherRoomId, params, actor, id } = await moveFixture(t)
  const move = client => client.query(moveSql, params)
  const before = await observePending([otherRoomId], move, 'ROLLBACK')
  assert.deepEqual(before.bookings, [])
  const source = await observePending([roomId], move, 'ROLLBACK')
  assert.equal(source.bookings.length, 1)
  assert.equal(source.bookings[0].room_id, roomId)
  const moved = await observePending([roomId, otherRoomId], move)
  assert.equal(moved.bookings.length, 1)
  assert.equal(moved.bookings[0].room_id, otherRoomId)
  assert.deepEqual(Object.keys(moved.bookings[0]).sort(), ['canceled','ends_at','room_id','starts_at'])
  const cancel = client => client.query('SELECT public.cancel_employee_booking($1,$2)', [actor, id])
  assert.equal((await observePending([otherRoomId], cancel, 'ROLLBACK')).bookings[0].canceled, false)
  assert.equal((await observePending([otherRoomId], cancel)).bookings[0].canceled, true)
})

test('report capture rejects unsafe scope and remains private', async t => {
  const { roomId } = await createBookingFixtures(t)
  for (const ids of [[], [roomId,roomId], ['missing-' + randomUUID()]]) {
    await assert.rejects(capture(pool, ids), /INVALID_REQUEST/)
  }
  await assert.rejects(capture(pool, [roomId], '2030-01-01','2031-01-02'), /INVALID_REQUEST/)
  await assert.rejects(capture(pool, Array(101).fill(roomId)), /REPORT_TOO_LARGE/)
  for (const role of ['room_booking_app','room_booking_mail']) {
    const { rows: [{ allowed }] } = await pool.query(
      "SELECT has_function_privilege($1,'public.capture_report_input(text[],date,date)','EXECUTE') AS allowed", [role])
    assert.equal(allowed, false)
  }
})

test('administrative cancellation is visible only after its transaction commits', async t => {
  const { roomId, params } = await adminCancelFixture(t)
  const cancel = client => client.query(adminCancelSql, params)
  assert.equal((await observePending([roomId], cancel, 'ROLLBACK')).bookings[0].canceled, false)
  assert.equal((await observePending([roomId], cancel)).bookings[0].canceled, true)
})

test('a concurrent move invalidates the discovered source before version checks', async t => {
  const { roomId, params: cancel, actor, id, otherRoomId, verify } = await adminCancelFixture(t)
  const move = [actor, randomUUID(), 'a'.repeat(64), id, otherRoomId, '2030-01-07', '10:00']
  const stale = await waitForMove(cancel,
    client => client.query('SELECT id FROM rooms WHERE id=$1 FOR UPDATE', [roomId]),
    client => client.query(moveSql, move), adminCancelSql)
  assert.equal(stale.code, '40001')
  await assert.rejects(pool.query(adminCancelSql, cancel), /STALE_BOOKING/)
  await verify(1)
})

test('a timed-out report releases earlier room locks on rollback and can retry', async t => {
  const { roomId, otherRoomId } = await createBookingFixtures(t)
  const rooms = [roomId, otherRoomId].sort()
  const writer = await pool.connect()
  const reader = await pool.connect()
  try {
    await writer.query('BEGIN')
    await writer.query('SELECT id FROM rooms WHERE id=$1 FOR UPDATE', [rooms[1]])
    await reader.query('BEGIN')
    await assert.rejects(capture(reader, rooms), { code: '55P03' })
    await reader.query('ROLLBACK')
    await writer.query('SELECT id FROM rooms WHERE id=$1 FOR UPDATE NOWAIT', [rooms[0]])
    await writer.query('COMMIT')
    assert.deepEqual((await capture(reader, rooms)).rooms, rooms)
  } finally {
    await reader.query('ROLLBACK')
    await writer.query('ROLLBACK')
    reader.release()
    writer.release()
  }
})

test('report policy boundaries retain one predecessor and exclude the end instant', async t => {
  const { roomId } = await createBookingFixtures(t)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("SET LOCAL TIME ZONE 'UTC'")
    // Backdate only this fixture inside the transaction to exercise exact local midnights.
    await client.query('DELETE FROM room_policy_history WHERE room_id=$1', [roomId])
    await client.query("UPDATE room_policy_coverage SET started_at='2020-01-01T04:00:00Z' WHERE room_id=$1", [roomId])
    await client.query(`INSERT INTO room_policy_history
      (room_id,coverage_start,version,effective_at,name,active,weekly,closures)
      SELECT room_id,started_at,ordinal,instant,'Fixture',true,public.room_week(room_id),'[]'
      FROM room_policy_coverage CROSS JOIN unnest(ARRAY[
        '2020-01-01T04:00:00Z', '2020-01-02T03:59:59.999999Z',
        '2020-01-02T04:00:00Z', '2020-01-02T04:00:00.000001Z',
        '2020-01-03T03:59:59.999999Z', '2020-01-03T04:00:00Z',
        '2020-01-03T04:00:00.000001Z'
      ]::timestamptz[]) WITH ORDINALITY AS times(instant,ordinal)
      WHERE room_id=$1`, [roomId])
    const day = await capture(client, [roomId], '2020-01-02')
    assert.deepEqual(day.policies.map(p => p.version), [2, 3, 4, 5])
    const next = await capture(client, [roomId], '2020-01-03')
    assert.deepEqual(next.policies.map(p => p.version), [5, 6, 7])
    assert.equal(next.policies[0].effective_at, day.policies.at(-1).effective_at)
    assert.equal(day.policies[0].effective_at, '2020-01-02T03:59:59.999999+00:00')
    assert.equal(day.policies[2].effective_at, '2020-01-02T04:00:00.000001+00:00')
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
})

test('a destination created during the source lock wait cannot bypass room locking', async t => {
  const { roomId, params, verify, fixtureRooms } = await moveFixture(t)
  const destination = 'test-' + randomUUID()
  fixtureRooms.push(destination)
  params[4] = destination
  const result = await waitForMove(params,
    client => client.query('SELECT id FROM rooms WHERE id=$1 FOR UPDATE', [roomId]),
    client => client.query("INSERT INTO rooms(id,name) VALUES ($1,'New destination')", [destination]))
  assert.equal(result.message, 'ROOM_NOT_FOUND')
  await verify(0)
  const { rows: [{ booking }] } = await pool.query(moveSql, params)
  assert.equal(booking.roomId, destination)
})

async function reportFixture(t) {
  const fixture = await createBookingFixtures(t)
  const admin = fixture.otherActor
  admin.role = 'administrator'
  await pool.query("UPDATE employees SET access_role='administrator' WHERE id=$1", [admin.employeeId])
  const session = { ...admin, verified: true, assurance: '2', roles: ['employee', 'administrator'] }
  await pool.query('UPDATE app_sessions SET sess=$2 WHERE sid=$1', [admin.sessionId, session])
  return { ...fixture, admin, session }
}

test('report access is generation-bound, private and rechecked for every capture', async t => {
  const { actor, admin, roomId, session } = await reportFixture(t)
  const grant = (id, generation, enabled) => pool.query('CALL public.set_report_access($1,$2,$3)', [id, generation, enabled])
  const read = async (who, rooms = [roomId], from = '2000-01-01', to = from) => {
    const { rows } = await pool.query('SELECT public.read_room_utilization($1,$2,$3,$4) AS input', [who, rooms, from, to])
    return rows[0].input
  }
  const allowed = async () => (await pool.query('SELECT public.report_access($1) AS allowed', [admin])).rows[0].allowed
  assert.equal(await allowed(), false)
  await assert.rejects(read(admin), /REPORT_REQUIRED/)
  await assert.rejects(read(actor), /ADMIN_REQUIRED/)
  await assert.rejects(grant(actor.employeeId, 0, true), /INVALID_REPORT_GRANT/)
  await assert.rejects(grant(admin.employeeId, 1, true), /INVALID_REPORT_GRANT/)
  await grant(admin.employeeId, 0, true)
  assert.equal(await allowed(), true)
  await pool.query("UPDATE rooms SET name='Latest label',version=version+1 WHERE id=$1", [roomId])
  const { capture, metadata } = await read(admin)
  assert.deepEqual(capture.policies, [])
  assert.deepEqual(capture.coverage, [])
  assert.equal(metadata[0].name, 'Latest label')
  assert.equal(metadata[0].id, roomId)
  assert.ok(Date.parse(metadata[0].createdAt) > Date.parse('2000-01-01'))
  const all = await read(admin, null)
  assert.equal(all.metadata.length, all.capture.rooms.length)
  await assert.rejects(read(admin, []), /INVALID_REQUEST/)
  await assert.rejects(read(admin, [roomId, roomId]), /INVALID_REQUEST/)
  await assert.rejects(read(admin, ['unknown-room']), /INVALID_REQUEST/)
  await assert.rejects(read(admin, Array(101).fill(roomId)), /REPORT_TOO_LARGE/)
  await assert.rejects(read(admin, [roomId], '2024-01-01', '2025-01-01'), /INVALID_REQUEST/)
  await assert.rejects(read({ ...admin, sessionId: randomUUID() }), /AUTHENTICATION_REQUIRED/)
  await grant(admin.employeeId, 0, false)
  await assert.rejects(read(admin), /REPORT_REQUIRED/)
  await grant(admin.employeeId, 0, true)
  await pool.query('UPDATE employees SET access_generation=1 WHERE id=$1', [admin.employeeId])
  await assert.rejects(read(admin), /AUTHENTICATION_REQUIRED/)
  admin.generation = 1
  await pool.query('UPDATE app_sessions SET sess=$2 WHERE sid=$1', [admin.sessionId, { ...session, generation: 1 }])
  await assert.rejects(read(admin), /REPORT_REQUIRED/)
})

test('the runtime can only request reports through the checked functions', async () => {
  for (const role of ['room_booking_app', 'room_booking_mail']) {
    const { rows: [rights] } = await pool.query(`SELECT
      has_table_privilege($1,'public.report_grants','SELECT, INSERT, UPDATE, DELETE') AS grants,
      has_function_privilege($1,'public.set_report_access(uuid,integer,boolean)','EXECUTE') AS operator,
      has_function_privilege($1,'public.report_access(jsonb)','EXECUTE') AS profile,
      has_function_privilege($1,'public.read_room_utilization(jsonb,text[],date,date)','EXECUTE') AS report,
      has_function_privilege($1,'public.capture_report_input(text[],date,date)','EXECUTE') AS raw`, [role])
    const app = role === 'room_booking_app'
    assert.deepEqual(rights, { grants: false, operator: false, profile: app, report: app, raw: false })
  }
})

test('a report waiting for a room rechecks session expiry and serializes grant revocation', async t => {
  const { admin, roomId } = await reportFixture(t)
  const grant = (client, enabled) => client.query('CALL public.set_report_access($1,$2,$3)', [admin.employeeId, 0, enabled])
  const read = client => client.query(
    "SELECT public.read_room_utilization($1,$2,'2030-01-07','2030-01-07') AS input", [admin, [roomId]])
  await grant(pool, true)
  const writer = await pool.connect()
  const reader = await pool.connect()
  const operator = await pool.connect()
  let pending, revoke
  try {
    const { rows: [{ pid: readerPid }] } = await reader.query('SELECT pg_backend_pid() AS pid')
    const { rows: [{ pid: operatorPid }] } = await operator.query('SELECT pg_backend_pid() AS pid')
    const lockRoom = async () => {
      await writer.query('BEGIN')
      await writer.query('SELECT id FROM rooms WHERE id=$1 FOR UPDATE', [roomId])
      pending = read(reader)
      await waitForBlockingTransaction(writer, readerPid)
    }

    await pool.query("UPDATE app_sessions SET expire=clock_timestamp()+interval '1 second' WHERE sid=$1", [admin.sessionId])
    await lockRoom()
    await writer.query("SELECT pg_sleep(GREATEST(0,extract(epoch FROM expire-clock_timestamp()))+0.01) FROM app_sessions WHERE sid=$1", [admin.sessionId])
    await writer.query('COMMIT')
    await assert.rejects(pending, /AUTHENTICATION_REQUIRED/)

    await pool.query("UPDATE app_sessions SET expire=clock_timestamp()+interval '1 hour' WHERE sid=$1", [admin.sessionId])
    await lockRoom()
    revoke = grant(operator, false)
    await waitForBlockingTransaction(writer, operatorPid, readerPid)
    await writer.query('COMMIT')
    assert.deepEqual((await pending).rows[0].input.capture.rooms, [roomId])
    await revoke
    await assert.rejects(read(reader), /REPORT_REQUIRED/)
  } finally {
    await writer.query('ROLLBACK')
    await Promise.allSettled([pending, revoke])
    writer.release()
    reader.release()
    operator.release()
  }
})

test('weekly previews bind the owner and room version without reserving or delivering', async t => {
  const { roomId, actor, otherEmployeeId } = await createBookingFixtures(t)
  const preview = async (end = '2030-02-11', first = '2030-01-07') => (await pool.query(
    "SELECT public.preview_booking_series($1,$2,$3,$4,'10:00',60,'Planning') AS result",
    [actor, roomId, first, end])).rows[0].result
  await pool.query(`INSERT INTO room_closures(room_id,date,start_minute,end_minute,kind,reason)
    VALUES ($1,'2030-01-14',630,660,'maintenance','Private')`, [roomId])
  await pool.query(`INSERT INTO bookings(room_id,employee_id,starts_at,ends_at,title)
    VALUES ($1,$2,'2030-01-28T10:30:00-04:00','2030-01-28T11:00:00-04:00','Private meeting')`, [roomId, otherEmployeeId])
  const result = await preview()
  assert.deepEqual(result.dates, [
    { date: '2030-01-07', status: 'available' }, { date: '2030-01-14', status: 'closed' },
    { date: '2030-01-21', status: 'available' }, { date: '2030-01-28', status: 'occupied' },
    { date: '2030-02-04', status: 'available' }, { date: '2030-02-11', status: 'available' },
  ])
  assert.deepEqual(Object.keys(result).sort(), ['dates', 'expiresAt', 'previewId'])
  const { rows: [saved] } = await pool.query(`SELECT p.*, r.version, expires_at > clock_timestamp() AS valid,
    expires_at <= clock_timestamp()+interval '5 minutes' AS bounded
    FROM series_previews p JOIN rooms r ON r.id=$2 WHERE p.id=$1`, [result.previewId, roomId])
  assert.equal(saved.employee_id, actor.employeeId)
  assert.equal(saved.room_version, saved.version)
  assert.deepEqual(saved.dates, result.dates)
  assert.equal(saved.pattern.title, 'Planning')
  assert.ok(saved.valid && saved.bounded)
  await pool.query("UPDATE series_previews SET expires_at=clock_timestamp() WHERE id=$1", [result.previewId])
  assert.equal((await preview('2030-03-31')).dates.length, 12)
  assert.equal((await pool.query('SELECT id FROM series_previews WHERE id=$1', [result.previewId])).rowCount, 0)
  await assert.rejects(preview('2030-04-01'), /INVALID_BOOKING/)
  await assert.rejects(preview('2000-01-01', '2000-01-01'), /INVALID_BOOKING/)
  assert.equal((await pool.query('SELECT id FROM bookings WHERE room_id=$1', [roomId])).rowCount, 1)
  for (const table of ['booking_email_jobs', 'bookings']) {
    assert.equal((await pool.query('SELECT 1 FROM ' + table + ' WHERE employee_id=$1', [actor.employeeId])).rowCount, 0)
  }
  for (const role of ['room_booking_app', 'room_booking_mail']) {
    const { rows: [rights] } = await pool.query(`SELECT has_table_privilege($1,'public.series_previews','SELECT,INSERT,UPDATE,DELETE') AS raw,
      has_function_privilege($1,'public.preview_booking_series(jsonb,text,date,date,time,integer,text)','EXECUTE') AS permitted`, [role])
    assert.deepEqual(rights, { raw: false, permitted: role === 'room_booking_app' })
  }
  await pool.query('UPDATE rooms SET active=false, version=version+1 WHERE id=$1', [roomId])
  await assert.rejects(preview(), /ROOM_NOT_FOUND/)
})

test('a weekly preview denied after session expiry during a room wait leaves no reference', async t => {
  const { roomId, actor } = await createBookingFixtures(t)
  const writer = await pool.connect()
  const reader = await pool.connect()
  let pending
  try {
    await pool.query("UPDATE app_sessions SET expire=clock_timestamp()+interval '1 second' WHERE sid=$1", [actor.sessionId])
    await writer.query('BEGIN')
    await writer.query('SELECT id FROM rooms WHERE id=$1 FOR UPDATE', [roomId])
    pending = reader.query("SELECT public.preview_booking_series($1,$2,'2030-01-07','2030-01-07','10:00',60,NULL)", [actor, roomId])
    await waitForBlockingTransaction(writer, reader.processID)
    await writer.query("SELECT pg_sleep(GREATEST(0,extract(epoch FROM expire-clock_timestamp()))+0.01) FROM app_sessions WHERE sid=$1", [actor.sessionId])
    await writer.query('COMMIT')
    await assert.rejects(pending, /AUTHENTICATION_REQUIRED/)
    assert.equal((await pool.query('SELECT id FROM series_previews WHERE employee_id=$1', [actor.employeeId])).rowCount, 0)
  } finally {
    await writer.query('ROLLBACK')
    await Promise.allSettled([pending])
    writer.release()
    reader.release()
  }
})

test('idle preview cleanup skips locked and active rows and drains expired references in bounded batches', async t => {
  const { actor } = await createBookingFixtures(t)
  const { rows } = await pool.query(`INSERT INTO series_previews(employee_id,pattern,room_version,dates,expires_at)
    SELECT $1,'{}',1,'[]',clock_timestamp() + CASE WHEN n=103 THEN interval '1 hour' ELSE interval '-1 hour' END
    FROM generate_series(1,103) n RETURNING id, expires_at > clock_timestamp() AS active`, [actor.employeeId])
  const active = rows.find(row => row.active).id
  const locked = rows.find(row => !row.active).id
  const client = await pool.connect()
  const purge = async () => (await pool.query('SELECT public.purge_series_previews() AS count')).rows[0].count
  const remaining = async () => (await pool.query('SELECT id FROM series_previews WHERE employee_id=$1', [actor.employeeId])).rows.map(row => row.id)
  try {
    await client.query('BEGIN')
    await client.query('SELECT id FROM series_previews WHERE id=$1 FOR UPDATE', [locked])
    assert.equal(await purge(), 100)
    await purge()
    assert.deepEqual(new Set(await remaining()), new Set([active, locked]))
    await client.query('COMMIT')
    await purge()
    assert.deepEqual(await remaining(), [active])
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
  for (const role of ['room_booking_app', 'room_booking_mail']) {
    const { rows: [rights] } = await pool.query("SELECT has_function_privilege($1,'public.purge_series_previews()','EXECUTE') AS permitted", [role])
    assert.equal(rights.permitted, role === 'room_booking_app')
  }
})

const confirmSeries = async (actor, key, previewId, excluded = []) => (await pool.query(
  'SELECT public.confirm_booking_series($1,$2,$3,$4) AS receipt', [actor, key, previewId, excluded])).rows[0].receipt

const previewSeries = async (actor, roomId) => (await pool.query(
  "SELECT public.preview_booking_series($1,$2,'2030-01-07','2030-02-11','10:00',60,'Planning') AS preview",
  [actor, roomId])).rows[0].preview

test('series confirmation serializes identical keys and stores one summary with independent reminders', async t => {
  const { actor, otherActor, roomId, employeeId } = await createBookingFixtures(t)
  await bindMailbox(employeeId)
  await savePreferences(actor, { ...defaultPreferences, reminder: true })
  const { previewId } = await previewSeries(actor, roomId)
  const key = randomUUID()
  const excluded = ['2030-01-14', '2030-01-28']
  await assert.rejects(confirmSeries(otherActor, key, previewId), /PREVIEW_NOT_FOUND/)
  for (const invalid of [[excluded[0], excluded[0]], ['2030-01-15'], ['2030-01-07', ...excluded, '2030-01-21', '2030-02-04', '2030-02-11']]) {
    await assert.rejects(confirmSeries(actor, key, previewId, invalid), /INVALID_BOOKING/)
  }
  const [receipt, replay] = await Promise.all([
    confirmSeries(actor, key, previewId, excluded), confirmSeries(actor, key, previewId, [...excluded].reverse()),
  ])
  assert.deepEqual(replay, receipt)
  assert.equal(receipt.revision, 1)
  assert.deepEqual(receipt.excludedDates, excluded)
  assert.deepEqual(receipt.bookings.map(b => b.originalDate), ['2030-01-07', '2030-01-21', '2030-02-04', '2030-02-11'])
  const { rows: [group] } = await pool.query(`SELECT occurrence_count, recipient_revision,
    (SELECT count(*)::int FROM series_occurrences WHERE series_id=$1) AS candidates,
    (SELECT count(*)::int FROM series_confirmation_events WHERE series_id=$1) AS events
    FROM series_confirmations WHERE series_id=$1`, [receipt.seriesId])
  assert.equal(group.occurrence_count, 4)
  assert.equal(group.candidates, 6)
  assert.equal(group.events, 4)
  assert.notEqual(group.recipient_revision, null)
  const jobs = await pool.query('SELECT channel FROM booking_email_jobs WHERE employee_id=$1', [employeeId])
  assert.deepEqual(jobs.rows.map(row => row.channel).sort(), ['email', ...Array(4).fill('reminder')])
  const inbox = async id => (await pool.query('SELECT * FROM public.employee_notifications($1)', [id])).rows
  const [item] = await inbox(employeeId)
  assert.equal(item.event_type, 'SERIES_CONFIRMED')
  assert.equal(item.booking_id, null)
  assert.deepEqual(item.snapshot.dates, receipt.bookings.map(b => b.originalDate))
  assert.equal(item.snapshot.count, 4)
  assert.equal(item.snapshot.title, undefined)
  assert.equal((await inbox(otherActor.employeeId)).length, 0)
  const mark = async id => (await pool.query('SELECT public.read_employee_notification($1,$2) AS found', [id, item.id])).rows[0].found
  assert.equal(await mark(otherActor.employeeId), false)
  assert.equal(await mark(employeeId), true)
  const firstRead = (await inbox(employeeId))[0].read_at
  await pool.query('SELECT public.read_all_employee_notifications($1)', [employeeId])
  assert.deepEqual((await inbox(employeeId))[0].read_at, firstRead)
  assert.equal((await pool.query('SELECT n.id FROM notifications n JOIN bookings b ON b.id=n.booking_id WHERE b.employee_id=$1', [employeeId])).rowCount, 0)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("SET LOCAL datestyle='SQL, DMY'")
    const replayed = await client.query('SELECT public.confirm_booking_series($1,$2,$3,$4) AS receipt', [actor, key, previewId, excluded])
    assert.deepEqual(replayed.rows[0].receipt, receipt)
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
  await assert.rejects(confirmSeries(actor, key, previewId), /IDEMPOTENCY_CONFLICT/)
  await assert.rejects(confirmSeries(actor, randomUUID(), previewId), /PREVIEW_EXPIRED/)
  await pool.query("UPDATE expired_series_previews SET expires_at=clock_timestamp()-interval '25 hours' WHERE id=$1", [previewId])
  await pool.query('SELECT public.purge_series_previews()')
  assert.deepEqual(await confirmSeries(actor, key, previewId, excluded), receipt)
  await assert.rejects(confirmSeries(actor, randomUUID(), previewId), /PREVIEW_NOT_FOUND/)
})

for (const [change, reason] of [
  ['booking', 'occupied'], ['closure', 'closed'], ['deactivation', 'inactive'],
]) test('series confirmation rolls back all effects after concurrent ' + change, async t => {
  const { actor, roomId, otherEmployeeId } = await createBookingFixtures(t)
  const { previewId } = await previewSeries(actor, roomId)
  const writer = await pool.connect()
  const reader = await pool.connect()
  let pending
  const key = randomUUID()
  try {
    await writer.query('BEGIN')
    await writer.query('SELECT id FROM rooms WHERE id=$1 FOR UPDATE', [roomId])
    if (change === 'booking') {
      await writer.query(`INSERT INTO bookings(room_id,employee_id,starts_at,ends_at)
        VALUES ($1,$2,'2030-02-04T10:00:00-04:00','2030-02-04T11:00:00-04:00')`, [roomId, otherEmployeeId])
    } else if (change === 'closure') {
      await writer.query(`INSERT INTO room_closures(room_id,date,start_minute,end_minute,kind,reason)
        VALUES ($1,'2030-02-04',600,660,'maintenance','Private')`, [roomId])
      await writer.query('UPDATE rooms SET version=version+1 WHERE id=$1', [roomId])
    } else {
      await writer.query('UPDATE rooms SET active=false,version=version+1 WHERE id=$1', [roomId])
    }
    pending = reader.query("SELECT public.confirm_booking_series($1,$2,$3,'{}')", [actor, key, previewId])
    await waitForBlockingTransaction(writer, reader.processID)
    await writer.query('COMMIT')
    await assert.rejects(pending, error => {
      assert.equal(error.message, 'PREVIEW_CHANGED')
      const changes = JSON.parse(error.detail)
      assert.ok(changes.some(item => item.date === '2030-02-04' && item.reason === reason))
      if (change === 'deactivation') assert.equal(changes.length, 6)
      return true
    })
  } finally {
    await writer.query('ROLLBACK')
    await Promise.allSettled([pending])
    writer.release()
    reader.release()
  }
  for (const table of ['bookings', 'booking_series', 'series_occurrences', 'booking_email_jobs']) {
    assert.equal((await pool.query('SELECT 1 FROM ' + table + ' WHERE employee_id=$1', [actor.employeeId])).rowCount, 0)
  }
  assert.equal((await pool.query('SELECT 1 FROM domain_commands WHERE operation_id=$1', [key])).rowCount, 0)
  if (change === 'deactivation') return
  const fresh = await previewSeries(actor, roomId)
  await assert.rejects(confirmSeries(actor, key, fresh.previewId), /INVALID_BOOKING/)
  await pool.query('UPDATE rooms SET active=false, version=version+1 WHERE id=$1', [roomId])
  await assert.rejects(confirmSeries(actor, key, fresh.previewId, ['2030-02-04']), /PREVIEW_CHANGED/)
})

test('a failure on the final member rolls back the entire confirmation and permits retry', async t => {
  const { actor, roomId, employeeId } = await createBookingFixtures(t)
  const { previewId } = await previewSeries(actor, roomId)
  const key = randomUUID()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`CREATE FUNCTION pg_temp.reject_last_member() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'last member failure'; END $$`)
    await client.query(`CREATE TRIGGER reject_last_member BEFORE INSERT ON public.bookings FOR EACH ROW
      WHEN (NEW.starts_at='2030-02-11T10:00:00-04:00') EXECUTE FUNCTION pg_temp.reject_last_member()`)
    await client.query('SAVEPOINT before_confirmation')
    await assert.rejects(client.query("SELECT public.confirm_booking_series($1,$2,$3,'{}')",
      [actor, key, previewId]), /last member failure/)
    await client.query('ROLLBACK TO SAVEPOINT before_confirmation')
    for (const table of ['booking_series', 'series_occurrences', 'bookings', 'booking_email_jobs']) {
      assert.equal((await client.query('SELECT 1 FROM ' + table + ' WHERE employee_id=$1', [employeeId])).rowCount, 0)
    }
    assert.equal((await client.query('SELECT 1 FROM domain_commands WHERE operation_id=$1', [key])).rowCount, 0)
    assert.equal((await client.query('SELECT 1 FROM series_previews WHERE id=$1', [previewId])).rowCount, 1)
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
  assert.equal((await confirmSeries(actor, key, previewId)).bookings.length, 6)
})

test('grouped confirmation blocks changes to non-anchor members but never their reminders', async t => {
  const { actor, roomId, employeeId } = await createBookingFixtures(t)
  await assertIsolatedQueue()
  await bindMailbox(employeeId)
  await savePreferences(actor, { ...defaultPreferences, reminder: true })
  const { previewId } = await previewSeries(actor, roomId)
  const { seriesId, bookings } = await confirmSeries(actor, randomUUID(), previewId, ['2030-01-14'])
  const group = await claimMail()
  const event = await authorizeReminder(group)
  assert.equal(event.type, 'SERIES_CONFIRMED')
  assert.equal(event.count, 5)
  assert.deepEqual(event.dates, bookings.map(b => b.originalDate))
  assert.equal(event.title, undefined)
  await finishReminder(group, 'uncertain')
  const last = bookings.at(-1).bookingId
  await pool.query('UPDATE bookings SET canceled_at=clock_timestamp() WHERE id=$1', [last])
  assert.equal(await claimMail(), null)
  await pool.query("UPDATE booking_email_jobs SET due_at=clock_timestamp() WHERE channel='reminder' AND state='pending'")
  const reminder = await claimMail()
  assert.equal((await authorizeReminder(reminder)).type, 'BOOKING_REMINDER')
  await finishReminder(reminder, 'accepted')
  await pool.query("UPDATE booking_email_jobs SET due_at=clock_timestamp()+interval '1 hour' WHERE channel='reminder'")
  assert.equal(await claimMail(), null)
  await pool.query("UPDATE series_confirmations SET created_at=clock_timestamp()-interval '25 hours' WHERE series_id=$1", [seriesId])
  const change = await claimMail()
  assert.equal((await authorizeReminder(change)).type, 'BOOKING_CANCELED')
  assert.equal((await pool.query('SELECT state FROM booking_email_jobs WHERE id=$1', [group.id])).rows[0].state, 'uncertain')
  await pool.query("SELECT public.reconcile_booking_email($1,'not_accepted')", [group.id])
  assert.equal((await pool.query('SELECT state FROM booking_email_jobs WHERE id=$1', [group.id])).rows[0].state, 'expired')
})

test('grouped confirmation retries once per claim and never follows a changed recipient', async t => {
  const { actor, roomId, employeeId } = await createBookingFixtures(t)
  await assertIsolatedQueue()
  await bindMailbox(employeeId)
  const { previewId } = await previewSeries(actor, roomId)
  await confirmSeries(actor, randomUUID(), previewId)
  const initial = await claimMail()
  assert.equal((await authorizeReminder(initial)).type, 'SERIES_CONFIRMED')
  await finishReminder(initial, 'retry')
  assert.equal(await claimMail(), null)
  await pool.query('UPDATE booking_email_jobs SET due_at=clock_timestamp() WHERE id=$1', [initial.id])
  const retry = await claimMail()
  assert.equal(retry.id, initial.id)
  assert.notEqual(retry.token, initial.token)
  await bindMailbox(employeeId, 'd'.repeat(64))
  assert.equal(await authorizeReminder(retry), null)
  assert.equal((await pool.query('SELECT state FROM booking_email_jobs WHERE id=$1', [initial.id])).rows[0].state, 'suppressed')
})

test('0020 backfill preserves eligible defaults and suppresses unverifiable preference history', async t => {
  const { actor, roomId, employeeId } = await createBookingFixtures(t)
  await bindMailbox(employeeId)
  const { previewId } = await previewSeries(actor, roomId)
  const { seriesId } = await confirmSeries(actor, randomUUID(), previewId)
  const backfill = async () => {
    // Recreate the pre-0021 fixture with its original summary and no email job.
    await pool.query('DELETE FROM booking_email_jobs WHERE employee_id=$1', [employeeId])
    await pool.query('UPDATE series_confirmations SET email_event_id=NULL WHERE series_id=$1', [seriesId])
    await pool.query('SELECT public.enqueue_series_confirmation($1,true)', [seriesId])
    await pool.query('SELECT public.enqueue_series_confirmation($1,true)', [seriesId])
    const { rows } = await pool.query('SELECT state FROM booking_email_jobs WHERE employee_id=$1', [employeeId])
    return rows.map(row => row.state)
  }
  assert.deepEqual(await backfill(), ['pending'])
  const optedOut = await savePreferences(actor, { ...defaultPreferences, confirmation: false })
  await savePreferences(actor, { ...optedOut, confirmation: true })
  assert.deepEqual(await backfill(), ['suppressed'])
  const { rows } = await pool.query('SELECT event_type FROM public.employee_notifications($1)', [employeeId])
  assert.deepEqual(rows, [{ event_type: 'SERIES_CONFIRMED' }])
})

const cancellationPreview = async (actor, id) => (await pool.query(
  'SELECT public.preview_series_cancellation($1,$2) AS data', [actor, id])).rows[0].data
const cancelSeries = async (actor, key, id, preview) => (await pool.query(
  'SELECT public.cancel_booking_series($1,$2,$3,$4) AS data', [actor, key, id, preview])).rows[0].data

test('individual exceptions preserve original starts and invalidate bulk previews exactly once', async t => {
  const { actor, otherActor, roomId, otherRoomId } = await createBookingFixtures(t)
  const { previewId } = await previewSeries(actor, roomId)
  const { seriesId, bookings } = await confirmSeries(actor, randomUUID(), previewId, ['2030-01-14'])
  const detail = async who => (await pool.query('SELECT public.employee_series_detail($1,$2) AS data', [who, seriesId])).rows[0].data
  assert.equal(await detail(otherActor), null)
  assert.equal((await detail(actor)).entries[1].excluded, true)
  const stale = await cancellationPreview(actor, seriesId)
  const move = [actor, randomUUID(), 'a'.repeat(64), bookings[1].bookingId, otherRoomId, '2030-01-22', '11:00']
  await pool.query(moveSql, move)
  await pool.query(moveSql, move)
  const afterMove = await detail(actor)
  assert.equal(afterMove.revision, 2)
  assert.equal(afterMove.entries[2].originalDate, '2030-01-21')
  assert.equal(afterMove.entries[2].booking.roomId, otherRoomId)
  assert.equal(afterMove.entries[2].booking.date, '2030-01-22')
  const { rows: [{ data: member }] } = await pool.query('SELECT public.employee_booking_detail($1,$2) AS data', [actor, bookings[1].bookingId])
  assert.equal(member.seriesId, seriesId)
  const upcoming = async owner => (await pool.query(
    'SELECT * FROM public.employee_upcoming_with_series($1)', [owner.employeeId])).rows
  assert.equal((await upcoming(actor)).find(row => row.id === member.id).series_id, seriesId)
  assert.equal((await upcoming(otherActor)).some(row => row.series_id === seriesId), false)
  const { rows: [{ data: page }] } = await pool.query(
    'SELECT public.employee_booking_history($1,$2,$3,$4,$5,$6,$7) AS data',
    [actor, 'upcoming', otherRoomId, '2030-01-22', '2030-01-22', 1, 10])
  assert.equal(page.items.find(row => row.id === member.id).seriesId, seriesId)
  assert.equal(member.originalStart, afterMove.entries[2].originalStart)
  await assert.rejects(cancelSeries(actor, randomUUID(), seriesId, stale.previewId), /PREVIEW_CHANGED/)
  const cancel = () => pool.query('SELECT public.cancel_employee_booking($1,$2)', [actor, bookings[0].bookingId])
  await cancel()
  await cancel()
  assert.equal((await detail(actor)).revision, 3)
  otherActor.role = 'administrator'
  await pool.query("UPDATE employees SET access_role='administrator' WHERE id=$1", [otherActor.employeeId])
  await pool.query('UPDATE app_sessions SET sess=$2 WHERE sid=$1',
    [otherActor.sessionId, { ...otherActor, verified: true, assurance: '2', roles: ['employee', 'administrator'] }])
  t.after(async () => {
    await pool.query('DELETE FROM domain_audit WHERE actor_id=$1', [otherActor.employeeId])
    await pool.query('DELETE FROM domain_commands WHERE actor_id=$1', [otherActor.employeeId])
  })
  const admin = [otherActor, randomUUID(), 'b'.repeat(64), bookings[2].bookingId, 'Room maintenance']
  await pool.query(adminCancelSql, admin)
  await pool.query(adminCancelSql, admin)
  assert.equal((await detail(actor)).revision, 4)
  assert.equal(await detail(otherActor), null)
  await assert.rejects(cancellationPreview(otherActor, seriesId), /SERIES_NOT_FOUND/)
  const fresh = await cancellationPreview(actor, seriesId)
  assert.deepEqual(fresh.targets.map(item => item.bookingId), [bookings[1].bookingId, ...bookings.slice(3).map(item => item.bookingId)])
  assert.equal(fresh.targets[0].version, 2)
  assert.equal(fresh.targets[0].roomId, otherRoomId)
  const key = randomUUID()
  const [receipt, replay] = await Promise.all([cancelSeries(actor, key, seriesId, fresh.previewId), cancelSeries(actor, key, seriesId, fresh.previewId)])
  assert.deepEqual(receipt, replay)
  assert.equal(receipt.revision, 5)
  assert.deepEqual(receipt.canceledIds.sort(), fresh.targets.map(item => item.bookingId).sort())
  assert.equal((await detail(actor)).revision, 5)
  await assert.rejects(cancellationPreview(actor, seriesId), /ACTION_UNAVAILABLE/)
  await assert.rejects(cancelSeries(actor, key, seriesId, stale.previewId), /IDEMPOTENCY_CONFLICT/)
  const { rows: [group] } = await pool.query("SELECT * FROM public.employee_notifications($1) WHERE event_type='SERIES_CANCELED'", [actor.employeeId])
  assert.equal(group.snapshot.count, 3)
  assert.equal(group.snapshot.occurrences[0].date, '2030-01-22')
  assert.equal(group.snapshot.occurrences[0].roomName, 'Other test room')
  assert.equal(group.snapshot.occurrences[0].title, undefined)
  assert.equal((await pool.query('SELECT public.read_employee_notification($1,$2) AS found', [otherActor.employeeId, group.id])).rows[0].found, false)
  await pool.query('SELECT public.read_all_employee_notifications($1)', [actor.employeeId])
  assert.equal((await pool.query('SELECT * FROM public.employee_notifications($1) WHERE read_at IS NULL', [actor.employeeId])).rowCount, 0)
})

test('cancellation references never cross operations or series even after cleanup', async t => {
  const { actor, roomId, otherRoomId } = await createBookingFixtures(t)
  const create = async room => {
    const preview = await previewSeries(actor, room)
    const { seriesId } = await confirmSeries(actor, randomUUID(), preview.previewId)
    return { seriesId, createId: preview.previewId, cancelId: (await cancellationPreview(actor, seriesId)).previewId }
  }
  const first = await create(roomId)
  const second = await create(otherRoomId)
  const check = async () => {
    await assert.rejects(confirmSeries(actor, randomUUID(), first.cancelId), /PREVIEW_NOT_FOUND/)
    await assert.rejects(cancelSeries(actor, randomUUID(), first.seriesId, first.createId), /PREVIEW_NOT_FOUND/)
    await assert.rejects(cancelSeries(actor, randomUUID(), second.seriesId, first.cancelId), /PREVIEW_NOT_FOUND/)
  }
  await check()
  await pool.query("UPDATE series_cancel_previews SET expires_at=clock_timestamp() WHERE id=$1", [first.cancelId])
  await pool.query('SELECT public.purge_series_previews()')
  await check()
  await assert.rejects(cancelSeries(actor, randomUUID(), first.seriesId, first.cancelId), /PREVIEW_EXPIRED/)
  await pool.query("UPDATE series_cancel_previews SET expires_at=clock_timestamp()-interval '25 hours' WHERE id=$1", [first.cancelId])
  await pool.query('SELECT public.purge_series_previews()')
  await assert.rejects(cancelSeries(actor, randomUUID(), first.seriesId, first.cancelId), /PREVIEW_NOT_FOUND/)
})

test('bulk cancellation mail waits for earlier changes to every member and suppresses reminders', async t => {
  const { actor, employeeId, roomId, otherRoomId } = await createBookingFixtures(t)
  await assertIsolatedQueue()
  await bindMailbox(employeeId)
  await savePreferences(actor, { ...defaultPreferences, reminder: true })
  const { previewId } = await previewSeries(actor, roomId)
  const { seriesId, bookings } = await confirmSeries(actor, randomUUID(), previewId)
  const initial = await claimMail()
  assert.equal((await authorizeReminder(initial)).type, 'SERIES_CONFIRMED')
  await finishReminder(initial, 'accepted')
  const changedMember = bookings.map(b => b.bookingId).sort().at(-1)
  await pool.query(moveSql, [actor, randomUUID(), 'a'.repeat(64), changedMember, otherRoomId, '2030-02-12', '11:00'])
  const move = await claimMail()
  assert.equal((await authorizeReminder(move)).type, 'BOOKING_RESCHEDULED')
  await finishReminder(move, 'uncertain')
  const preview = await cancellationPreview(actor, seriesId)
  await cancelSeries(actor, randomUUID(), seriesId, preview.previewId)
  assert.equal(await claimMail(), null)
  const reminders = await pool.query("SELECT state FROM booking_email_jobs WHERE employee_id=$1 AND channel='reminder'", [employeeId])
  assert.ok(reminders.rows.every(row => row.state === 'suppressed'))
  await pool.query("SELECT public.reconcile_booking_email($1,'accepted')", [move.id])
  const cancellation = await claimMail()
  const event = await authorizeReminder(cancellation)
  assert.equal(event.type, 'SERIES_CANCELED')
  assert.equal(event.count, 6)
  assert.equal(event.occurrences.at(-1).date, '2030-02-12')
  await finishReminder(cancellation, 'accepted')
  assert.equal(await claimMail(), null)
})

test('bulk cancellation rechecks the room set after a concurrent move and leaves all members intact', async t => {
  const { actor, roomId, otherRoomId } = await createBookingFixtures(t)
  const { previewId } = await previewSeries(actor, roomId)
  const { seriesId, bookings } = await confirmSeries(actor, randomUUID(), previewId)
  const stale = await cancellationPreview(actor, seriesId)
  const key = randomUUID()
  const writer = await pool.connect(), reader = await pool.connect()
  let pending
  try {
    await writer.query('BEGIN')
    await writer.query(moveSql, [actor, randomUUID(), 'a'.repeat(64), bookings[1].bookingId, otherRoomId, '2030-01-22', '11:00'])
    pending = reader.query('SELECT public.cancel_booking_series($1,$2,$3,$4)', [actor, key, seriesId, stale.previewId])
    await waitForBlockingTransaction(writer, reader.processID)
    await writer.query('COMMIT')
    await assert.rejects(pending, /PREVIEW_CHANGED/)
  } finally {
    await writer.query('ROLLBACK')
    await Promise.allSettled([pending])
    writer.release()
    reader.release()
  }
  assert.equal((await pool.query('SELECT id FROM bookings WHERE employee_id=$1 AND canceled_at IS NOT NULL', [actor.employeeId])).rowCount, 0)
  assert.equal((await pool.query('SELECT id FROM series_cancellations WHERE series_id=$1', [seriesId])).rowCount, 0)
  assert.equal((await pool.query('SELECT 1 FROM domain_commands WHERE operation_id=$1', [key])).rowCount, 0)
  const fresh = await cancellationPreview(actor, seriesId)
  assert.equal((await cancelSeries(actor, key, seriesId, fresh.previewId)).canceledIds.length, 6)
})

test('a blocked cancellation expires on its own deadline while unrelated reminders remain eligible', async t => {
  const { actor, employeeId, roomId, otherRoomId } = await createBookingFixtures(t)
  await assertIsolatedQueue()
  await bindMailbox(employeeId)
  await savePreferences(actor, { ...defaultPreferences, reminder: true })
  const { previewId } = await previewSeries(actor, roomId)
  const { seriesId } = await confirmSeries(actor, randomUUID(), previewId)
  const initial = await claimMail()
  assert.equal((await authorizeReminder(initial)).type, 'SERIES_CONFIRMED')
  await finishReminder(initial, 'uncertain')
  const preview = await cancellationPreview(actor, seriesId)
  await cancelSeries(actor, randomUUID(), seriesId, preview.previewId)
  assert.equal(await claimMail(), null)
  await pool.query("UPDATE series_cancellations SET created_at=clock_timestamp()-interval '25 hours' WHERE series_id=$1", [seriesId])
  const { rows: [other] } = await insertBooking(pool, otherRoomId, employeeId, '13:00', '13:30')
  await pool.query("UPDATE booking_email_jobs SET due_at=clock_timestamp() WHERE event_id IN (SELECT id FROM booking_events WHERE booking_id=$1) AND channel='reminder'", [other.id])
  await pool.query("UPDATE booking_email_jobs SET due_at=clock_timestamp()+interval '1 hour' WHERE event_id IN (SELECT id FROM booking_events WHERE booking_id=$1) AND channel='email'", [other.id])
  const reminder = await claimMail()
  assert.equal((await authorizeReminder(reminder)).type, 'BOOKING_REMINDER')
  const { rows: [cancellation] } = await pool.query('SELECT state FROM booking_email_jobs WHERE event_id=(SELECT email_event_id FROM series_cancellations WHERE series_id=$1)', [seriesId])
  assert.equal(cancellation.state, 'expired')
  await finishReminder(reminder, 'accepted')
  await pool.query("SELECT public.reconcile_booking_email($1,'accepted')", [initial.id])
  assert.equal(await claimMail(), null)
})
