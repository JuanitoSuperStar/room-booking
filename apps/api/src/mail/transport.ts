import nodemailer from 'nodemailer'
import { normalizeEmail } from '../auth/email-address'

type Interval = { roomName: string; date: string; startTime: string; endTime: string }
export type BookingEvent = {
  type: 'SERIES_CANCELED'
  count: number
  occurrences: Interval[]
} | {
  type: 'SERIES_CONFIRMED'
  roomName: string
  dates: string[]
  count: number
  startTime: string
  endTime: string
} | {
  type: 'BOOKING_REMINDER' | 'BOOKING_CONFIRMED' | 'BOOKING_RESCHEDULED' | 'BOOKING_CANCELED'
  current: Interval
  previous: Interval | null
  admin: boolean
}
export type Outcome = 'accepted' | 'failed' | 'retry' | 'uncertain'

function interval(snapshot: Interval) {
  const date = new Date(snapshot.date + 'T00:00:00Z').toLocaleDateString('en-GB', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  })
  return `${snapshot.roomName}, ${date}, ${snapshot.startTime}–${snapshot.endTime}`
}

export function bookingMessage(event: BookingEvent, origin: string) {
  if (event.type === 'SERIES_CONFIRMED' || event.type === 'SERIES_CANCELED') {
    const lines = event.type === 'SERIES_CONFIRMED'
      ? event.dates.map(date => interval({ ...event, date }))
      : event.occurrences.map(interval)
    return {
      subject: event.type === 'SERIES_CONFIRMED' ? 'Booking series confirmed' : 'Booking series canceled',
      text: `${event.count} bookings (Bolivia time)
${lines.join('\n')}

Open your notifications
${origin}/notifications`,
    }
  }
  const current = interval(event.current)
  const subjects = {
    BOOKING_REMINDER: 'Upcoming booking',
    BOOKING_CONFIRMED: 'Booking confirmed',
    BOOKING_CANCELED: 'Booking canceled',
    BOOKING_RESCHEDULED: 'Booking rescheduled',
  }
  const times = event.type === 'BOOKING_RESCHEDULED'
    ? `Previous booking in ${interval(event.previous!)}. New booking in ${current}`
    : current
  const canceled = event.type === 'BOOKING_CANCELED' && event.admin ? ' Canceled by administration.' : ''
  return {
    subject: subjects[event.type],
    text: `${times} (Bolivia time).${canceled}

Open your notifications
${origin}/notifications`,
  }
}

export function createTransport(mode: string, origin: string, timeouts = {
  connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000,
}) {
  const { BOOKING_SMTP_HOST: host, BOOKING_SMTP_PORT: rawPort, BOOKING_SMTP_FROM: sender,
    BOOKING_SMTP_USER: user, BOOKING_SMTP_PASSWORD: pass, BOOKING_SMTP_TLS: tls } = process.env
  const from = normalizeEmail(sender)
  const port = Number(rawPort)
  const local = mode === 'mailpit'
  if (!host || !from || !Number.isInteger(port) || port < 1 || port > 65535 ||
      (local && (!['mailpit', '127.0.0.1'].includes(host) || !from.endsWith('@example.test'))) ||
      (!local && (mode !== 'smtp' || !user || !pass || !['implicit', 'starttls'].includes(tls ?? '')))) {
    throw new Error('Invalid booking mail configuration.')
  }
  const smtp = nodemailer.createTransport({
    host, port, secure: !local && tls === 'implicit', requireTLS: !local && tls === 'starttls',
    auth: local ? undefined : { user: user!, pass: pass! },
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    ...timeouts,
    logger: false, debug: false, disableFileAccess: true, disableUrlAccess: true,
  })
  return async (id: string, to: string, event: BookingEvent): Promise<Outcome> => {
    if (local && !to.endsWith('@example.test')) return 'failed'
    try {
      const info = await smtp.sendMail({
        from, to, messageId: `<${id}@${from.split('@')[1]}>`, ...bookingMessage(event, origin),
      })
      return info.accepted.length === 1 && !info.rejected.length ? 'accepted' : 'uncertain'
    } catch (error) {
      const failure = error as { responseCode?: number; code?: string; errno?: string; timeoutType?: string }
      // A socket close can happen after DATA. Only retry explicit refusals or
      // errors that prove the connection never reached the relay.
      if (failure.responseCode && failure.responseCode >= 400 && failure.responseCode < 500) return 'retry'
      if (failure.responseCode && failure.responseCode >= 500 && failure.responseCode < 600) return 'failed'
      if (failure.code === 'ETIMEDOUT' &&
          (failure.timeoutType === 'CONNECT_TIMEOUT' || failure.timeoutType === 'GREETING_TIMEOUT')) return 'retry'
      if (failure.code === 'EDNS' || failure.errno === 'ECONNREFUSED') return 'retry'
      return 'uncertain'
    }
  }
}
