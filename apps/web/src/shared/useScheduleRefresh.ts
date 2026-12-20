import { createContext, useContext, useEffect, useRef } from 'react'

export const ScheduleRefreshContext = createContext(0)

export function useScheduleRefresh(refresh: () => void) {
  const revision = useContext(ScheduleRefreshContext)
  const previousRevision = useRef(revision)

  useEffect(() => {
    if (previousRevision.current !== revision) {
      previousRevision.current = revision
      refresh()
    }
  }, [revision, refresh])

  useEffect(() => {
    let timeout: number
    function scheduleBoundary() {
      const halfHour = 30 * 60 * 1000
      timeout = window.setTimeout(() => {
        if (document.visibilityState === 'visible' && document.hasFocus()) refresh()
        scheduleBoundary()
      }, halfHour - (Date.now() % halfHour) + 50)
    }
    scheduleBoundary()
    return () => window.clearTimeout(timeout)
  }, [refresh])
}
