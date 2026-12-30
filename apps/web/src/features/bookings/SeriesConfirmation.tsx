import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useToast } from '../../shared/ui/Toast'
import { SessionExpired } from '../availability/availability'
import { BookingRequestError, cancelWeekly, confirmWeekly, type CancellationOperation, type SeriesOperation } from './booking'

type Pending = {
  operation: SeriesOperation | CancellationOperation
  onSuccess: () => void
  onRejected: (error: BookingRequestError) => boolean
}

export function useSeriesConfirmation(onSessionExpired: () => void, onChanged?: () => void) {
  const notify = useToast()
  const [pending, setPending] = useState<Pending>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  async function send(item: Pending) {
    if (request.current || (pending && pending !== item)) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setPending(item)
    setError('')
    try {
      if ('seriesId' in item.operation) await cancelWeekly(item.operation, controller.signal)
      else await confirmWeekly(item.operation, controller.signal)
      if (controller.signal.aborted) return
      setPending(undefined)
      item.onSuccess()
      onChanged?.()
      notify({ tone: 'success', message: 'seriesId' in item.operation ? 'Remaining bookings canceled.' : 'Booking series confirmed.' })
    } catch (cause) {
      if (controller.signal.aborted) return
      if (cause instanceof SessionExpired) return onSessionExpired()
      if (cause instanceof BookingRequestError && [400, 403, 404, 409].includes(cause.status)) {
        setPending(undefined)
        if ('seriesId' in item.operation && ['PREVIEW_CHANGED', 'ACTION_UNAVAILABLE'].includes(cause.code)) onChanged?.()
        const rejection = cause.code === 'IDEMPOTENCY_CONFLICT'
          ? new BookingRequestError(409, cause.code, 'The request key conflicts with another operation. Check My bookings before starting again.')
          : cause
        if (!item.onRejected(rejection)) notify({ tone: 'error', message: rejection.message })
      } else {
        setError('seriesId' in item.operation
          ? 'Cancellation is uncertain. Retry the same request or check My bookings.'
          : 'Confirmation is uncertain. Retry the same request or check My bookings.')
      }
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return { busy, pending, error, send, refresh: onChanged }
}

export type SeriesConfirmation = ReturnType<typeof useSeriesConfirmation>

export function SeriesRecovery({ series, onLeave }: { series: SeriesConfirmation; onLeave?: () => void }) {
  const { pending, busy, error, send } = series
  if (!pending) return null
  const canceling = 'seriesId' in pending.operation
  return <section className="series-recovery" aria-label={canceling ? 'Pending series cancellation' : 'Pending series confirmation'}>
    <p role={error ? 'alert' : 'status'}>{error || (canceling ? 'Canceling remaining bookings…' : 'Confirming your weekly bookings…')}</p>
    <button className="primary" type="button" disabled={busy} onClick={() => void send(pending)}>{canceling ? 'Retry cancellation' : 'Retry confirmation'}</button>
    <Link to="/bookings" onClick={onLeave}>My bookings</Link>
  </section>
}
