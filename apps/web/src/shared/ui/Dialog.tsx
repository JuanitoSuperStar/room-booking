import { X } from 'lucide-react'
import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react'

type DialogProps = {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  closeDisabled?: boolean
  fallbackFocusRef?: RefObject<HTMLElement | null>
}

export function Dialog({ open, title, onClose, children, closeDisabled = false, fallbackFocusRef }: DialogProps) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!open || !dialog) return
    const previousFocus = document.activeElement
    dialog.showModal()
    closeRef.current?.focus()
    return () => {
      if (dialog.open) dialog.close()
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected && !previousFocus.matches(':disabled')) previousFocus.focus()
      else fallbackFocusRef?.current?.focus()
    }
  }, [open, fallbackFocusRef])

  return (
    <dialog ref={dialogRef} className="app-dialog" aria-labelledby={titleId} onCancel={event => {
      event.preventDefault()
      if (!closeDisabled) onClose()
    }}>
      <div className="dialog-header">
        <h2 id={titleId}>{title}</h2>
        <button ref={closeRef} className="quiet icon-button" type="button" aria-label="Close dialog" disabled={closeDisabled} onClick={onClose}><X aria-hidden="true" /></button>
      </div>
      {children}
    </dialog>
  )
}
