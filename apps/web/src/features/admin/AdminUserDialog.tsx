import { useState, type FormEvent, type RefObject } from 'react'
import { Dialog } from '../../shared/ui/Dialog'
import type { AdminCommand, DirectoryDetail, UserAction } from './adminApi'

export type DialogIntent = 'create' | UserAction

const actions: Record<DialogIntent, { title: string; submit: string }> = {
  create: { title: 'Add employee', submit: 'Create employee' },
  editName: { title: 'Edit profile', submit: 'Save changes' },
  changeEmail: { title: 'Change work email', submit: 'Change email' },
  disable: { title: 'Disable account?', submit: 'Disable account' },
  enable: { title: 'Enable account?', submit: 'Enable account' },
  promote: { title: 'Grant administrator access?', submit: 'Grant administrator role' },
  demote: { title: 'Remove administrator access?', submit: 'Remove administrator role' },
  resendSetup: { title: 'Resend setup email?', submit: 'Request setup email' },
  sendReset: { title: 'Request password reset?', submit: 'Request reset email' },
}

export function operationLabel(intent: DialogIntent, username: string) {
  return `${actions[intent].title.replace(/\?$/, '')} · ${username}`
}

const controlCharacters = /[\u0000-\u001f\u007f-\u009f]/
function validText(value: string, min: number, max: number) {
  return value.length >= min && value.length <= max && !controlCharacters.test(value)
}
function validEmail(value: string) {
  const [local, domain, extra] = value.split('@')
  return value.length <= 254 && extra === undefined && !!local && local.length <= 64 &&
    /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/i.test(local) && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') &&
    !!domain?.includes('.') && domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
}

export function userDisplayName(user: Pick<DirectoryDetail, 'firstName' | 'lastName' | 'username'>) {
  return [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username
}

export function AdminUserDialog({ intent, user, busy, error, blocked, onClose, onReload, onSubmit, fallbackFocusRef }: {
  intent: DialogIntent
  user: DirectoryDetail | null
  busy: boolean
  error?: string
  blocked?: boolean
  onClose: () => void
  onReload: () => void
  onSubmit: (command: AdminCommand) => void
  fallbackFocusRef?: RefObject<HTMLElement | null>
}) {
  const [validation, setValidation] = useState('')
  const creating = intent === 'create'
  const editing = intent === 'editName'
  const changingEmail = intent === 'changeEmail'
  const needsReason = !creating && !editing
  const destructive = intent === 'disable' || intent === 'demote'
  const allowed = creating || !!user?.allowedActions.includes(intent)
  const { title, submit } = actions[intent]

  function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || blocked || !allowed) return
    const values = new window.FormData(event.currentTarget)
    const value = (key: string) => String(values.get(key) ?? '').trim()
    const firstName = value('firstName'), lastName = value('lastName')
    const email = value('email').toLowerCase(), username = value('username').toLowerCase()
    const reason = value('reason')
    let command: AdminCommand
    if (creating) {
      if (!validText(firstName, 1, 80) || !validText(lastName, 1, 80)) return setValidation('Enter first and last names of 1–80 characters.')
      if (!/^[a-z0-9._-]{3,80}$/.test(username) || username.startsWith('service-account-')) return setValidation('Choose a username of 3–80 letters, numbers, dots, underscores or hyphens.')
      if (!validEmail(email)) return setValidation('Enter a valid work email address.')
      command = { action: 'create', username, firstName, lastName, email }
    } else {
      if (!user) return
      const target = { userId: user.userId, version: user.version }
      if (needsReason && !validText(reason, 5, 200)) return setValidation('Enter a non-sensitive reason of 5–200 characters.')
      if (editing) {
        const firstChanged = firstName !== (user.firstName ?? '')
        const lastChanged = lastName !== (user.lastName ?? '')
        if (!firstChanged && !lastChanged) return setValidation('Change at least one name.')
        if ((firstChanged && !validText(firstName, 1, 80)) || (lastChanged && !validText(lastName, 1, 80))) return setValidation('Changed names must contain 1–80 characters.')
        command = { action: 'profile', ...target, ...(firstChanged ? { firstName } : {}), ...(lastChanged ? { lastName } : {}) }
      } else if (changingEmail) {
        if (!validEmail(email) || email === user.email?.toLowerCase()) return setValidation('Enter a different, valid work email address.')
        if (values.get('confirmEmailChange') !== 'on') return setValidation('Confirm the email replacement before continuing.')
        command = { action: 'profile', ...target, email, confirmEmailChange: true, reason }
      } else if (intent === 'disable' || intent === 'enable') {
        command = { action: 'status', ...target, enabled: intent === 'enable', reason }
      } else if (intent === 'promote' || intent === 'demote') {
        command = { action: 'role', ...target, role: intent === 'promote' ? 'administrator' : 'employee', reason }
      } else {
        command = { action: 'credential-email', ...target, purpose: intent === 'resendSetup' ? 'setup' : 'reset', reason }
      }
    }
    setValidation('')
    onSubmit(command)
  }

  return (
    <Dialog open title={title} onClose={onClose} closeDisabled={busy} fallbackFocusRef={fallbackFocusRef}>
      <form className="admin-form" autoComplete="off" noValidate onSubmit={submitForm} onChange={() => setValidation('')}>
        <div className="dialog-body">
          {creating ? <p className="muted">Create an account and request a Keycloak setup email.</p>
            : user && <div className="admin-confirmation-target"><strong>{userDisplayName(user)}</strong><span>{user.username}</span></div>}
          {(creating || editing) && <div className="admin-form-fields">
            <label>First name<input name="firstName" defaultValue={user?.firstName ?? ''} maxLength={80} autoComplete="off" required={creating} disabled={busy} /></label>
            <label>Last name<input name="lastName" defaultValue={user?.lastName ?? ''} maxLength={80} autoComplete="off" required={creating} disabled={busy} /></label>
            {creating && <>
              <label className="admin-wide">Username<input name="username" minLength={3} maxLength={80} autoComplete="off" required disabled={busy} /></label>
              <label className="admin-wide">Work email<input name="email" type="email" maxLength={254} autoComplete="off" required disabled={busy} /></label>
            </>}
          </div>}
          {creating && <p className="admin-notice">New accounts start with the Employee role. Administrator access is granted separately after setup.</p>}
          {changingEmail && <>
            <label>Work email<input name="email" type="email" maxLength={254} defaultValue={user?.email ?? ''} autoComplete="off" required disabled={busy} /></label>
            <p className="admin-notice">Changing email ends active sessions. The employee must verify the new address using existing credentials before requesting a reset or promotion.</p>
            <label className="admin-check"><input type="checkbox" name="confirmEmailChange" required disabled={busy} />I confirm this email change.</label>
          </>}
          {(intent === 'disable' || intent === 'enable') && user && <>
            <p>{intent === 'disable' ? 'This user will be signed out and unable to make new reservations.' : 'This user can sign in again and access the workspace.'}</p>
            <p className="admin-notice"><strong>{user.futureBookingCount}</strong> upcoming {user.futureBookingCount === 1 ? 'reservation remains' : 'reservations remain'}. Booking and notification history is retained.</p>
          </>}
          {(intent === 'promote' || intent === 'demote') && <>
            <p>{intent === 'promote' ? 'This employee will be able to manage other user accounts and application roles.' : 'This administrator will lose user management permissions and retain employee booking access.'}</p>
            <p className="admin-notice">Active sessions are revoked. The user must sign in again with their new access.</p>
          </>}
          {(intent === 'resendSetup' || intent === 'sendReset') && user && <>
            <p>Request a Keycloak action email for <strong>{user.email ?? 'the account address'}</strong>.</p>
            <p className="admin-notice">The email contains a 15-minute action link. Requesting an email does not change the password or confirm delivery.</p>
          </>}
          {needsReason && <label>Reason<textarea name="reason" required minLength={5} maxLength={200} placeholder="Explain the change (avoid sensitive information)" disabled={busy} /></label>}
          {(!allowed || blocked) && <p className="admin-dialog-error" role="alert">Review the current account details before confirming this action again.</p>}
          {(validation || error) && <p className="admin-dialog-error" role="alert">{validation || error}</p>}
          {busy && <p className="muted" role="status">Confirming the change with Keycloak…</p>}
        </div>
        <div className="dialog-actions">
          <button className="quiet" type="button" onClick={onClose} disabled={busy}>Cancel</button>
          {blocked && <button className="quiet" type="button" onClick={onReload}>Reload details</button>}
          <button className={destructive ? 'destructive' : 'primary'} type="submit" disabled={busy || blocked || !allowed}>{submit}</button>
        </div>
      </form>
    </Dialog>
  )
}
