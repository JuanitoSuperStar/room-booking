import { notificationError } from './notification-errors'

export const reminderOptions = [15, 30, 60]
const switches = ['confirmation', 'cancellation', 'reschedule', 'reminder']
export type Preferences = {
  version: number
  confirmation: boolean
  cancellation: boolean
  reschedule: boolean
  reminder: boolean
  reminderMinutes: number
}

export function parsePreferences(input: unknown): Preferences {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw notificationError('INVALID_PREFERENCES')
  const fields = input as Record<string, unknown>
  if (Object.keys(fields).length !== switches.length + 2 ||
      switches.some(key => typeof fields[key] !== 'boolean') ||
      typeof fields.version !== 'number' || !Number.isInteger(fields.version) ||
      fields.version < 1 || fields.version > 2147483647 ||
      typeof fields.reminderMinutes !== 'number' || !reminderOptions.includes(fields.reminderMinutes)) {
    throw notificationError('INVALID_PREFERENCES')
  }
  return fields as Preferences
}
