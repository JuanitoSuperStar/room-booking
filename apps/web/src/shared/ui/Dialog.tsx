import { X } from 'lucide-react'
import { useEffect, useId, useRef, type ReactNode } from 'react'

type DialogProps = {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
}

export function Dialog({ open, title, onClose, children }: DialogProps) {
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
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus()
    }
  }, [open])

  return (
    <dialog ref={dialogRef} className="app-dialog" aria-labelledby={titleId} onCancel={event => {
      event.preventDefault()
      onClose()
    }}>
      <div className="dialog-header">
        <h2 id={titleId}>{title}</h2>
        <button ref={closeRef} className="quiet icon-button" type="button" aria-label="Close dialog" onClick={onClose}><X aria-hidden="true" /></button>
      </div>
      {children}
    </dialog>
  )
}
