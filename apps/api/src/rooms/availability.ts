export const OFFICE_TIME_ZONE = 'America/La_Paz'
export const OPENING_HOURS = { startTime: '08:00', endTime: '18:00' }
export type Window = { startTime: string; endTime: string }
export type Slot = { startTime: string; endTime: string; status: 'available' | 'occupied' | 'past' | 'closed' }
export type Availability = {
  roomId: string
  date: string
  timeZone: typeof OFFICE_TIME_ZONE
  openingHours: Window | null
  openWindows: Window[]
  slots: Slot[]
}

export function calendarDate(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return
  const date = new Date(value + 'T00:00:00Z')
  if (!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value) return date
}
