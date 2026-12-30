import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { bookingMessage, createTransport } from '../apps/api/dist/mail/transport.js'
import { BookingMailWorker } from '../apps/api/dist/mail/worker.js'
import { recipientDigest } from '../apps/api/dist/auth/email-address.js'

const origin = 'https://booking.example.test'
const event = {
  type: 'BOOKING_RESCHEDULED', admin: false,
  previous: { roomName: 'Andes', date: '2027-01-04', startTime: '23:30', endTime: '24:00' },
  current: { roomName: 'Altiplano', date: '2027-01-05', startTime: '11:00', endTime: '11:30' },
}

test('mail renders immutable office intervals and a private inbox link', () => {
  const { subject, text } = bookingMessage(event, origin)
  assert.equal(subject, 'Booking rescheduled')
  assert.match(text, /Andes, 4 January 2027, 23:30–24:00/)
  assert.match(text, /Altiplano, 5 January 2027, 11:00–11:30/)
  assert.ok(text.endsWith(origin + '/notifications'))
  const reminder = bookingMessage({ ...event, type: 'BOOKING_REMINDER' }, origin)
  assert.equal(reminder.subject, 'Upcoming booking')
  assert.equal(reminder.text, 'Altiplano, 5 January 2027, 11:00–11:30 (Bolivia time).\n\nOpen your notifications\n' + origin + '/notifications')
  assert.match(bookingMessage({ ...event, type: 'BOOKING_CANCELED', admin: true }, origin).text, /Canceled by administration/)
})

test('uncertain identity defers without clearing the binding, ineligible profiles suppress', async () => {
  const job = { id: randomUUID(), token: randomUUID(), issuer: origin, subject: 'owner', clientId: 'application' }
  const calls = []
  const pool = { async query(sql, args) {
    calls.push(args)
    return { rows: [{ job, event: null }] }
  } }
  let profile
  const reader = { async readRecipient() {
    if (!profile) throw new Error('Incomplete identity data')
    return profile
  } }
  const worker = new BookingMailWorker(pool, reader, { issuer: { href: origin }, sessionSecret: 'test' },
    () => assert.fail('Cannot send'))
  await worker.runOnce()
  assert.deepEqual(calls.pop(), [job.id, job.token, 'retry'])
  profile = { status: 'valid', email: 'owner@example.test', emailVerified: false, roles: ['employee'], requiredActions: [] }
  await worker.runOnce()
  assert.deepEqual(calls.pop(), [job.id, job.token, null, null])
  profile.emailVerified = true
  await worker.runOnce()
  assert.deepEqual(calls.pop(), [job.id, job.token, recipientDigest('test', origin, 'owner', profile.email), 'employee'])
})

test('SMTP refuses before acceptance or drops the final acknowledgment', { timeout: 10_000 }, async t => {
  let greet = false
  let reply = '451 Try later'
  let submitted = 0
  let dropConnection = true
  const server = createServer(socket => {
    if (greet) socket.write('220 local.test SMTP\r\n')
    let buffer = ''
    let data = false
    socket.on('data', chunk => {
      buffer += chunk
      while (buffer.includes('\r\n')) {
        const line = buffer.slice(0, buffer.indexOf('\r\n'))
        buffer = buffer.slice(line.length + 2)
        if (data) {
          if (line === '.') {
            submitted++
            if (dropConnection) socket.destroy()
          }
        } else if (line.startsWith('RCPT TO') && reply) socket.write(reply + '\r\n')
        else if (line === 'DATA') {
          data = true
          socket.write('354 Send data\r\n')
        } else socket.write('250 OK\r\n')
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  process.env.BOOKING_SMTP_PORT = String(server.address().port)
  process.env.BOOKING_SMTP_HOST = '127.0.0.1'
  process.env.BOOKING_SMTP_FROM = 'bookings@example.test'
  const send = createTransport('mailpit', origin, {
    connectionTimeout: 2000, greetingTimeout: 100, socketTimeout: 1000,
  })
  const attempt = () => send(randomUUID(), 'recipient@example.test', event)
  assert.equal(await attempt(), 'retry', 'A missing greeting precedes submission')
  greet = true
  assert.equal(await attempt(), 'retry')
  reply = '550 Rejected'
  assert.equal(await attempt(), 'failed')
  assert.equal(submitted, 0)
  reply = null
  assert.equal(await attempt(), 'uncertain')
  assert.equal(submitted, 1)
  dropConnection = false
  assert.equal(await attempt(), 'uncertain', 'A socket timeout after DATA may follow acceptance')
  assert.equal(submitted, 2)
})

test('weekly previews validate inclusive dates and the booking grid before exclusions', async () => {
  const { parseSeriesPreview } = await import('../apps/api/dist/bookings/booking.js')
  const input = { roomId: 'room-andes', firstDate: '2030-01-07', endDate: '2030-03-31', startTime: '10:00', durationMinutes: 60 }
  assert.equal(parseSeriesPreview(input).title, null)
  assert.equal(parseSeriesPreview({ ...input, endDate: input.firstDate }).date, input.firstDate)
  for (const change of [
    { endDate: '2030-04-01' }, { endDate: '2030-01-06' }, { endDate: '2030-02-30' },
    { firstDate: '2030-01-07T00:00:00Z' }, { date: input.firstDate }, { excludedDates: [] },
    { startTime: '10:15' }, { durationMinutes: 45 }, { startTime: '23:30' }, { title: null },
    { firstDate: '9999-12-31', endDate: '9999-12-31', startTime: '23:30', durationMinutes: 30 },
  ]) assert.throws(() => parseSeriesPreview({ ...input, ...change }), { status: 400 })
})

test('weekly preview cleanup retries a failed startup, drains backlog and waits for shutdown', async t => {
  const { BookingsRepository } = await import('../apps/api/dist/bookings/bookings.repository.js')
  const repository = new BookingsRepository({ sessionSecret: 'fixture' })
  const batches = [new Error('unavailable'), 100, 1]
  const events = []
  let tick
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    assert.equal(ms, 60_000)
    tick = callback
    return { unref() {} }
  })
  t.mock.method(repository.pool, 'connect', async () => ({
    async query(sql) {
      if (!sql.includes('purge_series_previews')) return
      events.push('purge')
      const count = batches.shift()
      if (count instanceof Error) throw count
      return { rows: [{ count }] }
    },
    release() { events.push('release') },
  }))
  t.mock.method(repository.pool, 'end', async () => events.push('end'))
  repository.onModuleInit()
  await repository.cleanup
  assert.deepEqual(events, ['purge', 'release'])
  tick()
  await repository.cleanup
  assert.deepEqual(events, ['purge', 'release', 'purge', 'release', 'purge', 'release'])
  tick()
  await repository.onApplicationShutdown()
  assert.deepEqual(events.slice(-3), ['purge', 'release', 'end'])
})

test('series confirmation requires explicit unique calendar exclusions and an opaque preview ID', async () => {
  const { parseSeriesConfirmation } = await import('../apps/api/dist/bookings/booking.js')
  const input = { previewId: randomUUID(), excludedDates: [] }
  assert.deepEqual(parseSeriesConfirmation(input), input)
  for (const change of [
    { previewId: 'bad' }, { excludedDates: undefined }, { excludedDates: ['2030-02-30'] },
    { excludedDates: ['2030-01-07', '2030-01-07'] }, { excludedDates: [null] }, { owner: randomUUID() },
  ]) assert.throws(() => parseSeriesConfirmation({ ...input, ...change }), { status: 400 })
})

test('grouped mail includes the count and selected office dates once', () => {
  const { subject, text } = bookingMessage({
    type: 'SERIES_CONFIRMED', count: 2, dates: ['2030-01-07', '2030-01-21'],
    roomName: 'Andes', startTime: '10:00', endTime: '11:00',
  }, origin)
  assert.equal(subject, 'Booking series confirmed')
  assert.equal(text, '2 bookings (Bolivia time)\nAndes, 7 January 2030, 10:00–11:00\n' +
    'Andes, 21 January 2030, 10:00–11:00\n\nOpen your notifications\n' + origin + '/notifications')
})

test('grouped cancellation uses each occurrence’s last room and interval', () => {
  const { subject, text } = bookingMessage({
    type: 'SERIES_CANCELED', count: 2,
    occurrences: [
      { roomName: 'Andes', date: '2030-01-07', startTime: '10:00', endTime: '11:00' },
      { roomName: 'Sajama', date: '2030-01-22', startTime: '11:00', endTime: '11:30' },
    ],
  }, origin)
  assert.equal(subject, 'Booking series canceled')
  assert.match(text, /2 bookings/)
  assert.match(text, /Andes, 7 January 2030, 10:00–11:00/)
  assert.match(text, /Sajama, 22 January 2030, 11:00–11:30/)
})
