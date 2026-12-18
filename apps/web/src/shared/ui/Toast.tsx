import { AlertCircle, CheckCircle, Info, X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'

type ToastMessage = { tone: 'success' | 'warning' | 'error'; message: string }
const ToastContext = createContext<((message: ToastMessage) => void) | null>(null)
const icons = { success: CheckCircle, warning: Info, error: AlertCircle }

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastMessage | null>(null)
  const notify = useCallback((message: ToastMessage) => setToast({ ...message }), [])

  useEffect(() => {
    if (!toast || toast.tone === 'error') return
    const timeout = window.setTimeout(() => setToast(null), 6500)
    return () => window.clearTimeout(timeout)
  }, [toast])

  const Icon = toast ? icons[toast.tone] : Info
  return (
    <ToastContext.Provider value={notify}>
      {children}
      {toast && (
        <div className="toast" data-tone={toast.tone}>
          <Icon aria-hidden="true" />
          <p role={toast.tone === 'error' ? 'alert' : 'status'}>{toast.message}</p>
          <button className="quiet icon-button" type="button" aria-label="Dismiss notification" onClick={() => setToast(null)}><X aria-hidden="true" /></button>
        </div>
      )}
    </ToastContext.Provider>
  )
}

export function useToast() {
  const notify = useContext(ToastContext)
  if (!notify) throw new Error('useToast must be used within ToastProvider.')
  return notify
}
