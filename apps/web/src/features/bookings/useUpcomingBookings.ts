import { useCallback, useEffect, useRef, useState } from 'react'
import { useScheduleRefresh } from '../../shared/useScheduleRefresh'
import { getJson, SessionExpired } from '../availability/availability'
import type { UpcomingBooking } from './booking'

export function useUpcomingBookings(onSessionExpired: () => void) {
  const [bookings, setBookings] = useState<UpcomingBooking[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const pending = useRef<AbortController | null>(null)

  const refresh = useCallback(() => {
    pending.current?.abort()
    setLoading(true)
    setFailed(false)
    setAttempt(value => value + 1)
  }, [])
  useScheduleRefresh(refresh)

  useEffect(() => {
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    getJson<UpcomingBooking[]>('/api/bookings', signal).then(result => {
      if (!signal.aborted) setBookings(result)
    }).catch(error => {
      if (signal.aborted) return
      if (error instanceof SessionExpired) onSessionExpired()
      else setFailed(true)
    }).finally(() => {
      if (!signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [attempt, onSessionExpired])

  function remove(bookingId: string) {
    refresh()
    setBookings(current => current.filter(booking => booking.id !== bookingId))
  }

  return { bookings, loading, failed, refresh, remove }
}
