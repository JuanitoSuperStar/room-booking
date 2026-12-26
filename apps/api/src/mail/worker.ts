import type { Pool } from 'pg'
import { normalizeEmail, recipientDigest } from '../auth/email-address'
import { ReaderPermissionError, type KeycloakReader } from '../auth/keycloak-reader'
import { accessRole } from '../auth/roles'
import type { BookingEvent, Outcome } from './transport'

type Claim = { id: string; token: string; issuer: string; subject: string; clientId: string }
type Send = (id: string, address: string, event: BookingEvent) => Promise<Outcome>

export class BookingMailWorker {
  constructor(
    private readonly pool: Pool,
    private readonly reader: Pick<KeycloakReader, 'readRecipient'>,
    private readonly config: { issuer: URL; sessionSecret: string },
    private readonly send: Send,
  ) {}

  async runOnce() {
    const { rows: [{ job }] } = await this.pool.query<{ job: Claim | null }>(
      'SELECT public.claim_booking_email() AS job',
    )
    if (!job) return false

    const finish = (outcome: Outcome) => this.pool.query(
      'SELECT public.finish_booking_email($1,$2,$3)', [job.id, job.token, outcome],
    )
    let address: string | undefined
    let role: string | null = null
    if (job.issuer === this.config.issuer.href && job.clientId) {
      try {
        const profile = await this.reader.readRecipient(job.subject, job.clientId)
        if (profile.status === 'valid' && profile.emailVerified && !profile.requiredActions.length) {
          address = normalizeEmail(profile.email)
          role = accessRole(profile.roles)
        }
      } catch (error) {
        if (error instanceof ReaderPermissionError) console.error('Booking mail reader permission denied.')
        await finish('retry')
        return true
      }
    }
    const digest = recipientDigest(this.config.sessionSecret, job.issuer, job.subject, address)
    const { rows: [{ event }] } = await this.pool.query<{ event: BookingEvent | null }>(
      'SELECT public.authorize_booking_email($1,$2,$3,$4) AS event', [job.id, job.token, digest, role],
    )
    if (event && address) {
      const outcome = await this.send(job.id, address, event).catch(() => 'uncertain' as const)
      await finish(outcome)
    }
    return true
  }
}
