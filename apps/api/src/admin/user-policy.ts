import { createHmac } from 'node:crypto'
import type { DirectoryUser } from './keycloak-directory'
import type { LocalUser } from './management-repository'

export type UserAction = 'editName' | 'changeEmail' | 'enable' | 'disable' | 'promote' | 'demote' | 'resendSetup' | 'sendReset'

export type ManagedUser = { local: LocalUser; provider: DirectoryUser }

export function eligibleAdministrator(user: ManagedUser) {
  const { local, provider } = user
  return !provider.protected && provider.role === 'administrator' && provider.enabled &&
    provider.emailVerified && provider.requiredActions.length === 0 && !local.blocked &&
    local.lastAdminGeneration === local.generation
}

export function emailRestricted(local: LocalUser, now = Date.now()) {
  return local.emailUncertain || (local.credentialEmailUntil?.getTime() ?? 0) > now
}

export function userActions(user: ManagedUser, actorId: string, alternative: boolean, now = Date.now()) {
  const { local, provider } = user
  const allowedActions: UserAction[] = []
  const restrictions: string[] = []

  if (local.id === actorId) return { allowedActions, restrictions: ['SELF_PROTECTED'] }
  if (provider.protected || !provider.role) return { allowedActions, restrictions: ['PROTECTED_ACCOUNT'] }
  if (local.blocked && provider.enabled) return { allowedActions, restrictions: ['CHANGE_IN_PROGRESS'] }

  const coolingDown = emailRestricted(local, now)
  const administrator = provider.role === 'administrator'
  if (coolingDown) restrictions.push('EMAIL_COOLDOWN')
  if (local.setupPending) restrictions.push('SETUP_PENDING')
  if (local.emailReverificationPending || !provider.emailVerified) restrictions.push('EMAIL_VERIFICATION_PENDING')
  if (administrator && !alternative) restrictions.push('LAST_ADMIN')

  if (provider.enabled) {
    if (!administrator || alternative) allowedActions.push('disable')
  } else if (!coolingDown) {
    allowedActions.push('enable')
  }

  if (administrator) {
    if (alternative) allowedActions.push('demote')
    return { allowedActions, restrictions }
  }

  allowedActions.push('editName')
  if (!local.setupPending && !local.emailReverificationPending && !coolingDown) allowedActions.push('changeEmail')
  if (provider.enabled && !coolingDown) {
    if (local.setupPending) {
      if (provider.marker && provider.requiredActions.includes('UPDATE_PASSWORD')) allowedActions.push('resendSetup')
    } else if (provider.emailVerified && !local.emailReverificationPending) {
      if (!provider.requiredActions.includes('UPDATE_PASSWORD')) allowedActions.push('sendReset')
      if (local.lastVerifiedSignInAt && provider.requiredActions.length === 0) allowedActions.push('promote')
    }
  }
  return { allowedActions, restrictions }
}

export function directoryItem({ local, provider }: ManagedUser) {
  return {
    userId: local.id,
    username: provider.username,
    firstName: provider.firstName,
    lastName: provider.lastName,
    email: provider.email,
    emailVerified: provider.emailVerified,
    role: provider.role!,
    enabled: provider.enabled,
    setupPending: local.setupPending,
  }
}

export function userVersion(key: Buffer, user: ManagedUser, futureBookingCount: number, alternative: boolean, now = Date.now()) {
  const { local, provider } = user
  const versionState = [
    directoryItem(user), local.generation, local.blocked, local.revision,
    local.emailReverificationPending, local.lastVerifiedSignInAt?.toISOString() ?? null,
    local.lastAdminGeneration, local.credentialEmailUntil?.toISOString() ?? null, local.emailUncertain,
    provider.directRoles.slice().sort(), provider.effectiveRoles.slice().sort(),
    provider.requiredActions.slice().sort(), futureBookingCount, alternative, emailRestricted(local, now),
  ]
  const digest = createHmac('sha256', key).update(JSON.stringify(versionState)).digest('hex').slice(0, 32)
  return `v${local.revision}-${digest}`
}

export function sameRoles(actual: DirectoryUser, role: 'employee' | 'administrator') {
  return actual.role === role && !actual.protected
}
