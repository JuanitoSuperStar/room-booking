import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { BookingsRepository } from '../apps/api/dist/bookings/bookings.repository.js'
import { bookingError } from '../apps/api/dist/bookings/booking-errors.js'
import { bookingCalendar, seriesCalendar } from '../apps/api/dist/bookings/calendar.js'
import { createApp } from '../apps/api/dist/app.js'
import { KeycloakReader, ReaderPermissionError } from '../apps/api/dist/auth/keycloak-reader.js'
import { SessionAccess } from '../apps/api/dist/auth/session-access.js'
import { UserManagementService } from '../apps/api/dist/admin/user-management.service.js'
import { KeycloakDirectory } from '../apps/api/dist/admin/keycloak-directory.js'
import { hasRepeatedJsonFields, parseAdminCommand, parseDirectoryQuery, parseUuid } from '../apps/api/dist/admin/admin-contract.js'
import { verifyWebSurface } from './web-smoke.mjs'

test('calendar snapshots preserve identity and fold escaped UTF-8 across UTC midnight', () => {
  const booking = {
    id: '1f67f1fc-77ea-414f-abad-31c0820cfddb', version: 1, status: 'completed',
    date: '2030-01-07', startTime: '19:30', durationMinutes: 90,
    roomName: 'Andes; north, west', title: '🔔'.repeat(30) + '\\test\r\nATTENDEE:someone',
  }
  const lastDay = { ...booking, date: '9999-12-31', durationMinutes: 30 }
  assert.match(bookingCalendar({ ...lastDay, startTime: '19:00' }, false), /DTEND:99991231T233000Z/)
  assert.throws(() => bookingCalendar(lastDay, false), error =>
    error.getStatus() === 400 && error.getResponse().code === 'INVALID_BOOKING')
  const generic = bookingCalendar(booking, false)
  assert.match(generic, /\r\nSUMMARY:Room booking\r\n/)
  assert.doesNotMatch(generic, /ATTENDEE|🔔/)
  assert.ok(!generic.includes(booking.id))
  const personal = bookingCalendar(booking, true)
  assert.ok(personal.endsWith('\r\n'))
  assert.ok(personal.split('\r\n').every(line => Buffer.byteLength(line) <= 75))
  const unfolded = personal.replaceAll('\r\n ', '')
  assert.ok(unfolded.includes('SUMMARY:' + '🔔'.repeat(30) + '\\\\test\\nATTENDEE:someone\r\n'))
  assert.ok(unfolded.includes('LOCATION:Andes\\; north\\, west\r\n'))
  assert.match(unfolded, /DTSTART:20300107T233000Z\r\nDTEND:20300108T010000Z/)
  const moved = bookingCalendar({ ...booking, version: 2, startTime: '23:30', durationMinutes: 30 }, false)
  assert.match(moved, /SEQUENCE:2\r\n/)
  assert.match(moved, /DTEND:20300108T040000Z/)
  for (const file of [personal, moved]) assert.equal(file.match(/UID:.+/)[0], generic.match(/UID:.+/)[0])
})

const seriesId = '1f67f1fc-77ea-414f-abad-31c0820cfddb'
const series = {
  seriesId, revision: 3, roomName: 'Andes',
  pattern: { roomId: 'andes', durationMinutes: 60, title: '🔔'.repeat(25) + ',Private' },
  entries: ['07', '14', '21', '28'].map(day => ({
    originalStart: '2030-01-' + day + 'T14:00:00Z',
    booking: {
      id: seriesId, status: 'completed', roomId: 'andes', roomName: 'Andes',
      date: '2030-01-' + day, startTime: '10:00', durationMinutes: 60,
    },
  })),
}
series.entries[0].booking = null
series.entries[1].booking.status = 'canceled'
Object.assign(series.entries[2].booking, {
  date: '2030-01-22', startTime: '19:30', roomId: 'sajama', roomName: 'Sajama; west',
})

test('series snapshots preserve the original recurrence and replace moves once', () => {
  const generic = seriesCalendar(series, false)
  assert.doesNotMatch(generic, /Private|1f67f1fc/)
  assert.match(generic, /SUMMARY:Room booking/)
  const personal = seriesCalendar(series, true)
  assert.ok(personal.split('\r\n').every(line => Buffer.byteLength(line) <= 75))
  const unfolded = personal.replaceAll('\r\n ', '')
  assert.ok(unfolded.includes('SUMMARY:' + '🔔'.repeat(25) + '\\,Private'))
  assert.match(unfolded, /RRULE:FREQ=WEEKLY;COUNT=4\r\nEXDATE:20300107T140000Z,20300114T140000Z/)
  assert.match(unfolded, /RECURRENCE-ID:20300121T140000Z\r\nDTSTART:20300122T233000Z\r\nDTEND:20300123T003000Z/)
  assert.match(unfolded, /LOCATION:Sajama\\; west/)
  assert.equal(unfolded.match(/BEGIN:VEVENT/g).length, 2)
  assert.equal(unfolded.match(/SEQUENCE:3/g).length, 2)
  for (const field of ['UID', 'DTSTAMP']) {
    const values = unfolded.match(new RegExp(field + ':.+', 'g'))
    assert.equal(values.length, 2)
    assert.equal(values[0], values[1])
  }
  const uid = generic.match(/UID:.+/)[0]
  assert.equal(personal.match(/UID:.+/)[0], uid)
  assert.notEqual(bookingCalendar({ ...series.entries[2].booking, version: 1 }, false).match(/UID:.+/)[0], uid)
  const revised = structuredClone(series)
  revised.revision++
  revised.entries[2].booking.status = 'canceled'
  const canceled = seriesCalendar(revised, false).replaceAll('\r\n ', '')
  assert.match(canceled, /EXDATE:20300107T140000Z,20300114T140000Z,20300121T140000Z/)
  assert.doesNotMatch(canceled, /RECURRENCE-ID/)
  assert.equal(canceled.match(/UID:.+/)[0], uid)
  revised.entries[3].booking.status = 'canceled'
  assert.throws(() => seriesCalendar(revised, false), error => error.getStatus() === 409)
})

test('a move bounds the recurrence at the last active original position', () => {
  const moved = structuredClone(series)
  moved.entries[3].booking.status = 'canceled'
  moved.entries.push({ originalStart: '2030-02-04T14:00:00Z', booking: null })
  moved.entries[2].booking.date = '2030-02-12'
  const file = seriesCalendar(moved, false).replaceAll('\r\n ', '')
  assert.match(file, /RRULE:FREQ=WEEKLY;COUNT=3\r\n/)
  assert.match(file, /EXDATE:20300107T140000Z,20300114T140000Z,20300128T140000Z,20300204T140000Z\r\n/)
  assert.match(file, /RECURRENCE-ID:20300121T140000Z\r\nDTSTART:20300212T233000Z/)
  assert.equal(file.match(/RECURRENCE-ID/g).length, 1)

  moved.entries[0].booking = { ...series.entries[3].booking, date: '2030-01-07' }
  moved.entries[2].booking.status = 'canceled'
  const unchanged = seriesCalendar(moved, false).replaceAll('\r\n ', '')
  assert.match(unchanged, /RRULE:FREQ=WEEKLY;COUNT=5\r\n/)
  assert.doesNotMatch(unchanged, /RECURRENCE-ID/)
})

test('serves the web build, health endpoint, and OpenAPI documentation', async () => {
  const app = await createApp(true, {
    origin: 'http://localhost:3000',
    issuer: new URL('http://localhost:8080/realms/room-booking'),
    clientSecret: 'openapi-test-client',
    sessionReaderSecret: 'openapi-test-reader',
    directoryWriterSecret: 'openapi-test-writer',
    operationKey: Buffer.alloc(32, 1).toString('base64'),
    sessionSecret: 'openapi-test-session-secret-local-only',
  })
  try {
    await app.listen(0, '127.0.0.1')
    const base = await app.getUrl()
    const contract = await verifyWebSurface(base)
    const readManifest = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
    const lock = readManifest('../package-lock.json')
    assert.equal(lock.version, contract.info.version)
    for (const workspace of ['', 'apps/api', 'apps/web']) {
      const manifest = readManifest(workspace ? `../${workspace}/package.json` : '../package.json')
      assert.equal(manifest.version, contract.info.version)
      assert.equal(lock.packages[workspace].version, contract.info.version)
    }
    assert.equal((await fetch(base + '/api/unknown-route')).status, 404)
    assert.equal((await fetch(base + '/unknown-page')).status, 404)

    const login = contract.paths['/api/auth/login'].post
    const callback = contract.paths['/api/auth/callback'].get
    const profile = contract.paths['/api/auth/me'].get
    const logout = contract.paths['/api/auth/logout'].post
    assert.deepEqual(Object.keys(login.responses), ['303', '403', '502', '503'])
    assert.deepEqual(Object.keys(callback.responses), ['302', '303', '400', '401', '403', '503'])
    assert.deepEqual(Object.keys(profile.responses), ['200', '401', '503'])
    assert.deepEqual(Object.keys(logout.responses), ['303', '401', '403'])

    for (const redirect of [login.responses['303'], callback.responses['302'], logout.responses['303']]) {
      assert.ok(redirect.headers.Location.example)
      assert.ok(redirect.headers['Set-Cookie'].schema)
    }
    assert.ok(callback.parameters.some(({ name, required, in: location }) =>
      name === 'state' && required && location === 'query'))
    assert.ok(callback.parameters.some(({ name, in: location }) => name === 'code' && location === 'query'))

    const session = contract.components.securitySchemes.roomBookingSession
    assert.equal(session.type, 'apiKey')
    assert.equal(session.in, 'cookie')
    assert.equal(session.name, 'room_booking.sid')
    const employee = profile.responses['200'].content['application/json']
    assert.equal(employee.schema.properties.employeeId.format, 'uuid')
    assert.ok(employee.example.employeeId)
    assert.deepEqual(employee.schema.required, ['employeeId', 'displayName', 'roles', 'permissions'])
    assert.deepEqual(employee.example.roles, ['employee', 'administrator'])
    const admin = contract.paths['/api/admin/access'].get
    assert.deepEqual(Object.keys(admin.responses), ['200', '400', '401', '403', '503'])
    assert.deepEqual(admin.security, [{ roomBookingSession: [] }])
    const anonymousAdmin = await fetch(base + '/api/admin/access')
    assert.equal(anonymousAdmin.status, 401)
    assert.equal(anonymousAdmin.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await anonymousAdmin.json(), admin.responses['401'].content['application/json'].example)
    const malformedAdmin = await new Promise((resolve, reject) => {
      const req = httpRequest(base + '/api/admin/access', {
        method: 'GET', headers: { 'Content-Type': 'application/json', 'Content-Length': '1' },
      }, res => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', chunk => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode, cache: res.headers['cache-control'], body: JSON.parse(body) }))
      })
      req.on('error', reject)
      req.end('{')
    })
    assert.deepEqual(malformedAdmin, { status: 401, cache: 'no-store', body: admin.responses['401'].content['application/json'].example })
    const userId = '23a81be4-6d2c-42ea-924e-66859aee8832'
    const operationId = '98d1f87b-606a-4fa0-8beb-dcdbc3ac767e'
    for (const [template, concrete, method, status] of [
      ['/api/admin/users', '/api/admin/users', 'get', '200'],
      ['/api/admin/users', '/api/admin/users', 'post', '201'],
      ['/api/admin/users/{userId}', '/api/admin/users/' + userId, 'get', '200'],
      ['/api/admin/users/{userId}/profile', '/api/admin/users/' + userId + '/profile', 'patch', '200'],
      ['/api/admin/users/{userId}/status', '/api/admin/users/' + userId + '/status', 'put', '200'],
      ['/api/admin/users/{userId}/role', '/api/admin/users/' + userId + '/role', 'put', '200'],
      ['/api/admin/users/{userId}/credential-email', '/api/admin/users/' + userId + '/credential-email', 'post', '200'],
      ['/api/admin/operations/{operationId}', '/api/admin/operations/' + operationId, 'get', '200'],
    ]) {
      const operation = contract.paths[template][method]
      assert.deepEqual(operation.security, [{ roomBookingSession: [] }])
      for (const code of [status, '400', '401', '403', '503']) assert.ok(operation.responses[code], template + ' ' + code)
      assert.ok(operation.responses[status].content['application/json'].example)
      if (method !== 'get') {
        assert.ok(operation.parameters.some(p => p.name === 'Origin' && p.required))
        assert.ok(operation.parameters.some(p => p.name === 'Idempotency-Key' && p.required))
        assert.equal(operation.requestBody.content['application/json'].schema.additionalProperties, false)
        assert.ok(operation.responses['202'].headers['Retry-After'])
      }
      const unauthenticated = await fetch(base + concrete, { method: method.toUpperCase() })
      assert.equal(unauthenticated.status, 401)
      assert.equal(unauthenticated.headers.get('cache-control'), 'no-store')
      assert.deepEqual(await unauthenticated.json(), operation.responses['401'].content['application/json'].example)
    }
    assert.deepEqual(profile.security, [{ roomBookingSession: [] }])
    assert.deepEqual(logout.security, [{ roomBookingSession: [] }])
    for (const operation of [login, logout]) {
      assert.ok(operation.parameters.some(({ name, required, in: location }) =>
        name === 'Origin' && required && location === 'header'))
    }
    for (const operation of [login, callback, profile, logout]) {
      assert.match(operation.description, /```/)
    }

    for (const operation of [login, callback, profile, logout]) {
      for (const [status, response] of Object.entries(operation.responses)) {
        if (Number(status) < 400) continue
        const body = response.content['application/json']
        assert.deepEqual(body.schema.required, ['statusCode', 'message'])
        assert.equal(body.example.statusCode, Number(status))
        assert.ok(body.example.message)
      }
    }

    for (const [path, method, operation, status] of [
      ['/api/auth/login', 'POST', login, 403],
      ['/api/auth/callback', 'GET', callback, 400],
      ['/api/auth/me', 'GET', profile, 401],
      ['/api/auth/logout', 'POST', logout, 401],
    ]) {
      const response = await fetch(base + path, { method })
      assert.equal(response.status, status)
      assert.deepEqual(await response.json(), operation.responses[status].content['application/json'].example)
    }
    const rooms = contract.paths['/api/rooms'].get
    for (const [path, method] of [
      ['/api/admin/bookings', 'get'], ['/api/admin/bookings/{bookingId}', 'get'],
      ['/api/admin/bookings/{bookingId}/cancel', 'post'], ['/api/admin/audit', 'get'],
      ['/api/admin/rooms', 'get'], ['/api/admin/rooms', 'post'],
      ['/api/admin/rooms/{roomId}', 'get'], ['/api/admin/rooms/{roomId}', 'patch'],
      ['/api/admin/rooms/{roomId}/schedule', 'get'], ['/api/admin/rooms/{roomId}/weekly', 'put'],
      ['/api/admin/rooms/{roomId}/closures', 'post'], ['/api/admin/rooms/{roomId}/closures/{closureId}', 'get'],
      ['/api/admin/rooms/{roomId}/closures/{closureId}', 'put'], ['/api/admin/rooms/{roomId}/closures/{closureId}', 'delete'],
      ['/api/admin/rooms/{roomId}/impact', 'post'], ['/api/admin/rooms/{roomId}/status', 'put'],
    ]) {
      const operation = contract.paths[path][method]
      assert.deepEqual(operation.security, [{ roomBookingSession: [] }])
      assert.match(operation.description, /fetch\(/)
      for (const status of [method === 'post' && path.endsWith('/rooms') || method === 'post' && path.endsWith('/closures') ? '201' : '200', '400','401','403','503']) {
        assert.ok(operation.responses[status].content['application/json'].schema)
      }
      if (method !== 'get') {
        assert.ok(operation.parameters.some(p => p.name === 'Origin' && p.required))
        assert.equal(operation.parameters.some(p => p.name === 'Idempotency-Key' && p.required), !path.endsWith('/impact'))
        assert.ok(operation.requestBody.content['application/json'].examples)
      }
      const response = await fetch(base + path.replace('{roomId}', 'room-andes'), { method: method.toUpperCase() })
      assert.equal(response.status, 401)
      assert.deepEqual(await response.json(), operation.responses['401'].content['application/json'].example)
    }
    const auditItem = contract.paths['/api/admin/audit'].get.responses['200'].content['application/json'].schema.properties.items.items
    assert.equal(auditItem.properties.targetId.nullable, true)
    assert.ok(auditItem.properties.outcome.enum.includes('redacted'))
    const availability = contract.paths['/api/rooms/{roomId}/availability'].get
    assert.deepEqual(Object.keys(rooms.responses), ['200', '400', '401', '503'])
    assert.deepEqual(Object.keys(availability.responses), ['200', '400', '401', '404', '503'])
    assert.equal(rooms.responses['200'].content['application/json'].example.length, 1)
    const daily = availability.responses['200'].content['application/json']
    assert.deepEqual(daily.schema.properties.slots.items.properties.status.enum, ['available', 'occupied', 'past', 'closed'])
    assert.ok(daily.schema.properties.openWindows)
    assert.equal(daily.examples.weekday.value.slots.length, 20)
    assert.equal(daily.examples.weekend.value.openingHours, null)
    assert.deepEqual(daily.examples.weekend.value.slots, [])
    for (const [path, operation] of [
      ['/api/rooms', rooms],
      ['/api/rooms/room-andes/availability?date=2030-01-07', availability],
    ]) {
      assert.deepEqual(operation.security, [{ roomBookingSession: [] }])
      assert.match(operation.description, /fetch\(/)
      const response = await fetch(base + path)
      assert.equal(response.status, 401)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.deepEqual(await response.json(), operation.responses['401'].content['application/json'].example)
    }
    assert.ok(availability.parameters.some(p => p.name === 'roomId' && p.in === 'path' && p.required))
    assert.ok(availability.parameters.some(p => p.name === 'date' && p.in === 'query' && p.required))

    const booking = contract.paths['/api/bookings'].post
    assert.deepEqual(booking.security, [{ roomBookingSession: [] }])
    assert.deepEqual(Object.keys(booking.responses), ['201', '400', '401', '403', '404', '409', '503'])
    assert.ok(booking.parameters.some(p => p.name === 'Origin' && p.in === 'header' && p.required))
    const bookingBody = booking.requestBody.content['application/json']
    assert.deepEqual(bookingBody.schema.required, ['roomId', 'date', 'startTime', 'durationMinutes'])
    assert.equal(bookingBody.schema.additionalProperties, false)
    assert.ok(bookingBody.examples.withTitle.value.title)
    assert.equal(bookingBody.examples.withoutTitle.value.title, undefined)
    for (const [status, code] of [['400', 'INVALID_BOOKING'], ['401', 'AUTHENTICATION_REQUIRED'], ['403', 'INVALID_ORIGIN'], ['404', 'ROOM_NOT_FOUND'], ['409', 'BOOKING_CONFLICT']]) {
      const body = booking.responses[status].content['application/json']
      const example = body.example ?? body.examples[code].value
      assert.equal(example.code, code)
      assert.ok(example.message)
    }
    const unauthenticatedBooking = await fetch(base + '/api/bookings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bookingBody.examples.withTitle.value),
    })
    assert.equal(unauthenticatedBooking.status, 401)
    assert.equal(unauthenticatedBooking.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await unauthenticatedBooking.json(), booking.responses['401'].content['application/json'].example)
    const malformedBooking = await fetch(base + '/api/bookings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{truncated-secret',
    })
    assert.equal(malformedBooking.status, 401)
    assert.deepEqual(await malformedBooking.json(), booking.responses['401'].content['application/json'].example)

    for (const path of ['/api/bookings/history', '/api/bookings/history/rooms', '/api/bookings/{bookingId}']) {
      const operation = contract.paths[path].get
      assert.deepEqual(operation.security, [{ roomBookingSession: [] }])
      for (const status of [200, 400, 401, 503]) assert.ok(operation.responses[status].content['application/json'].schema)
      assert.ok(operation.responses[200].content['application/json'].example)
      assert.equal((await fetch(base + path.replace('{bookingId}', 'bad'))).status, 401)
    }
    const calendar = contract.paths['/api/bookings/{bookingId}/calendar.ics'].get
    assert.deepEqual(Object.keys(calendar.responses), ['200', '400', '401', '404', '409', '503'])
    assert.ok(calendar.responses[200].content['text/calendar'])
    const exportSeries = contract.paths['/api/booking-series/{seriesId}/calendar.ics'].get
    assert.deepEqual(exportSeries.security, [{ roomBookingSession: [] }])
    assert.equal(exportSeries.responses['404'].content['application/json'].example.code, 'SERIES_NOT_FOUND')
    const path = base + '/api/booking-series/' + seriesId + '/calendar.ics'
    assert.equal((await fetch(path)).status, 401)
    const actor = { employeeId: 'owner' }
    const access = app.get(SessionAccess)
    const repository = app.get(BookingsRepository)
    const verify = access.verify
    const detail = repository.seriesDetail
    try {
      access.verify = req => { req.roomBookingActor = actor }
      repository.seriesDetail = (who, id) => {
        assert.equal(who, actor)
        if (id !== seriesId) throw bookingError('SERIES_NOT_FOUND')
        return series
      }
      const response = await fetch(path)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
      assert.equal(response.headers.get('content-disposition'), 'attachment; filename="room-booking.ics"')
      assert.equal(response.headers.get('content-type'), 'text/calendar; charset=utf-8')
      assert.doesNotMatch(await response.text(), /Private/)
      assert.match(await (await fetch(path + '?includeTitle=true')).text(), /Private/)
      for (const query of ['?includeTitle=false', '?includeTitle=true&includeTitle=true', '?other=true']) {
        assert.equal((await fetch(path + query)).status, 400)
      }
      assert.equal((await fetch(path.replace(seriesId, userId))).status, 404)
    } finally {
      access.verify = verify
      repository.seriesDetail = detail
    }
    const reschedule = contract.paths['/api/bookings/{bookingId}/reschedule'].put
    assert.deepEqual(Object.keys(reschedule.responses), ['200', '400', '401', '403', '404', '409', '503'])
    assert.ok(reschedule.parameters.some(param => param.name === 'Idempotency-Key' && param.required))
    assert.equal(reschedule.requestBody.content['application/json'].examples.move.value.version, 1)
    assert.ok(reschedule.responses['409'].content['application/json'].examples.STALE_BOOKING)
    const listBookings = contract.paths['/api/bookings'].get
    const cancelBooking = contract.paths['/api/bookings/{bookingId}'].delete
    assert.deepEqual(Object.keys(listBookings.responses), ['200', '400', '401', '503'])
    assert.deepEqual(Object.keys(cancelBooking.responses), ['204', '400', '401', '403', '404', '409', '503'])
    assert.equal(cancelBooking.responses['204'].content, undefined)
    assert.equal(cancelBooking.requestBody, undefined)
    assert.ok(cancelBooking.parameters.some(p => p.name === 'bookingId' && p.in === 'path' && p.required))
    assert.ok(cancelBooking.parameters.some(p => p.name === 'Origin' && p.in === 'header' && p.required))
    assert.deepEqual(listBookings.responses['200'].content['application/json'].examples.empty.value, [])
    assert.ok(listBookings.responses['200'].content['application/json'].examples.upcoming.value[0].roomName)
    assert.equal(cancelBooking.responses['404'].content['application/json'].example.code, 'BOOKING_NOT_FOUND')
    assert.equal(cancelBooking.responses['409'].content['application/json'].example.code, 'BOOKING_STARTED')
    for (const [path, method, operation] of [
      ['/api/bookings', 'GET', listBookings],
      ['/api/bookings/1f67f1fc-77ea-414f-abad-31c0820cfddb', 'DELETE', cancelBooking],
    ]) {
      assert.deepEqual(operation.security, [{ roomBookingSession: [] }])
      assert.match(operation.description, /fetch\(/)
      const response = await fetch(base + path, { method })
      assert.equal(response.status, 401)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.deepEqual(await response.json(), operation.responses['401'].content['application/json'].example)
    }

    const notifications = contract.paths['/api/notifications'].get
    const mark = contract.paths['/api/notifications/{notificationId}/read'].patch
    const markAll = contract.paths['/api/notifications/read-all'].patch
    assert.deepEqual(Object.keys(notifications.responses), ['200', '400', '401', '503'])
    assert.deepEqual(Object.keys(mark.responses), ['204', '400', '401', '403', '404', '503'])
    assert.deepEqual(Object.keys(markAll.responses), ['204', '400', '401', '403', '503'])
    assert.deepEqual(notifications.responses['200'].content['application/json'].examples.empty.value, { items: [], unreadCount: 0 })
    assert.ok(notifications.responses['200'].content['application/json'].examples.unread.value.items[0].bookingId)
    for (const [path, method, operation] of [
      ['/api/notifications', 'GET', notifications],
      ['/api/notifications/3f451d4f-f79e-42e7-849e-04344128cce9/read', 'PATCH', mark],
      ['/api/notifications/read-all', 'PATCH', markAll],
    ]) {
      assert.deepEqual(operation.security, [{ roomBookingSession: [] }])
      assert.match(operation.description, /fetch\(/)
      assert.equal(operation.requestBody, undefined)
      if (method === 'PATCH') {
        assert.ok(operation.parameters.some(p => p.name === 'Origin' && p.in === 'header' && p.required))
        assert.equal(operation.responses['204'].content, undefined)
      }
      for (const [status, response] of Object.entries(operation.responses)) {
        if (Number(status) >= 400) assert.ok(response.content['application/json'].example.code)
      }
      const response = await fetch(base + path, { method })
      assert.equal(response.status, 401)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.deepEqual(await response.json(), operation.responses['401'].content['application/json'].example)
    }
    const preferences = contract.paths['/api/notifications/preferences']
    const fields = preferences.put.requestBody.content['application/json'].schema
    assert.equal(fields.additionalProperties, false)
    assert.deepEqual(fields.properties.reminderMinutes.enum, [15, 30, 60])
    assert.equal(preferences.put.responses['409'].content['application/json'].example.code, 'STALE_PREFERENCES')
    assert.equal(preferences.get.responses['200'].content['application/json'].example.reminder, false)
    for (const [method, operation] of Object.entries(preferences)) {
      assert.deepEqual(operation.security, [{ roomBookingSession: [] }])
      const response = await fetch(base + '/api/notifications/preferences', { method: method.toUpperCase() })
      assert.equal(response.status, 401)
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
    }
    const malformedNotification = await fetch(base + '/api/notifications/%FF/read', { method: 'PATCH' })
    assert.equal(malformedNotification.status, 401)
    assert.deepEqual(await malformedNotification.json(), mark.responses['401'].content['application/json'].example)

    const foreignLogin = await fetch(base + '/api/auth/login', {
      method: 'POST', headers: { Origin: 'http://other.example.test' },
    })
    assert.equal(foreignLogin.status, 403)
    assert.equal(foreignLogin.headers.has('set-cookie'), false)
    assert.equal((await fetch(base + '/api/auth/login')).status, 404)
  } finally {
    await app.close()
  }
})

test('session reader distinguishes unavailable provider data from a revoked session', async () => {
  let mode = 'valid'
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname
    const userPath = '/admin/realms/room-booking/users/subject'
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (path.endsWith('/protocol/openid-connect/token')) return send(200, { access_token: 'test-reader-token', expires_in: 60 })
    if (path === '/admin/realms/room-booking/clients/client-uuid') {
      if (mode === 'forbidden-client') return send(403, {})
      if (mode === 'missing-client') return send(404, {})
      return send(200, { id: 'client-uuid', clientId: 'room-booking-app', enabled: true })
    }
    if (path === userPath) {
      if (mode === 'missing-actions') return send(200, {
        id: 'subject', enabled: true, username: 'employee', email: 'employee@example.test', emailVerified: true,
      })
      if (mode === 'missing-verification') return send(200, {
        id: 'subject', enabled: true, username: 'employee', email: 'employee@example.test', requiredActions: [],
      })
      if (mode === 'unverified-profile') return send(200, {
        id: 'subject', enabled: true, username: 'employee', email: 'employee@example.test', emailVerified: false, requiredActions: [],
      })
      if (mode === 'verified-profile') return send(200, {
        id: 'subject', enabled: true, username: 'employee', email: 'employee@example.test', emailVerified: true, requiredActions: [],
      })
      if (mode === 'null-profile') return send(200, null)
      if (mode === 'removed') return send(404, {})
      return send(200, { id: 'subject', enabled: true, username: 'employee' })
    }
    if (path === userPath + '/sessions') {
      if (mode === 'malformed-session') return send(200, [{ id: 'sid', clients: {} }])
      if (mode === 'logged-out') return send(200, [])
      return send(200, [{ id: 'sid', userId: 'subject', clients: { 'client-uuid': 'room-booking-app' } }])
    }
    if (path.startsWith(userPath + '/role-mappings/clients/client-uuid')) {
      return send(200, [{ name: 'employee', composite: false }])
    }
    send(404, {})
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const issuer = new URL(`http://127.0.0.1:${server.address().port}/realms/room-booking`)
  const reader = new KeycloakReader({ issuer, origin: 'http://localhost:3000', sessionReaderSecret: 'local-test-secret' })
  try {
    assert.deepEqual(await reader.read('subject', 'sid'), { status: 'valid', clientId: 'client-uuid', roles: ['employee'], displayName: 'employee', emailVerified: undefined, requiredActions: [] })
    mode = 'verified-profile'
    const profile = await reader.read('subject', 'sid')
    assert.equal(profile.email, 'employee@example.test')
    assert.equal(profile.emailVerified, true)
    assert.deepEqual(await reader.readRecipient('subject', profile.clientId), profile)
    mode = 'valid'
    await assert.rejects(reader.readRecipient('subject', profile.clientId), /Incomplete identity provider recipient profile/)
    for (mode of ['missing-actions', 'missing-verification']) {
      assert.equal((await reader.read('subject', 'sid')).emailVerified, undefined)
      await assert.rejects(reader.readRecipient('subject', profile.clientId), /Incomplete identity provider recipient profile/)
    }
    mode = 'unverified-profile'
    assert.equal((await reader.readRecipient('subject', profile.clientId)).emailVerified, false)
    mode = 'missing-client'
    await assert.rejects(reader.readRecipient('subject', profile.clientId), /directory lookup failed/)
    mode = 'forbidden-client'
    await assert.rejects(reader.readRecipient('subject', profile.clientId), ReaderPermissionError)
    mode = 'null-profile'
    await assert.rejects(reader.read('subject', 'sid'), /Unexpected identity provider response/)
    mode = 'malformed-session'
    await assert.rejects(reader.read('subject', 'sid'), /Unexpected identity provider session response/)
    mode = 'removed'
    assert.deepEqual(await reader.read('subject', 'sid'), { status: 'denied' })
    mode = 'logged-out'
    assert.deepEqual(await reader.read('subject', 'sid'), { status: 'session-missing' })
  } finally {
    server.closeAllConnections()
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})

test('the split development API removes infrastructure provisioning credentials', () => {
  const provisioning = ['MAIL_DB_PASSWORD', 'MAIL_DATABASE_URL', 'BOOKING_SMTP_PASSWORD', 'BOOKING_SMTP_USER', 'POSTGRES_PASSWORD', 'KEYCLOAK_DB_PASSWORD', 'KEYCLOAK_ADMIN_USERNAME',
    'KEYCLOAK_ADMIN_PASSWORD', 'KEYCLOAK_OFFICE_ADMIN_PASSWORD', 'KEYCLOAK_EMPLOYEE_ONE_PASSWORD', 'KEYCLOAK_EMPLOYEE_TWO_PASSWORD']
  const env = Object.fromEntries(provisioning.map(name => [name, 'test-provisioning-value']))
  execFileSync(process.execPath, ['--require', './apps/api/dev-env.cjs', '-e', `
    const assert = require('node:assert/strict')
    for (const name of ${JSON.stringify(provisioning)}) assert.equal(process.env[name], undefined)
    assert.equal(process.env.PGPASSWORD, 'test-app-password')
    assert.equal(process.env.KEYCLOAK_SESSION_READER_SECRET, 'test-reader-secret')
  `], { env: { ...env, APP_DB_PASSWORD: 'test-app-password', KEYCLOAK_SESSION_READER_SECRET: 'test-reader-secret', KEYCLOAK_PORT: '8080' } })
})

test('the shared web smoke rejects missing HTML, unavailable JavaScript and unavailable Swagger UI', async () => {
  let failure = 'page'
  const homeHtml = '<title>Room Booking</title><script type="module" src="/assets/index-hashed.js"></script>'
  const server = createServer((req, res) => {
    function send(status, type, body) {
      res.writeHead(status, { 'Content-Type': type })
      res.end(body)
    }

    if (req.url === '/api/health') return send(200, 'application/json', '{"status":"ok"}')
    if (req.url === '/api/openapi.json') return send(200, 'application/json', '{"info":{"title":"Room Booking API","version":"2.1.0"},"paths":{"/api/health":{"get":{"responses":{"200":{}}}}}}')
    if (req.url === '/api/docs') {
      if (failure === 'swagger') return send(404, 'text/plain', 'Not found')
      return send(200, 'text/html', '<title>Swagger UI</title>')
    }
    if (req.url === '/assets/index-hashed.js') {
      if (failure === 'asset') return send(404, 'text/plain', 'Not found')
      if (failure === 'fallback') return send(200, 'text/html', homeHtml)
      if (failure === 'empty') return send(200, 'text/javascript', '')
      return send(200, 'text/javascript', 'console.log("ready")')
    }
    if (failure === 'page') return send(404, 'text/plain', 'Not found')
    send(200, 'text/html', homeHtml)
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await assert.rejects(verifyWebSurface(base), /\/ should return HTTP 200/)
    failure = 'asset'
    await assert.rejects(verifyWebSurface(base), /index-hashed\.js should return HTTP 200/)
    failure = 'fallback'
    await assert.rejects(verifyWebSurface(base), /JavaScript content type/)
    failure = 'empty'
    await assert.rejects(verifyWebSurface(base), /must not be empty/)
    failure = 'swagger'
    await assert.rejects(verifyWebSurface(base), /\/api\/docs should return HTTP 200/)
    failure = null
    await verifyWebSurface(base)
  } finally {
    server.closeAllConnections()
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})

test('administration validates inputs before directory commands and after authorization', async () => {
  const app = await createApp(true, {
    origin: 'http://localhost:3000',
    issuer: new URL('http://localhost:8080/realms/room-booking'),
    clientSecret: 'contract-client',
    sessionReaderSecret: 'contract-reader',
    directoryWriterSecret: 'contract-writer',
    operationKey: Buffer.alloc(32, 1).toString('base64'),
    sessionSecret: 'contract-test-session-secret-local-only',
  })
  const actorId = '63c9d26d-9bbb-4475-81fc-4d4c0b4e057c'
  const userId = '23a81be4-6d2c-42ea-924e-66859aee8832'
  const operationId = '98d1f87b-606a-4fa0-8beb-dcdbc3ac767e'
  let auth = 'anonymous'
  let permissions = ['users:read', 'users:manage', 'rooms:read', 'rooms:manage', 'schedules:read', 'schedules:manage', 'bookings:read', 'bookings:cancel', 'audit:read']
  app.get(SessionAccess).verify = async req => {
    if (auth === 'anonymous') return 'invalid'
    if (auth === 'outage') return 'unavailable'
    req.roomBookingActor = {
      employeeId: actorId, sessionId: 'sid', generation: 0, role: auth,
      expiresAt: Date.now() + 1000, issuer: 'http://localhost:8080/realms/room-booking', subject: 'actor',
    }
    req.roomBookingProfile = { permissions: auth === 'administrator' ? permissions : [] }
    // The mock does not persist a browser session.
    Object.defineProperty(req.session, 'providerSid', { value: 'provider-sid', configurable: true })
    return 'valid'
  }
  const calls = []
  const users = app.get(UserManagementService)
  users.list = async (_actor, query) => ({ items: [], page: query.page, pageSize: query.pageSize, total: 0 })
  users.command = async (actor, key, input) => {
    calls.push({ actor, key, input })
    return { status: 201, location: '/api/admin/users/' + userId, body: { operationId, userId, state: 'completed', email: 'requested' } }
  }
  try {
    await app.listen(0, '127.0.0.1')
    const base = await app.getUrl()
    const create = '/api/admin/users'
    const headers = { Origin: 'http://localhost:3000', 'Content-Type': 'application/json', 'Idempotency-Key': operationId }
    const request = (path, options) => fetch(base + path, options)
    const check = async (path, options, expected, code) => {
      const response = await request(path, options)
      assert.equal(response.status, expected, path)
      assert.equal(response.headers.get('Cache-Control'), 'no-store')
      assert.equal((await response.json()).code, code)
    }
    await check(create, { method: 'POST', headers, body: '{truncated' }, 401, 'AUTHENTICATION_REQUIRED')
    await check(create + '/%FF/status', { method: 'PUT', headers }, 401, 'AUTHENTICATION_REQUIRED')
    auth = 'employee'
    await check(create, { method: 'POST', headers, body: '{truncated' }, 403, 'ADMIN_REQUIRED')
    await check(create + '/%FF/status', { method: 'PUT', headers }, 403, 'ADMIN_REQUIRED')
    auth = 'outage'
    await check(create, {}, 503, 'IDENTITY_UNAVAILABLE')
    auth = 'administrator'
    const allPermissions = permissions
    for (const [permission, path, options] of [
      ['bookings:read', '/api/admin/bookings?status=invalid', {}],
      ['audit:read', '/api/admin/audit?area=invalid', {}],
      ['bookings:cancel', '/api/admin/bookings/' + userId + '/cancel', { method: 'POST', headers, body: '{' }],
    ]) {
      permissions = allPermissions.filter(value => value !== permission)
      await check(path, options, 403, 'ADMIN_REQUIRED')
      permissions = allPermissions
      await check(path, options, 400, 'INVALID_REQUEST')
    }
    await check(create + '/%FF/status', { method: 'PUT', headers: { ...headers, Origin: 'http://elsewhere.test' } }, 403, 'INVALID_ORIGIN')
    await check(create, { method: 'POST', headers: { ...headers, Origin: 'http://elsewhere.test' }, body: '{truncated' }, 403, 'INVALID_ORIGIN')
    await check(create + '/%FF/status', { method: 'PUT', headers }, 400, 'INVALID_REQUEST')
    await check(create, { method: 'POST', headers, body: '{truncated' }, 400, 'INVALID_REQUEST')
    await check(create, { method: 'POST', headers, body: '{"username":"ana","username":"bob","firstName":"Ana","lastName":"Rivera","email":"ana@example.test"}' }, 400, 'INVALID_REQUEST')
    await check(create, { method: 'POST', headers, body: '{"username":"ana","firstName":"Ana","lastName":"Rivera","email":"ana@example.test","password":"unsafe"}' }, 400, 'INVALID_REQUEST')
    await check(create + '?page=1&page=2', {}, 400, 'INVALID_REQUEST')
    await check(create + '?q=%FF', {}, 400, 'INVALID_REQUEST')
    await check(create + '/' + userId + '?q=forbidden', {}, 400, 'INVALID_REQUEST')
    await check(create + '/' + userId + '/profile', { method: 'PATCH', headers, body: '{"version":"v1","email":"ana@example.test"}' }, 400, 'INVALID_REQUEST')
    assert.equal(calls.length, 0)
    assert.deepEqual(await (await request(create + '?page=2&pageSize=10')).json(), { items: [], page: 2, pageSize: 10, total: 0 })
    const response = await request(create, { method: 'POST', headers,
      body: JSON.stringify({ username: 'ANA.Rivera', firstName: ' Ana ', lastName: 'Rivera', email: 'ana@example.test' }) })
    assert.equal(response.status, 201)
    assert.equal(response.headers.get('Location'), '/api/admin/users/' + userId)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].input, { action: 'create', username: 'ana.rivera', firstName: 'Ana', lastName: 'Rivera', email: 'ana@example.test' })
    assert.equal(calls[0].key, operationId)
    assert.equal(calls[0].actor.providerSid, 'provider-sid')
  } finally {
    await app.close()
  }
})

test('administration normalizes valid contracts and detects repeated JSON names', () => {
  const userId = '23a81be4-6d2c-42ea-924e-66859aee8832'
  assert.deepEqual(parseDirectoryQuery({ q: ' Ana ', role: 'administrator', status: 'enabled' }),
    { q: 'Ana', role: 'administrator', status: 'enabled', page: 1, pageSize: 20 })
  assert.equal(parseUuid(userId.toUpperCase()), userId)
  assert.deepEqual(parseAdminCommand('profile', { version: 'v7', email: 'new@example.test', confirmEmailChange: true, reason: 'Office update' }, userId), {
    action: 'profile', userId, version: 'v7', email: 'new@example.test', confirmEmailChange: true, reason: 'Office update',
  })
  for (const query of [{ page: '0' }, { pageSize: '101' }, { q: ['ana', 'bob'] }, { q: ' ' }, { role: 'unknown' }]) {
    assert.throws(() => parseDirectoryQuery(query), error => error.code === 'INVALID_REQUEST')
  }
  assert.equal(hasRepeatedJsonFields('{"name":"A","na\\u006de":"B"}'), true)
  assert.equal(hasRepeatedJsonFields('{"first":{"name":"A"},"second":{"name":"B"}}'), false)
  assert.equal(hasRepeatedJsonFields('{"text":"\\\"name\\\": \\\"A\\\"", "name":"B"}'), false)
  assert.throws(() => parseAdminCommand('create', { username: 'service-account-reserved', firstName: 'Service', lastName: 'Account',
    email: 'service@example.test' }), error => error.code === 'INVALID_REQUEST')
})

test('directory adapter uses the fixed extension boundary and never retries an ambiguous write', async t => {
  const root = '/realms/room-booking/room-booking-directory'
  const tokenPath = '/realms/room-booking/protocol/openid-connect/token'
  const profile = { subject: 'employee-keycloak-id', username: 'ana', firstName: 'Ana', lastName: 'Rivera',
    email: 'ana@example.test', emailVerified: true, enabled: true, role: 'employee', directRoles: ['employee'],
    effectiveRoles: ['employee'], requiredActions: [], marker: null, protected: false }
  const config = { origin: 'http://localhost:3000', issuer: new URL('http://localhost:8080/realms/room-booking'),
    backchannel: new URL('http://keycloak:8080'), directoryEnabled: true, directoryWriterSecret: 'test-writer' }
  let tokenRequests = 0, failedMutation = false, unknownOutcome = false, failNextAuth = false
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, 'http://keycloak:8080')
    assert.equal(options.headers.Host, 'localhost:8080')
    assert.equal(options.redirect, 'error')
    const path = url.pathname
    if (path === tokenPath) {
      tokenRequests++
      assert.equal(options.body.get('grant_type'), 'client_credentials')
      assert.equal(options.body.get('client_id'), 'room-booking-directory-writer')
      return Response.json({ access_token: `writer-${tokenRequests}`, expires_in: 60 })
    }
    assert.ok(path.startsWith(root + '/users'), 'Every provider operation must use the realm extension')
    assert.equal(options.headers.Authorization, `Bearer writer-${tokenRequests}`)
    const method = options.method
    calls.push({ path, method, body: options.body && JSON.parse(options.body) })
    if (method === 'GET') {
      if (failNextAuth) { failNextAuth = false; return new Response(null, { status: 401 }) }
      if (path.endsWith('/sessions')) return Response.json(['provider-session'])
      if (path === root + '/users') return Response.json([profile])
      assert.equal(path, `${root}/users/${profile.subject}`)
      return Response.json(profile)
    }
    if (failedMutation) throw new TypeError('Simulated loss of acknowledgement')
    if (unknownOutcome) return Response.json({ unexpected: true })
    if (path === root + '/users' && method === 'POST') return Response.json({ subject: 'created-keycloak-id' }, { status: 201 })
    return new Response(null, { status: 204 })
  })
  const adapter = new KeycloakDirectory(config)
  assert.deepEqual(await adapter.list(), [profile])
  failNextAuth = true
  assert.deepEqual(await adapter.get(profile.subject), profile)
  assert.equal(tokenRequests, 2)
  const create = { username: 'ana2', firstName: 'Ana', lastName: 'Rivera', email: 'ana2@example.test', marker: 'server-generated' }
  assert.equal(await adapter.createDisabled({ ...create, credentials: 'unexpected' }), 'created-keycloak-id')
  assert.deepEqual(calls.at(-1).body, create)
  await adapter.update(profile.subject, { firstName: 'Changed', credentials: 'unexpected' })
  assert.deepEqual(calls.at(-1).body, { firstName: 'Changed' })
  await adapter.assignRole(profile.subject, 'administrator', true)
  assert.deepEqual(calls.at(-1), { path: `${root}/users/${profile.subject}/role`, method: 'PUT', body: { role: 'administrator', assigned: true } })
  await assert.rejects(adapter.assignRole(profile.subject, 'realm-admin', true), { kind: 'rejected' })
  assert.deepEqual(await adapter.sessions(profile.subject), ['provider-session'])
  await adapter.credentialEmail(profile.subject, 'reset')
  assert.deepEqual(calls.at(-1), { path: `${root}/users/${profile.subject}/credential-email`, method: 'POST', body: { purpose: 'reset' } })
  const mutationCount = calls.filter(call => call.method === 'POST').length
  failedMutation = true
  await assert.rejects(adapter.credentialEmail(profile.subject, 'reset'), { kind: 'ambiguous' })
  assert.equal(calls.filter(call => call.method === 'POST').length, mutationCount + 1)
  failedMutation = false
  unknownOutcome = true
  await assert.rejects(adapter.credentialEmail(profile.subject, 'reset'), { kind: 'ambiguous' })
  const disabled = new KeycloakDirectory({ ...config, directoryEnabled: false })
  await assert.rejects(disabled.list(), { kind: 'unavailable' })
})
