export const OFFICE_TIME_ZONE = 'America/La_Paz'
export const OPENING_HOURS = { startTime: '08:00', endTime: '18:00' }
export const INVALID_DATE = 'Date must be a valid YYYY-MM-DD calendar date.'
export const ROOM_NOT_FOUND = 'Room not found.'

export type Room = { id: string; name: string }
export type Slot = { startTime: string; endTime: string; status: 'available' | 'occupied' | 'past' }
export type Availability = {
  roomId: string
  date: string
  timeZone: typeof OFFICE_TIME_ZONE
  openingHours: typeof OPENING_HOURS | null
  slots: Slot[]
}

export function calendarDate(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return
  const date = new Date(value + 'T00:00:00Z')
  if (!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value) return date
}
