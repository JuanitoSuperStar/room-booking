import { useCallback, useEffect, useRef, useState } from 'react'
import { useScheduleRefresh } from '../../shared/useScheduleRefresh'
import { getJson, ResourceNotFound, SessionExpired, type Availability, type Room } from './availability'

type Catalog = { path: string; attempt: number; rooms: Room[] | null }
type Snapshot = {
  date: string
  catalog: Catalog
  schedules: Availability[] | null
  missingRooms: string[]
}

export function useRoomSchedules(date: string, onSessionExpired: () => void, query = '') {
  const path = '/api/rooms' + (query ? '?' + query : '')
  const [attempt, setAttempt] = useState(0)
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const recovered = useRef<string | null>(null)

  const refresh = useCallback(() => {
    recovered.current = null
    setAttempt(value => value + 1)
  }, [])
  useScheduleRefresh(refresh)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    getJson<Room[]>(path, signal).then(rooms => {
      if (!signal.aborted) setCatalog({ path, attempt, rooms })
    }).catch(error => {
      if (signal.aborted) return
      if (error instanceof SessionExpired) onSessionExpired()
      else setCatalog({ path, attempt, rooms: null })
    })
    return () => controller.abort()
  }, [path, attempt, onSessionExpired])

  const currentCatalog = catalog?.path === path && catalog.attempt === attempt ? catalog : null
  useEffect(() => {
    if (!currentCatalog?.rooms?.length) return
    const controller = new AbortController()
    const { signal } = controller
    const rooms = currentCatalog.rooms
    const requests = rooms.map(room => getJson<Availability>(
      `/api/rooms/${encodeURIComponent(room.id)}/availability?date=${encodeURIComponent(date)}`, signal,
    ))
    Promise.allSettled(requests).then(results => {
      if (signal.aborted) return
      if (results.some(result => result.status === 'rejected' && result.reason instanceof SessionExpired)) {
        onSessionExpired()
        return
      }
      const missingRooms = rooms.filter((_, index) => {
        const result = results[index]
        return result.status === 'rejected' && result.reason instanceof ResourceNotFound
      }).map(room => room.id)
      const recoveryKey = JSON.stringify([path, date])
      if (missingRooms.length && recovered.current !== recoveryKey) {
        // The catalog and availability reads are separate. Re-read the catalog
        // once if a room disappears between them.
        recovered.current = recoveryKey
        setAttempt(value => value + 1)
        return
      }
      if (!missingRooms.length) recovered.current = null
      const failed = results.some(result => result.status === 'rejected' && !(result.reason instanceof ResourceNotFound))
      const schedules = failed ? null : results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
      setSnapshot({ date, catalog: currentCatalog, schedules, missingRooms })
    })
    return () => controller.abort()
  }, [currentCatalog, date, onSessionExpired])

  const current = snapshot?.date === date && snapshot.catalog === currentCatalog ? snapshot : null
  const roomError = currentCatalog !== null && currentCatalog.rooms === null
  const rooms = currentCatalog?.rooms?.filter(room => !current?.missingRooms.includes(room.id)) ?? null
  const failed = roomError || current?.schedules === null
  const loading = !failed && (rooms === null || (rooms.length > 0 && current === null))

  return { rooms, roomError, schedules: current?.schedules, failed, loading, refresh, attempt }
}
