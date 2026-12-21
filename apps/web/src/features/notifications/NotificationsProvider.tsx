import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { useScheduleRefresh } from '../../shared/useScheduleRefresh'
import { useToast } from '../../shared/ui/Toast'
import { getJson, SessionExpired } from '../availability/availability'
import { markNotificationRead, NotificationUnavailable, type NotificationInbox } from './notifications'

type NotificationsState = {
  inbox: NotificationInbox | null
  loading: boolean
  failed: boolean
  marking: boolean
  refresh: () => void
  markRead: (id?: string) => Promise<boolean>
}

const NotificationsContext = createContext<NotificationsState | null>(null)

export function NotificationsProvider({ onSessionExpired, children }: {
  onSessionExpired: () => void
  children: ReactNode
}) {
  const [inbox, setInbox] = useState<NotificationInbox | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [marking, setMarking] = useState(false)
  const listRequest = useRef<AbortController | null>(null)
  const markRequest = useRef<AbortController | null>(null)
  const notify = useToast()
  const { pathname } = useLocation()
  const previousPath = useRef(pathname)

  const refresh = useCallback(async () => {
    listRequest.current?.abort()
    const controller = new AbortController()
    listRequest.current = controller
    const { signal } = controller
    setLoading(true)
    setFailed(false)
    try {
      const result = await getJson<NotificationInbox>('/api/notifications', signal)
      if (!signal.aborted) setInbox(result)
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof SessionExpired) onSessionExpired()
      else setFailed(true)
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }, [onSessionExpired])

  useScheduleRefresh(refresh)
  useEffect(() => {
    void refresh()
    return () => {
      listRequest.current?.abort()
      markRequest.current?.abort()
    }
  }, [refresh])

  useEffect(() => {
    if (previousPath.current !== pathname && pathname === '/notifications') void refresh()
    previousPath.current = pathname
  }, [pathname, refresh])

  async function markRead(id?: string) {
    if (markRequest.current || loading || failed) return false
    const controller = new AbortController()
    markRequest.current = controller
    setMarking(true)
    try {
      await markNotificationRead(id, controller.signal)
      if (controller.signal.aborted) return false
      notify({ tone: 'success', message: id ? 'Notification marked as read.' : 'All notifications marked as read.' })
      await refresh()
      return !controller.signal.aborted
    } catch (error) {
      if (controller.signal.aborted) return false
      if (error instanceof SessionExpired) {
        onSessionExpired()
        return false
      }
      notify(error instanceof NotificationUnavailable
        ? { tone: 'warning', message: 'This notification is no longer available. The inbox will refresh.' }
        : { tone: 'error', message: 'Unable to confirm read status. Refresh the inbox and try again.' })
      await refresh()
      return false
    } finally {
      markRequest.current = null
      if (!controller.signal.aborted) setMarking(false)
    }
  }

  return (
    <NotificationsContext.Provider value={{ inbox, loading, failed, marking, refresh, markRead }}>
      {children}
    </NotificationsContext.Provider>
  )
}

export function useNotifications() {
  const state = useContext(NotificationsContext)
  if (!state) throw new Error('Notifications require an authenticated workspace.')
  return state
}
