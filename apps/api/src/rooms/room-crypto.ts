import { createHmac, timingSafeEqual } from 'node:crypto'
import type { RoomChange, StatusChange } from './room-contract'

export class RoomSigning {
  private readonly commandKey: Buffer
  private readonly impactKey: Buffer

  constructor(secret: string) {
    this.commandKey = createHmac('sha256', secret).update('room-booking:room-command:v1').digest()
    this.impactKey = createHmac('sha256', secret).update('room-booking:room-impact:v1').digest()
  }
  fingerprint(change: RoomChange) {
    return createHmac('sha256', this.commandKey).update(JSON.stringify(change)).digest('hex')
  }
  private signature(actorId: string, roomId: string, change: Pick<StatusChange, 'version' | 'active' | 'reason'>, digest: string, expiry: number) {
    return createHmac('sha256', this.impactKey).update(JSON.stringify([actorId, roomId, change.version, change.active, change.reason, digest, expiry])).digest('hex')
  }
  sign(actorId: string, roomId: string, change: Pick<StatusChange, 'version' | 'active' | 'reason'>, digest: string, expiry: number) {
    return `${expiry}.${digest}.${this.signature(actorId, roomId, change, digest, expiry)}`
  }
  verify(actorId: string, roomId: string, change: StatusChange): { digest: string; expiry: number } | null {
    if (!change.impactToken) return null
    const [expires, digest, signature] = change.impactToken.split('.')
    const expiry = Number(expires)
    if (!Number.isSafeInteger(expiry) || expiry <= 0 || !/^[a-f0-9]{64}$/.test(digest) || !/^[a-f0-9]{64}$/.test(signature)) return null
    const expected = this.signature(actorId, roomId, change, digest, expiry)
    return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex')) ? { digest, expiry } : null
  }
}
