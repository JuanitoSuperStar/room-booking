import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { createApp } from '../apps/api/dist/app.js'
import { verifyWebSurface } from './web-smoke.mjs'

test('serves the web build, health endpoint, and OpenAPI documentation', async () => {
  const app = await createApp(true, {
    origin: 'http://localhost:3000',
    issuer: new URL('http://localhost:8080/realms/room-booking'),
    clientSecret: 'openapi-test-client',
    sessionSecret: 'openapi-test-session-secret-local-only',
  })
  try {
    await app.listen(0, '127.0.0.1')
    const base = await app.getUrl()
    const contract = await verifyWebSurface(base)
    assert.equal((await fetch(base + '/api/unknown-route')).status, 404)
    assert.equal((await fetch(base + '/unknown-page')).status, 404)

    const login = contract.paths['/api/auth/login'].post
    const callback = contract.paths['/api/auth/callback'].get
    const profile = contract.paths['/api/auth/me'].get
    const logout = contract.paths['/api/auth/logout'].post
    assert.deepEqual(Object.keys(login.responses), ['303', '403', '502'])
    assert.deepEqual(Object.keys(callback.responses), ['302', '400', '401', '403'])
    assert.deepEqual(Object.keys(profile.responses), ['200', '401'])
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
    const availability = contract.paths['/api/rooms/{roomId}/availability'].get
    assert.deepEqual(Object.keys(rooms.responses), ['200', '401'])
    assert.deepEqual(Object.keys(availability.responses), ['200', '400', '401', '404'])
    assert.equal(rooms.responses['200'].content['application/json'].example.length, 3)
    const daily = availability.responses['200'].content['application/json']
    assert.deepEqual(daily.schema.properties.slots.items.properties.status.enum, ['available', 'occupied', 'past'])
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
    assert.deepEqual(Object.keys(booking.responses), ['201', '400', '401', '403', '404', '409'])
    assert.ok(booking.parameters.some(p => p.name === 'Origin' && p.in === 'header' && p.required))
    const bookingBody = booking.requestBody.content['application/json']
    assert.deepEqual(bookingBody.schema.required, ['roomId', 'date', 'startTime', 'durationMinutes'])
    assert.equal(bookingBody.schema.additionalProperties, false)
    assert.ok(bookingBody.examples.withTitle.value.title)
    assert.equal(bookingBody.examples.withoutTitle.value.title, undefined)
    for (const [status, code] of [['400', 'INVALID_BOOKING'], ['401', 'AUTHENTICATION_REQUIRED'], ['403', 'INVALID_ORIGIN'], ['404', 'ROOM_NOT_FOUND'], ['409', 'BOOKING_CONFLICT']]) {
      const body = booking.responses[status].content['application/json']
      assert.equal(body.example.code, code)
      assert.ok(body.example.message)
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

    const listBookings = contract.paths['/api/bookings'].get
    const cancelBooking = contract.paths['/api/bookings/{bookingId}'].delete
    assert.deepEqual(Object.keys(listBookings.responses), ['200', '400', '401'])
    assert.deepEqual(Object.keys(cancelBooking.responses), ['204', '400', '401', '403', '404', '409'])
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
    assert.deepEqual(Object.keys(notifications.responses), ['200', '400', '401'])
    assert.deepEqual(Object.keys(mark.responses), ['204', '400', '401', '403', '404'])
    assert.deepEqual(Object.keys(markAll.responses), ['204', '400', '401', '403'])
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

test('the shared web smoke rejects missing HTML, unavailable JavaScript and unavailable Swagger UI', async () => {
  let failure = 'page'
  const homeHtml = '<title>Room Booking</title><script type="module" src="/assets/index-hashed.js"></script>'
  const server = createServer((req, res) => {
    function send(status, type, body) {
      res.writeHead(status, { 'Content-Type': type })
      res.end(body)
    }

    if (req.url === '/api/health') return send(200, 'application/json', '{"status":"ok"}')
    if (req.url === '/api/openapi.json') return send(200, 'application/json', '{"info":{"title":"Room Booking API"},"paths":{"/api/health":{"get":{"responses":{"200":{}}}}}}')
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
