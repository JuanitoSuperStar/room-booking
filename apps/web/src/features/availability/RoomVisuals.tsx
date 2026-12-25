import { Mountain, Sunrise, Trees } from 'lucide-react'
import { effectiveWindows, type Availability, type Slot } from './availability'

const roomIcons: Record<string, typeof Mountain> = {
  'room-andes': Mountain,
  'room-sajama': Sunrise,
  'room-tunari': Trees,
}

export function RoomIcon({ roomId }: { roomId: string }) {
  const Icon = roomIcons[roomId] ?? Mountain
  return <span className="room-icon"><Icon aria-hidden="true" /></span>
}

export function DayStrip({ slots }: { slots: Slot[] }) {
  return (
    <div className="bars" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${slots.length}, minmax(0, 1fr))` }}>
      {slots.map(slot => <span key={slot.startTime} data-state={slot.status} />)}
    </div>
  )
}

export function nextAvailable(availability: Availability | undefined, pending: boolean) {
  if (!availability) return pending ? 'Loading times…' : 'Unable to load'
  const windows = effectiveWindows(availability)
  if (!windows.length) return 'Closed'
  const next = availability.slots.find(slot => slot.status === 'available' &&
    windows.some(window => window.startTime <= slot.startTime && window.endTime >= slot.endTime))
  return next ? `Next at ${next.startTime}` : 'No open times'
}
