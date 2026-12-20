import { useEffect, useState } from 'react'
import { getJson, SessionExpired, type Availability, type Room } from './availability'

type Snapshot = {
  date: string
  rooms: Room[]
  attempt: number
  schedules: Availability[] | null
}

export function useRoomSchedules(date: string, onSessionExpired: () => void) {
  const [rooms, setRooms] = useState<Room[] | null>(null)
  const [roomError, setRoomError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)

  // Recheck at the next slot boundary and when returning to the page.
  useEffect(() => {
    let timeout: number
    const refreshTimes = () => setAttempt(value => value + 1)
    function scheduleBoundary() {
      const halfHour = 30 * 60 * 1000
      timeout = window.setTimeout(() => {
        refreshTimes()
        scheduleBoundary()
      }, halfHour - (Date.now() % halfHour) + 50)
    }
    function onVisible() {
      if (document.visibilityState === 'visible') refreshTimes()
    }
    scheduleBoundary()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearTimeout(timeout)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  useEffect(() => {
    if (rooms !== null) return
    const controller = new AbortController()
    const { signal } = controller
    getJson<Room[]>('/api/rooms', signal).then(result => {
      if (!signal.aborted) setRooms(result)
    }).catch(error => {
      if (signal.aborted) return
      if (error instanceof SessionExpired) onSessionExpired()
      else setRoomError(true)
    })
    return () => controller.abort()
  }, [rooms, attempt, onSessionExpired])

  useEffect(() => {
    if (!rooms?.length) return
    const controller = new AbortController()
    const { signal } = controller
    const requests = rooms.map(room => getJson<Availability>(
      `/api/rooms/${encodeURIComponent(room.id)}/availability?date=${encodeURIComponent(date)}`, signal,
    ))
    setSnapshot(null)
    Promise.allSettled(requests).then(results => {
      if (signal.aborted) return
      if (results.some(result => result.status === 'rejected' && result.reason instanceof SessionExpired)) {
        onSessionExpired()
        return
      }
      const schedules = results.every(result => result.status === 'fulfilled')
        ? results.map(result => result.value) : null
      setSnapshot({ date, rooms, attempt, schedules })
    })
    return () => controller.abort()
  }, [rooms, date, attempt, onSessionExpired])

  const current = snapshot?.date === date && snapshot.rooms === rooms && snapshot.attempt === attempt ? snapshot : null
  const failed = roomError || current?.schedules === null
  const loading = !failed && (rooms === null || (rooms.length > 0 && current === null))

  function refresh() {
    setRooms(null)
    setSnapshot(null)
    setRoomError(false)
    setAttempt(value => value + 1)
  }

  return { rooms, roomError, schedules: current?.schedules, failed, loading, refresh }
}
