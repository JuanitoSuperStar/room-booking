import { setTimeout as delay } from 'node:timers/promises'
import { Pool } from 'pg'
import { readIdentityConfig } from '../auth/auth-config'
import { KeycloakReader } from '../auth/keycloak-reader'
import { createTransport } from './transport'
import { BookingMailWorker } from './worker'

async function main() {
  const mode = process.env.BOOKING_MAIL_MODE ?? 'disabled'
  if (mode === 'disabled') return
  const config = readIdentityConfig()
  const reader = new KeycloakReader(config)
  const send = createTransport(mode, config.origin)
  const pool = new Pool({ connectionString: process.env.MAIL_DATABASE_URL, connectionTimeoutMillis: 5000 })
  pool.on('error', () => console.error('Booking mail database unavailable.'))
  const worker = new BookingMailWorker(pool, reader, config, send)
  let stopped = false
  const stop = () => { stopped = true }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  try {
    while (!stopped) {
      try {
        if (await worker.runOnce()) continue
      } catch {
        console.error('Booking mail worker could not complete an operation.')
      }
      await delay(1000)
    }
  } finally {
    await pool.end()
  }
}

void main().catch(() => {
  console.error('Booking mail worker startup failed.')
  process.exitCode = 1
})
