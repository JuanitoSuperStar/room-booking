import { useCallback, useEffect, useRef, useState } from 'react'
import { useToast } from '../../shared/ui/Toast'
import { AdminApiError, executeUserCommand, getOperation, getUser, listUsers,
  type AdminCommand, type DirectoryDetail, type DirectoryPage, type DirectoryRole, type DirectoryStatus, type OperationReceipt } from './adminApi'
import { operationLabel, type DialogIntent } from './AdminUserDialog'

type Load<T> = { key: string; status: 'loading' } | { key: string; status: 'ready'; value: T } | { key: string; status: 'failed'; message: string }
type Filters = { q: string; role: DirectoryRole | ''; status: DirectoryStatus | ''; page: number }
const initialFilters: Filters = { q: '', role: '', status: '', page: 1 }
const pageSize = 20

type Work = {
  id: string
  label: string
  command: AdminCommand
  stage: 'submitting' | 'pending' | 'unknown' | 'needs_review'
  check: boolean
  delay: number
  notFound: boolean
}
type Confirmation = { intent: DialogIntent; user: DirectoryDetail | null; error?: string; stale?: boolean }

function apiError(error: unknown) {
  return error instanceof AdminApiError ? error : new AdminApiError(0, 'NETWORK_ERROR')
}

function outcomeMessage(command: AdminCommand, receipt: OperationReceipt) {
  const creation = command.action === 'create'
  if (receipt.email === 'unknown') return { tone: 'warning' as const, message: (creation ? 'Employee created. ' : '') + 'The email request outcome is unknown. Contact identity support before requesting another link.' }
  if (receipt.email === 'failed') return { tone: 'warning' as const, message: (creation ? 'Employee created. ' : '') + 'Keycloak could not request the email. Review the account before trying again.' }
  if (receipt.email === 'requested') return { tone: 'success' as const, message: creation ? 'Employee created. Keycloak setup email requested.' : 'Keycloak credential email requested.' }
  const message = command.action === 'profile' ? (command.email ? 'Email changed. The employee must verify the new address.' : 'Profile updated.')
    : command.action === 'status' ? (command.enabled ? 'Account enabled.' : 'Account disabled. Existing reservations are retained.')
      : command.action === 'role' ? (command.role === 'administrator' ? 'Administrator role granted. A fresh sign-in is required.' : 'Administrator role removed. A fresh sign-in is required.')
        : 'User change confirmed.'
  return { tone: 'success' as const, message }
}

const refreshErrors = new Set(['STALE_USER', 'ACTION_UNAVAILABLE', 'SELF_PROTECTED', 'PROTECTED_ACCOUNT', 'LAST_ADMIN', 'EMAIL_COOLDOWN', 'USER_NOT_FOUND'])

export function useAdminDirectory(active: boolean, onSessionExpired: () => void, onPermissionDenied: () => void) {
  const notify = useToast()
  const [filters, setFilters] = useState(initialFilters)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [forbidden, setForbidden] = useState(false)
  const [list, setList] = useState<Load<DirectoryPage>>({ key: '', status: 'loading' })
  const [detail, setDetail] = useState<Load<DirectoryDetail>>({ key: '', status: 'loading' })
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [work, setWork] = useState<Work | null>(null)
  const workRef = useRef<Work | null>(null)
  const writeController = useRef<AbortController | null>(null)
  const [checkingOperation, setCheckingOperation] = useState(false)

  const updateWork = useCallback((value: Work | null) => {
    workRef.current = value
    setWork(value)
  }, [])
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  const purge = useCallback(() => {
    writeController.current?.abort()
    writeController.current = null
    updateWork(null)
    setConfirmation(null)
    setSelectedId(null)
    setFilters(initialFilters)
    setList({ key: '', status: 'loading' })
    setDetail({ key: '', status: 'loading' })
  }, [updateWork])

  const accessError = useCallback((error: AdminApiError) => {
    if (error.status === 401) {
      purge()
      onSessionExpired()
      return true
    }
    if (error.code === 'ADMIN_REQUIRED') {
      purge()
      setForbidden(true)
      onPermissionDenied()
      return true
    }
    return false
  }, [purge, onSessionExpired, onPermissionDenied])

  useEffect(() => () => writeController.current?.abort(), [])
  useEffect(() => {
    if (active) return
    // Keep only the outstanding operation reference in memory. A dispatched
    // mutation may complete even when its browser request is aborted.
    setConfirmation(null)
    setList({ key: '', status: 'loading' })
    setDetail({ key: '', status: 'loading' })
    if (writeController.current) {
      writeController.current.abort()
      writeController.current = null
      const current = workRef.current
      if (current?.stage === 'submitting') updateWork({ ...current, stage: 'unknown', check: true, delay: 0 })
    }
  }, [active, updateWork])

  const listKey = JSON.stringify([filters, revision])
  const detailKey = `${selectedId ?? ''}:${revision}`
  useEffect(() => {
    if (!active || forbidden || selectedId) return
    const controller = new AbortController()
    setList({ key: listKey, status: 'loading' })
    void listUsers({ q: filters.q.trim() || undefined, role: filters.role || undefined, status: filters.status || undefined,
      page: filters.page, pageSize }, controller.signal).then(value => {
      if (controller.signal.aborted) return
      const lastPage = Math.max(1, Math.ceil(value.total / pageSize))
      if (filters.page > lastPage) {
        setFilters(current => ({ ...current, page: lastPage }))
        return
      }
      setList({ key: listKey, status: 'ready', value })
    }).catch(error => {
      if (controller.signal.aborted) return
      const failure = apiError(error)
      if (!accessError(failure)) setList({ key: listKey, status: 'failed', message: failure.message })
    })
    return () => controller.abort()
  }, [active, forbidden, selectedId, filters, listKey, accessError])

  useEffect(() => {
    if (!active || forbidden || !selectedId) return
    const controller = new AbortController()
    setDetail({ key: detailKey, status: 'loading' })
    void getUser(selectedId, controller.signal).then(value => {
      if (!controller.signal.aborted) setDetail({ key: detailKey, status: 'ready', value })
    }).catch(error => {
      if (controller.signal.aborted) return
      const failure = apiError(error)
      if (!accessError(failure)) setDetail({ key: detailKey, status: 'failed', message: failure.message })
    })
    return () => controller.abort()
  }, [active, forbidden, selectedId, detailKey, accessError])

  const applyReceipt = useCallback((current: Work, receipt: OperationReceipt) => {
    if (workRef.current?.id !== current.id) return
    if (current.command.action !== 'create' && receipt.userId !== current.command.userId) {
      updateWork({ ...current, stage: 'unknown', check: false, notFound: false })
      setConfirmation(null)
      return
    }
    if (receipt.state === 'pending' || receipt.state === 'needs_review') {
      updateWork({ ...current, stage: receipt.state, check: receipt.state === 'pending',
        delay: Math.max(1, Math.min(60, receipt.retryAfter ?? 3)) * 1000, notFound: false })
      setConfirmation(null)
      return
    }
    updateWork(null)
    setConfirmation(null)
    if (receipt.state === 'failed') {
      notify({ tone: 'error', message: receipt.error?.message ?? 'The operation could not be completed.' })
    } else {
      notify(outcomeMessage(current.command, receipt))
      if (current.command.action === 'create' && receipt.userId) setSelectedId(receipt.userId)
    }
    refresh()
  }, [notify, refresh, updateWork])

  const dispatch = useCallback(async (current: Work, fromDialog: boolean) => {
    const controller = new AbortController()
    writeController.current = controller
    updateWork({ ...current, stage: 'submitting', check: false, notFound: false })
    setConfirmation(value => value ? { ...value, error: undefined } : value)
    try {
      const receipt = await executeUserCommand(current.command, current.id, controller.signal)
      if (!controller.signal.aborted) applyReceipt(current, receipt)
    } catch (error) {
      if (controller.signal.aborted) return
      const failure = apiError(error)
      if (accessError(failure)) return
      // Missing or unverifiable replies cannot establish that no write occurred.
      if (failure.status === 0 || failure.code === 'HTTP_ERROR') {
        updateWork({ ...current, stage: 'unknown', check: true, delay: 0, notFound: false })
        setConfirmation(null)
        return
      }
      updateWork(null)
      const stale = refreshErrors.has(failure.code)
      const message = failure.code === 'EMAIL_COOLDOWN' && failure.retryAfter !== undefined
        ? `${failure.message} Try again in ${Math.max(1, Math.ceil(failure.retryAfter / 60))} minute(s).` : failure.message
      if (fromDialog) setConfirmation(value => value ? { ...value, error: message, stale } : value)
      else {
        notify({ tone: 'error', message })
        refresh()
      }
    } finally {
      if (writeController.current === controller) writeController.current = null
    }
  }, [accessError, applyReceipt, notify, refresh, updateWork])

  const submit = useCallback((command: AdminCommand) => {
    if (!active || forbidden || workRef.current || !confirmation) return
    const username = command.action === 'create' ? command.username : confirmation.user?.username
    if (!username) return
    const current: Work = { id: crypto.randomUUID(), label: operationLabel(confirmation.intent, username), command,
      stage: 'submitting', check: false, delay: 0, notFound: false }
    void dispatch(current, true)
  }, [active, forbidden, confirmation, dispatch])

  useEffect(() => {
    setCheckingOperation(false)
    if (!active || forbidden || !work?.check || work.stage === 'submitting') return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      setCheckingOperation(true)
      try {
        const receipt = await getOperation(work.id, controller.signal)
        if (!controller.signal.aborted) applyReceipt(work, receipt)
      } catch (error) {
        if (controller.signal.aborted) return
        const failure = apiError(error)
        if (accessError(failure)) return
        updateWork({ ...work, stage: work.stage === 'needs_review' ? 'needs_review' : 'unknown',
          check: false, notFound: failure.code === 'OPERATION_NOT_FOUND' })
      } finally {
        if (!controller.signal.aborted) setCheckingOperation(false)
      }
    }, work.delay)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, forbidden, work, accessError, applyReceipt, updateWork])

  function changeFilters(patch: Partial<Omit<Filters, 'page'>>) {
    setFilters(current => ({ ...current, ...patch, page: 1 }))
  }
  function select(userId: string | null) {
    if (userId) setDetail({ key: '', status: 'loading' })
    else setList({ key: '', status: 'loading' })
    setSelectedId(userId)
    setConfirmation(null)
  }
  function open(intent: DialogIntent, user: DirectoryDetail | null = null) {
    if (workRef.current || forbidden || !active || (intent !== 'create' && !user?.allowedActions.includes(intent))) return
    setConfirmation({ intent, user })
  }
  function close() { if (!writeController.current) setConfirmation(null) }
  function reloadConfirmation() { setConfirmation(null); refresh() }
  function checkOperation() {
    const current = workRef.current
    if (active && current && current.stage !== 'submitting') updateWork({ ...current, check: true, delay: 0, notFound: false })
  }
  function retryOperation() {
    const current = workRef.current
    if (active && current?.stage === 'unknown' && current.notFound && !writeController.current) void dispatch(current, false)
  }
  function retryAccess() { setForbidden(false); refresh() }

  return {
    filters, changeFilters, setPage: (page: number) => setFilters(current => ({ ...current, page })),
    list: list.key === listKey ? list : { key: listKey, status: 'loading' as const },
    detail: detail.key === detailKey ? detail : { key: detailKey, status: 'loading' as const },
    selectedId, select, refresh, forbidden, retryAccess, confirmation, open, close, reloadConfirmation,
    submit, work, checkingOperation, checkOperation, retryOperation,
  }
}
