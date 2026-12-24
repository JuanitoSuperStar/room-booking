export const amenities = ['display', 'whiteboard', 'video_conferencing', 'wifi', 'accessible'] as const
export type Amenity = typeof amenities[number]
export const amenityLabel: Record<Amenity, string> = {
  display: 'Display', whiteboard: 'Whiteboard', video_conferencing: 'Video conferencing', wifi: 'Wi-Fi', accessible: 'Accessible',
}
export type Room = { id: string; name: string; location: string | null; capacity: number | null; amenities: Amenity[]; active: boolean; version: number }
export type RoomDetail = Room & { futureBookingCount: number }
export type RoomPage = { items: Room[]; page: number; pageSize: number; total: number }
export type RoomFilters = { q: string; location: string; minCapacity: string; amenities: Amenity[]; status: '' | 'active' | 'inactive'; page: number }
export type RoomImpact = { roomId: string; version: number; affectedCount: number; affectedRanges: { date: string; startTime: string; endTime: string }[]; impactToken: string; expiresAt: string }
export type Metadata = { name: string; location: string; capacity: number; amenities: Amenity[] }
export type RoomCommand =
  | { action: 'create'; body: Metadata }
  | { action: 'edit'; roomId: string; body: Partial<Metadata> & { version: number } }
  | { action: 'status'; roomId: string; body: { version: number; active: boolean; reason: string; impactToken?: string } }

const errors: Record<string, string> = {
  INVALID_REQUEST: 'Check the room details and try again.', AUTHENTICATION_REQUIRED: 'Sign in to continue.',
  ADMIN_REQUIRED: 'Administrator access is required.', INVALID_ORIGIN: 'Invalid request origin.', ROOM_NOT_FOUND: 'Room not found.',
  STALE_ROOM: 'The room has changed. Reload the details and confirm again.', IMPACT_CHANGED: 'The affected reservations have changed. Preview the impact again.',
  ACTION_UNAVAILABLE: 'This action is unavailable for the current room.', IDEMPOTENCY_CONFLICT: 'The operation key was used for a different request.',
  IDENTITY_UNAVAILABLE: 'Identity verification is unavailable.', TEMPORARILY_UNAVAILABLE: 'The operation could not be confirmed. Retry using the same reference.',
  NETWORK_ERROR: 'The request could not be confirmed.', INVALID_RESPONSE: 'The room response could not be verified.', HTTP_ERROR: 'The room request failed.',
}
export class RoomAdminError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(errors[code] ?? errors.HTTP_ERROR)
    this.name = 'RoomAdminError'
  }
}
const root = '/api/admin/rooms'
const invalid = (): never => { throw new RoomAdminError(0, 'INVALID_RESPONSE') }
function object(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) invalid()
  return data as Record<string, unknown>
}
function string(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return invalid()
  return value
}
function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return invalid()
  return value
}
function room(data: unknown): Room {
  const item = object(data)
  if (typeof item.active !== 'boolean' || !Array.isArray(item.amenities)) return invalid()
  if (item.amenities.some(a => !amenities.includes(a)) || new Set(item.amenities).size !== item.amenities.length) return invalid()
  return { id: string(item.id), name: string(item.name), location: item.location === null ? null : string(item.location),
    capacity: item.capacity === null ? null : integer(item.capacity, 1, 1000), amenities: item.amenities as Amenity[], active: item.active, version: integer(item.version, 1) }
}
function roomPath(id: string) { return `${root}/${encodeURIComponent(id)}` }
async function request(path: string, expected: number, signal: AbortSignal, init?: RequestInit) {
  signal.throwIfAborted()
  const controller = new AbortController()
  let stop!: (reason: unknown) => void
  const interrupted = new Promise<never>((_, reject) => { stop = reject })
  function interrupt(reason: unknown) { stop(reason); controller.abort(reason) }
  const onAbort = () => interrupt(signal.reason)
  signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => interrupt(new RoomAdminError(0, 'NETWORK_ERROR')), 20_000)
  try {
    const response = await Promise.race([fetch(path, { ...init, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal }), interrupted])
    let data: unknown
    try { data = await Promise.race([response.json(), interrupted]) }
    catch (error) { if (controller.signal.aborted) throw controller.signal.reason; if (response.ok) throw error }
    if (!response.ok) {
      const code = data && typeof data === 'object' && 'code' in data && typeof data.code === 'string' && Object.hasOwn(errors, data.code) ? data.code
        : response.status === 401 ? 'AUTHENTICATION_REQUIRED' : response.status === 403 ? 'ADMIN_REQUIRED' : 'HTTP_ERROR'
      throw new RoomAdminError(response.status, code)
    }
    if (response.status !== expected) invalid()
    return data
  } catch (error) {
    if (signal.aborted) throw signal.reason
    if (error instanceof RoomAdminError) throw error
    throw new RoomAdminError(0, 'NETWORK_ERROR')
  } finally { clearTimeout(timer); signal.removeEventListener('abort', onAbort) }
}
export async function listRooms(filters: RoomFilters, signal: AbortSignal): Promise<RoomPage> {
  const params = new URLSearchParams({ page: String(filters.page), pageSize: '20' })
  if (filters.q.trim()) params.set('q', filters.q.trim())
  if (filters.location.trim()) params.set('location', filters.location.trim())
  if (filters.minCapacity) params.set('minCapacity', filters.minCapacity)
  if (filters.status) params.set('status', filters.status)
  for (const amenity of filters.amenities) params.append('amenity', amenity)
  const data = object(await request(`${root}?${params}`, 200, signal))
  if (!Array.isArray(data.items)) return invalid()
  const items = data.items.map(room)
  const page = integer(data.page, 1), pageSize = integer(data.pageSize, 1, 100), total = integer(data.total)
  if (page !== filters.page || pageSize !== 20 || items.length !== Math.min(20, Math.max(0, total - (page - 1) * 20)) || new Set(items.map(item => item.id)).size !== items.length) invalid()
  return { items, page, pageSize, total }
}
export async function getRoom(id: string, signal: AbortSignal): Promise<RoomDetail> {
  const data = object(await request(roomPath(id), 200, signal))
  const result = room(data)
  if (result.id !== id) invalid()
  return { ...result, futureBookingCount: integer(data.futureBookingCount) }
}
export async function previewDeactivation(roomId: string, version: number, reason: string, signal: AbortSignal): Promise<RoomImpact> {
  const data = object(await request(`${roomPath(roomId)}/impact`, 200, signal, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version, command: 'status', change: { active: false, reason } }) }))
  if (data.roomId !== roomId || data.version !== version || !Array.isArray(data.affectedRanges)) return invalid()
  const affectedCount = integer(data.affectedCount), expiresAt = string(data.expiresAt)
  if (data.affectedRanges.length !== Math.min(affectedCount, 20) || !Number.isFinite(Date.parse(expiresAt))) return invalid()
  const affectedRanges = data.affectedRanges.map(value => {
    const range = object(value)
    return { date: string(range.date), startTime: string(range.startTime), endTime: string(range.endTime) }
  })
  return { roomId, version, affectedCount, affectedRanges, impactToken: string(data.impactToken), expiresAt }
}
export async function executeRoomCommand(command: RoomCommand, idempotencyKey: string, signal: AbortSignal): Promise<Room> {
  const path = command.action === 'create' ? root : `${roomPath(command.roomId)}${command.action === 'status' ? '/status' : ''}`
  const method = command.action === 'create' ? 'POST' : command.action === 'edit' ? 'PATCH' : 'PUT'
  const result = room(await request(path, command.action === 'create' ? 201 : 200, signal, { method, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(command.body) }))
  if (command.action === 'create' && !result.active || command.action !== 'create' && result.id !== command.roomId) return invalid()
  return result
}
