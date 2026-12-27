import { useEffect, useRef, useState, type FormEvent } from 'react'
import { SessionExpired, getJson } from '../availability/availability'
import { Dialog } from '../../shared/ui/Dialog'
import { useToast } from '../../shared/ui/Toast'

const path = '/api/notifications/preferences'
const leadTimes = [15, 30, 60]

function requestSignal(dialog: AbortSignal) {
  return AbortSignal.any([dialog, AbortSignal.timeout(10_000)])
}
const eventLabels = {
  confirmation: 'Booking confirmations',
  cancellation: 'Booking cancellations',
  reschedule: 'Booking changes',
} as const

type Preferences = {
  version: number
  confirmation: boolean
  cancellation: boolean
  reschedule: boolean
  reminder: boolean
  reminderMinutes: number
}

function sameSettings(a: Preferences, b: Preferences) {
  return a.confirmation === b.confirmation && a.cancellation === b.cancellation &&
    a.reschedule === b.reschedule && a.reminder === b.reminder && a.reminderMinutes === b.reminderMinutes
}

function summary(settings: Preferences) {
  const enabled: string[] = (Object.keys(eventLabels) as (keyof typeof eventLabels)[])
    .filter(key => settings[key]).map(key => eventLabels[key])
  if (settings.reminder) enabled.push(`Reminders ${settings.reminderMinutes} minutes before`)
  return enabled.join(', ') || 'All booking emails off'
}

export function EmailPreferences({ onClose, onSessionExpired }: {
  onClose: () => void
  onSessionExpired: () => void
}) {
  const [draft, setDraft] = useState<Preferences | null>(null)
  const [latest, setLatest] = useState<Preferences | null>(null)
  const [busy, setBusy] = useState(true)
  const [failed, setFailed] = useState(false)
  const request = useRef<AbortController | null>(null)
  const notify = useToast()

  function saved() {
    notify({ tone: 'success', message: 'Email preferences saved.' })
    onClose()
  }

  async function load(signal: AbortSignal, pending?: Preferences) {
    setFailed(false)
    setBusy(true)
    try {
      const current = await getJson<Preferences>(path, requestSignal(signal))
      if (signal.aborted) return
      if (pending && sameSettings(current, pending)) saved()
      else if (pending) setLatest(current)
      else setDraft(current)
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof SessionExpired) onSessionExpired()
      else setFailed(true)
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    request.current = controller
    void load(controller.signal)
    return () => controller.abort()
  }, [])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!draft || !request.current || busy || failed || latest) return
    const { signal } = request.current
    setBusy(true)
    try {
      const response = await fetch(path, {
        method: 'PUT', cache: 'no-store', signal: requestSignal(signal),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft),
      })
      if (signal.aborted) return
      if (response.status === 401) {
        onSessionExpired()
        return
      }
      if (response.ok) {
        saved()
        return
      }
    } catch {
      if (signal.aborted) return
    }
    // A lost response may follow a committed save. Compare before offering a retry.
    await load(signal, draft)
  }

  function review(keepDraft: boolean) {
    if (!latest || !draft) return
    setDraft(keepDraft ? { ...draft, version: latest.version } : latest)
    setLatest(null)
  }

  function toggle(key: keyof typeof eventLabels | 'reminder') {
    if (draft) setDraft({ ...draft, [key]: !draft[key] })
  }

  return (
    <Dialog open title="Email preferences" onClose={onClose} closeDisabled={busy && !!draft}>
      <form className="dialog-body email-preferences" onSubmit={save}>
        {busy && <p role="status">{draft ? 'Checking preferences…' : 'Loading preferences…'}</p>}
        {draft && (
          <>
            <p className="muted">We send emails to your verified address. Messages already being sent may still arrive.</p>
            <fieldset disabled={busy || failed || !!latest}>
              <legend>Booking updates</legend>
              {(Object.keys(eventLabels) as (keyof typeof eventLabels)[]).map(key => (
                <label key={key} className="preference-switch">
                  {eventLabels[key]}
                  <input type="checkbox" role="switch" checked={draft[key]} onChange={() => toggle(key)} />
                </label>
              ))}
            </fieldset>
            <fieldset disabled={busy || failed || !!latest}>
              <legend>Reminders</legend>
              <label className="preference-switch">
                Upcoming bookings
                <input type="checkbox" role="switch" checked={draft.reminder} onChange={() => toggle('reminder')} />
              </label>
              <label className="reminder-lead">
                Send before start
                <select value={draft.reminderMinutes} disabled={!draft.reminder}
                  onChange={event => setDraft({ ...draft, reminderMinutes: Number(event.target.value) })}>
                  {leadTimes.map(minutes => <option key={minutes} value={minutes}>{minutes} minutes</option>)}
                </select>
              </label>
              <p className="muted">Bolivia time. Bookings made after the reminder time skip that reminder.</p>
            </fieldset>
          </>
        )}
        {failed && (
          <div className="message failure">
            <p role="alert">{draft ? 'Unable to verify your changes.' : 'Unable to load preferences.'}</p>
            <button className="quiet" type="button" onClick={() => void load(request.current!.signal, draft ?? undefined)}>Retry</button>
          </div>
        )}
        {latest && (
          <div className="preference-review">
            <p role="alert">Review the current settings before saving again.</p>
            <p>Current settings</p>
            <p>{summary(latest)}</p>
            <div className="dialog-actions">
              <button className="quiet" type="button" onClick={() => review(false)}>Use current settings</button>
              <button className="quiet" type="button" onClick={() => review(true)}>Keep my edits</button>
            </div>
          </div>
        )}
        {draft && <div className="dialog-actions">
          <button className="quiet" type="button" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="primary" type="submit" disabled={busy || failed || !!latest}>Save preferences</button>
        </div>}
      </form>
    </Dialog>
  )
}
