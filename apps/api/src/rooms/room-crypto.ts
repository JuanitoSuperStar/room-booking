import { createHmac, timingSafeEqual } from 'node:crypto'
import type { StatusChange } from './room-contract'
import type { ScheduleChange } from './schedule-contract'

type SignedChange = StatusChange | ScheduleChange

export class RoomSigning {
  private readonly commandKey: Buffer
  private readonly impactKey: Buffer

  constructor(secret: string) {
    this.commandKey = createHmac('sha256', secret).update('room-booking:room-command:v1').digest()
    this.impactKey = createHmac('sha256', secret).update('room-booking:room-impact:v1').digest()
  }
  fingerprint(change: unknown) {
    return createHmac('sha256', this.commandKey).update(JSON.stringify(change)).digest('hex')
  }
  private signature(actorId: string, roomId: string, change: SignedChange, digest: string, expiry: number) {
    const payload = 'action' in change ? [change] : [change.version, change.active, change.reason]
    return createHmac('sha256', this.impactKey).update(JSON.stringify([actorId, roomId, ...payload, digest, expiry])).digest('hex')
  }
  sign(actorId: string, roomId: string, change: SignedChange, digest: string, expiry: number) {
    return `${expiry}.${digest}.${this.signature(actorId, roomId, change, digest, expiry)}`
  }
  verify(actorId: string, roomId: string, change: SignedChange, token = 'impactToken' in change ? change.impactToken : undefined): { digest: string; expiry: number } | null {
    if (!token) return null
    const [expires, digest, signature] = token.split('.')
    const expiry = Number(expires)
    if (!Number.isSafeInteger(expiry) || expiry <= 0 || !/^[a-f0-9]{64}$/.test(digest) || !/^[a-f0-9]{64}$/.test(signature)) return null
    const expected = this.signature(actorId, roomId, change, digest, expiry)
    return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex')) ? { digest, expiry } : null
  }
}
