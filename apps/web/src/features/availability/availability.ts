export const roomAmenities = {
  display: 'Display',
  whiteboard: 'Whiteboard',
  video_conferencing: 'Video conferencing',
  wifi: 'Wi-Fi',
  accessible: 'Accessible',
}
export type RoomAmenity = keyof typeof roomAmenities
export type Room = {
  id: string
  name: string
  location?: string | null
  capacity?: number | null
  amenities?: RoomAmenity[]
}
export type Slot = { startTime: string; endTime: string; status: 'available' | 'occupied' | 'past' | 'closed' }
export type OpeningWindow = { startTime: string; endTime: string }
export type Availability = {
  roomId: string
  date: string
  timeZone: 'America/La_Paz'
  openingHours: OpeningWindow | null
  openWindows?: OpeningWindow[]
  slots: Slot[]
}

export function effectiveWindows(schedule: Availability) {
  // Older availability responses supplied a single continuous interval.
  return schedule.openWindows ?? (schedule.openingHours ? [schedule.openingHours] : [])
}

export class SessionExpired extends Error {}
export class ResourceNotFound extends Error {}

export async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: 'no-store' })
  if (response.status === 401) throw new SessionExpired()
  if (response.status === 404) throw new ResourceNotFound()
  if (!response.ok) throw new Error('The request failed.')
  return response.json()
}

export function officeDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now)
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)!.value).join('-')
}

function dateAtMidnight(date: string) {
  return new Date(date + 'T00:00:00Z')
}

export function isCalendarDate(date: string) {
  const day = dateAtMidnight(date)
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && !date.startsWith('0000') &&
    !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === date
}

export function moveDate(date: string, days: number) {
  const day = dateAtMidnight(date)
  day.setUTCDate(day.getUTCDate() + days)
  const next = day.toISOString().slice(0, 10)
  return isCalendarDate(next) ? next : date
}

export function dateLabel(date: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric',
  }).format(dateAtMidnight(date))
}
