import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { AdminCommand } from './admin-contract'
import type { DirectoryUser } from './keycloak-directory'
import type { ManagedUser } from './user-policy'

export type RecoveryData = { command: AdminCommand; before?: ManagedUser; subject?: string; created?: DirectoryUser }

export function sealRecovery(key: Buffer, data: RecoveryData) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
}

export function openRecovery(key: Buffer, value: string): RecoveryData {
  const data = Buffer.from(value, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
  decipher.setAuthTag(data.subarray(12, 28))
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8'))
}
