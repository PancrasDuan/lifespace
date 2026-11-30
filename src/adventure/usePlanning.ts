import { useCallback, useEffect, useRef, useState } from 'react'
import { useVerifiedIdentity } from '../auth/identity'
import { planningEnvelopeSchema, type PlanningCommand, type PlanningPage, type PlanningPreview, type PlanningQuery } from '../shared/adventure-planning'
import { canRetryPlanningEnvelope, type StoredPlanningEnvelope } from '../shared/adventure-recovery'
import { planningApi, PlanningError, sendPendingPlanningOperation } from './planning-api'
import type { ActionPayload, ActivePlanningEnvelope, PlanningActions } from '../shared/adventure-actions'
import { readTerminalPreference } from './planning-preferences'
import { clearPending, PendingBusyError, readPending, savePending, watchPending, withPendingLock } from './pending-command'

const initialQuery = (includeTerminal = false): PlanningQuery => ({ page: 1, taskRange: 'today', taskPage: 1, taskScope: 'all', search: '', goalTaskPage: 1,
  goalId: new URLSearchParams(window.location.search).get('goalId') ?? undefined,
  includeTerminal })
const timeoutMessage = '响应超时，点击重试。原操作已保留，请勿重复新建。'
const timedOut = (signal: AbortSignal) => signal.aborted && signal.reason?.name === 'TimeoutError'
async function waitForRequest<T>(signal: AbortSignal, request: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  let abort = () => {}
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  // SDK session reads may keep waiting after abort. Stop waiting here; the
  // authorized request still checks this signal before sending anything.
  try { return await Promise.race([request(), interrupted]) }
  finally { signal.removeEventListener('abort', abort) }
}

type ConfirmationCommand = Extract<PlanningCommand, { type: 'endGoal' | 'deleteTask' | 'achieveGoal' | 'rescheduleTask' | 'cancelTaskCompletion' | 'endRecurringTask' | 'deleteRecurringTask' }>
type ConfirmationPreview = { command: ConfirmationCommand; value: PlanningPreview }
export type PendingReviewState = { envelope: StoredPlanningEnvelope; reason: string; read: boolean }
export type PlanningConfirmation = {
  preview?: PlanningPreview; stale: boolean; blocked: boolean;
  refresh: (command?: ConfirmationCommand, ready?: () => void) => Promise<void>;
  achieveGoal: (payload: ActionPayload<'achieveGoal'>, saved: () => void) => Promise<void>;
  endGoal: (payload: ActionPayload<'endGoal'>, saved: () => void) => Promise<void>;
  deleteTask: (payload: ActionPayload<'deleteTask'>, saved: () => void) => Promise<void>;
  endRecurringTask: (payload: ActionPayload<'endRecurringTask'>, saved: () => void) => Promise<void>;
  deleteRecurringTask: (payload: ActionPayload<'deleteRecurringTask'>, saved: () => void) => Promise<void>;
  invalidate: () => void;
}

function matchesPreview(command: ConfirmationCommand, preview: PlanningPreview) {
  if (command.type === 'cancelTaskCompletion') return 'completionId' in preview && preview.completionId === command.completionId
  if (!('operation' in preview) || preview.operation !== command.type) return false
  if (command.type === 'achieveGoal') return 'goalId' in preview && preview.goalId === command.id
  if (command.type === 'rescheduleTask') return 'taskId' in preview && preview.taskId === command.id && preview.newPlannedOn === command.plannedOn
  return 'entityId' in preview && preview.entityId === command.id
}

export function usePlanning(enabled = true) {
  const identity = useVerifiedIdentity()
  const [data, setData] = useState<PlanningPage>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dateChanged, setDateChanged] = useState(false)
  const clearError = useCallback(() => setError(''), [])
  const [lastAchievement, setLastAchievement] = useState<string>()
  const [notice, setNotice] = useState<{ id: string; message: string }>()
  const clearNotice = useCallback(() => setNotice(undefined), [])
  const [uncertain, setUncertain] = useState(false)
  const [pendingReview, setPendingReviewState] = useState<PendingReviewState>()
  const currentPendingReview = useRef<PendingReviewState | undefined>(undefined)
  const setPendingReview = useCallback((value?: PendingReviewState) => {
    currentPendingReview.current = value
    setPendingReviewState(value)
  }, [])
  const [storageReady, setStorageReady] = useState(false)
  const [readRequired, setReadRequired] = useState(true)
  const lifecycle = useRef(new AbortController())
  const active = useRef(false)
  const submitting = useRef(false)
  const current = useRef<PlanningPage | undefined>(undefined)
  const pending = useRef<StoredPlanningEnvelope | undefined>(undefined)
  const syncStorage = useRef<() => Promise<void>>(async () => {})
  // A retry keeps its original UI origin even if that view has since closed.
  const pendingOrigin = useRef(0)
  const confirmationGeneration = useRef(0)
  const currentPreview = useRef<ConfirmationPreview | undefined>(undefined)
  const [confirmationPreview, setConfirmationPreview] = useState<ConfirmationPreview>()
  const invalidateConfirmation = useCallback(() => {
    confirmationGeneration.current++
    currentPreview.current = undefined
    setConfirmationPreview(undefined)
  }, [])
  const minimumVersion = useRef(0)
  const query = useRef<PlanningQuery>(initialQuery(readTerminalPreference(identity.ownerId)))
  const signal = (timeout = 15_000) => AbortSignal.any([lifecycle.current.signal, identity.signal, AbortSignal.timeout(timeout)])

  const refresh = useCallback(async (requestSignal = signal()) => {
    const result = await waitForRequest(requestSignal, () => planningApi.load(identity.ownerId, query.current, requestSignal))
    requestSignal.throwIfAborted()
    if (result.version < minimumVersion.current) throw new PlanningError('数据尚未更新到已保存版本，请重新读取', 409)
    minimumVersion.current = result.version
    current.current = result
    setData(result)
    setReadRequired(false)
  }, [identity.ownerId, identity.signal])

  const load = useCallback(async (filters: Partial<PlanningQuery> = {}) => {
    if (active.current || (pending.current && !currentPendingReview.current?.read)) return
    // Keep requested filters for safe read recovery after a failed query.
    query.current = { ...query.current, ...filters }
    const epoch = lifecycle.current
    active.current = true
    setBusy(true)
    setError('')
    try { await refresh(signal()); return true }
    catch {
      if (!epoch.signal.aborted && !identity.signal.aborted) {
        if (currentPendingReview.current) setPendingReview({ ...currentPendingReview.current, read: false })
        setReadRequired(true); setError('暂时无法读取人生冒险，请检查连接后重新读取。')
      }
      return false
    }
    finally { if (lifecycle.current === epoch && !epoch.signal.aborted) { active.current = false; setBusy(false) } }
  }, [refresh, identity.signal, setPendingReview])

  const send = useCallback(async (envelope: ActivePlanningEnvelope) => {
    if (active.current) return false
    const epoch = lifecycle.current
    const requestSignal = signal(10_000)
    active.current = true
    setBusy(true)
    setError('')
    try {
      const receipt = await waitForRequest(requestSignal, () => sendPendingPlanningOperation(identity.ownerId, envelope, requestSignal))
      epoch.signal.throwIfAborted()
      identity.signal.throwIfAborted()
      await clearPending(identity.ownerId, envelope, AbortSignal.any([identity.signal, epoch.signal]))
      epoch.signal.throwIfAborted()
      identity.signal.throwIfAborted()
      minimumVersion.current = Math.max(minimumVersion.current, receipt.version)
      pending.current = undefined
      if (envelope.command.type === 'achieveGoal') setLastAchievement(receipt.result.entityId)
      setUncertain(false)
      setNotice({ id: envelope.requestId, message: receipt.result.message })
      setReadRequired(true)
      try { await refresh(requestSignal) }
      catch { if (!epoch.signal.aborted && !identity.signal.aborted) setError('操作已成功，页面更新失败。请重新读取。') }
      return true
    } catch (failure) {
      if (epoch.signal.aborted || identity.signal.aborted) return false
      const fault = timedOut(requestSignal) ? new PlanningError(timeoutMessage, 0, true)
        : failure instanceof PlanningError ? failure : new PlanningError('保存结果未知，请安全重试', 0, true)
      setUncertain(fault.uncertain)
      if (fault.code === 'PLANNING_DATE_CHANGED') setDateChanged(true)
      setError(fault.message)
      if (!fault.uncertain) {
        try { await clearPending(identity.ownerId, envelope, AbortSignal.any([identity.signal, epoch.signal])); pending.current = undefined }
        catch { setUncertain(true); setError('无法确认本地保存状态，请保留此页面并稍后重试。'); return false }
        if (fault.status === 409) {
          try { await refresh(requestSignal); setError(fault.code === 'PLANNING_DATE_CHANGED' ? '日期已变化，本次操作未保存。请刷新日期后重新确认。' : '数据已更新，请检查最新内容后再次确认原操作。') }
          catch { setReadRequired(true); setError('数据已更新，但重新读取失败，请先重新读取。') }
        }
      }
      return false
    } finally {
      if (lifecycle.current === epoch && !epoch.signal.aborted && !identity.signal.aborted) { active.current = false; setBusy(false) }
    }
  }, [identity.ownerId, identity.signal, refresh])

  const command = useCallback(async (command: PlanningCommand, expectedVersion?: number) => {
    if (active.current || submitting.current || pending.current || !storageReady || readRequired || !current.current || current.current.version < minimumVersion.current) return false
    const parsed = planningEnvelopeSchema.safeParse({ requestId: crypto.randomUUID(), expectedVersion: expectedVersion ?? current.current.version, command })
    if (!parsed.success || !canRetryPlanningEnvelope(parsed.data)) { setError('提交内容无效，请检查后重试。'); return false }
    const envelope = parsed.data
    submitting.current = true
    try {
      return await withPendingLock(identity.ownerId, async () => {
        identity.signal.throwIfAborted()
        const prior = await readPending(identity.ownerId)
        if (prior) { pending.current = prior; setUncertain(true); setError('有一项操作的结果尚未确认，请先确认结果；如果仍无法确认，请联系管理员核对。'); return false }
        await savePending(identity.ownerId, envelope, AbortSignal.any([identity.signal, lifecycle.current.signal]))
        pendingOrigin.current = confirmationGeneration.current
        pending.current = envelope
        return send(envelope)
      }, true)
    } catch (error) {
      if (identity.signal.aborted) return false
      if (error instanceof PendingBusyError) { setReadRequired(true); setError('另一页面正在处理操作，请稍后重新读取。') }
      else { setStorageReady(false); setUncertain(true); setError('浏览器无法安全保存操作，请检查浏览器存储后重试。') }
      return false
    } finally { submitting.current = false }
  }, [send, identity.ownerId, identity.signal, storageReady, readRequired])

  const preview = useCallback(async (command = currentPreview.current?.command, ready?: () => void) => {
    if (!command) return
    if (active.current || pending.current || !current.current || readRequired) return
    const epoch = lifecycle.current
    const generation = ++confirmationGeneration.current
    const requestSignal = signal()
    active.current = true
    setBusy(true)
    setError('')
    try {
      const result = await planningApi.preview(identity.ownerId, current.current.version, command, requestSignal)
      requestSignal.throwIfAborted()
      if (result.version !== current.current.version) throw new PlanningError('数据已更新，请重新读取后预览', 409)
      if ('today' in command && result.today !== command.today) throw new PlanningError('规划日期已变化，请刷新日期后重新确认。', 409, false, 'PLANNING_DATE_CHANGED')
      if (!matchesPreview(command, result)) throw new PlanningError('预览内容与当前操作不符，请重新预览', 502)
      if (generation !== confirmationGeneration.current) return
      const next = { command, value: result }
      currentPreview.current = next
      setConfirmationPreview(next)
      ready?.()
    } catch (failure) {
      if (!epoch.signal.aborted && !identity.signal.aborted && generation === confirmationGeneration.current) {
        setError(failure instanceof PlanningError ? failure.message : '暂时无法预览，请重试')
        if (failure instanceof PlanningError && failure.code === 'PLANNING_DATE_CHANGED') setDateChanged(true)
        if (failure instanceof PlanningError && failure.status === 409) {
          try { await refresh(requestSignal) } catch { setReadRequired(true) }
        }
      }
    } finally {
      if (lifecycle.current === epoch && !epoch.signal.aborted && !identity.signal.aborted) { active.current = false; setBusy(false) }
    }
  }, [identity.ownerId, identity.signal, readRequired, refresh])

  const finishConfirmation = useCallback((saved: boolean, generation: number, onSaved: () => void) => {
    if (!saved || generation !== confirmationGeneration.current || lifecycle.current.signal.aborted || identity.signal.aborted) return
    invalidateConfirmation()
    onSaved()
  }, [invalidateConfirmation, identity.signal])

  const confirm = useCallback(async (action: ConfirmationCommand, saved: () => void) => {
    const shown = currentPreview.current
    if (!shown || readRequired || !current.current || shown.value.version !== current.current.version || !matchesPreview(action, shown.value)) return
    const generation = confirmationGeneration.current
    finishConfirmation(await command(action, shown.value.version), generation, saved)
  }, [command, readRequired, finishConfirmation])

  const recover = async (saved: () => void) => {
    if (active.current || submitting.current) return
    const epoch = lifecycle.current
    if (!storageReady) { await syncStorage.current(); return }
    if (!pending.current) { await load(); return }
    const generation = pendingOrigin.current
    const envelope = pending.current
    let success = false
    submitting.current = true
    try {
      success = await withPendingLock(identity.ownerId, async () => {
        epoch.signal.throwIfAborted(); identity.signal.throwIfAborted()
        const stored = await readPending(identity.ownerId)
        epoch.signal.throwIfAborted(); identity.signal.throwIfAborted()
        if (!stored || JSON.stringify(stored) !== JSON.stringify(envelope)) throw new Error('Pending command changed')
        if (active.current) return false
        active.current = true; setBusy(true); setError(''); setPendingReview(undefined)
        const requestSignal = signal(10_000)
        try {
          const receipt = await waitForRequest(requestSignal, () => canRetryPlanningEnvelope(stored)
            ? sendPendingPlanningOperation(identity.ownerId, stored, requestSignal)
            : planningApi.lookupReceipt(identity.ownerId, stored, requestSignal))
          epoch.signal.throwIfAborted(); identity.signal.throwIfAborted()
          await clearPending(identity.ownerId, stored, AbortSignal.any([identity.signal, epoch.signal]))
          epoch.signal.throwIfAborted(); identity.signal.throwIfAborted()
          minimumVersion.current = Math.max(minimumVersion.current, receipt.version)
          pending.current = undefined; setUncertain(false)
          if (stored.command.type === 'achieveGoal') setLastAchievement(receipt.result.entityId)
          setNotice({ id: stored.requestId, message: receipt.result.message }); setReadRequired(true)
          try { await refresh(requestSignal) }
          catch { if (!epoch.signal.aborted && !identity.signal.aborted) setError('操作已成功，页面更新失败。请重新读取。') }
          return true
        } catch (failure) {
          if (!epoch.signal.aborted && !identity.signal.aborted) {
            setUncertain(true)
            if (timedOut(requestSignal)) setError(timeoutMessage)
            else if (failure instanceof PlanningError && (canRetryPlanningEnvelope(stored) ? failure.allowsPendingReview : failure.code === 'RECEIPT_UNKNOWN')) {
              const reason = failure.code === 'VERSION_CONFLICT' ? '数据版本已变化，原操作未在本次重试中执行。'
                : failure.code === 'PLANNING_DATE_CHANGED' ? '规划日期已变化，原操作未在本次重试中执行。'
                : failure.code === 'RECEIPT_UNKNOWN' ? '旧版操作没有可用回执，当前版本无法安全重试；这不能证明原操作未保存。'
                : `${failure.message}。本次重试未保存。`
              setPendingReview({ envelope: stored, reason, read: false })
              setReadRequired(true)
              setError(reason + '请先重新读取并核对事实，再决定是否解除本地待确认状态。')
            } else setError(failure instanceof PlanningError ? failure.message : '无法确认本地保存状态，请保留此页面并稍后重试。')
          }
          return false
        } finally {
          if (lifecycle.current === epoch && !epoch.signal.aborted && !identity.signal.aborted) { active.current = false; setBusy(false) }
        }
      }, true)
    } catch (error) {
      if (!epoch.signal.aborted && !identity.signal.aborted) {
        setUncertain(true)
        setError(error instanceof PendingBusyError ? '另一页面正在处理操作，请稍后再次确认。' : '浏览器无法安全读取操作，请检查浏览器存储后重试。')
      }
    } finally { if (lifecycle.current === epoch) submitting.current = false }
    finishConfirmation(success, generation, saved)
    if (success) return envelope.command.type
  }

  const reviewPending = async (release = false) => {
    if (!pendingReview || active.current || submitting.current || !storageReady || (release && !pendingReview.read)) return false
    const shown = pendingReview
    const epoch = lifecycle.current
    submitting.current = true
    active.current = true; setBusy(true); setError('')
    try {
      return await withPendingLock(identity.ownerId, async () => {
        epoch.signal.throwIfAborted(); identity.signal.throwIfAborted()
        const stored = await readPending(identity.ownerId)
        if (!stored || JSON.stringify(stored) !== JSON.stringify(shown.envelope)) throw new Error('Pending command changed')
        if (release) {
          await clearPending(identity.ownerId, stored, AbortSignal.any([identity.signal, epoch.signal]))
          epoch.signal.throwIfAborted(); identity.signal.throwIfAborted()
          pending.current = undefined
          setUncertain(false); setPendingReview(undefined); invalidateConfirmation()
          setNotice({ id: stored.requestId, message: '已解除本地待确认状态，请以重新读取的业务事实为准。' })
        }
        setReadRequired(true)
        await refresh(signal())
        epoch.signal.throwIfAborted(); identity.signal.throwIfAborted()
        if (!release) setPendingReview({ ...shown, read: true })
        return true
      }, true)
    } catch (failure) {
      if (!epoch.signal.aborted && !identity.signal.aborted) {
        setReadRequired(true)
        // Storage/lock/read failure revokes the previous review.
        if (pending.current) setPendingReview({ ...shown, read: false })
        setError(failure instanceof PendingBusyError ? '另一页面正在处理操作，请稍后重新读取并核对。'
          : pending.current ? '无法完成读取或核对本地记录，请保留待确认状态后重试。' : '本地待确认状态已解除，页面更新失败，请重新读取。')
      }
      return false
    } finally {
      if (lifecycle.current === epoch && !epoch.signal.aborted && !identity.signal.aborted) { submitting.current = false; active.current = false; setBusy(false) }
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    lifecycle.current = controller
    current.current = undefined
    pending.current = undefined
    invalidateConfirmation()
    minimumVersion.current = 0
    query.current = initialQuery(readTerminalPreference(identity.ownerId))
    setLastAchievement(undefined)
    active.current = false
    submitting.current = false
    setBusy(false)
    setData(undefined)
    setError('')
    setNotice(undefined)
    setUncertain(false)
    setPendingReview(undefined)
    setStorageReady(false)
    setReadRequired(true)
    const sync = async () => {
      try {
        const stored = await withPendingLock(identity.ownerId, () => readPending(identity.ownerId))
        if (controller.signal.aborted || identity.signal.aborted) return
        const prior = pending.current
        pending.current = stored
        setPendingReview(undefined)
        setUncertain(Boolean(stored)); setStorageReady(true)
        if (stored) setError('有一项操作的结果尚未确认，请先确认结果；如果仍无法确认，请联系管理员核对。')
        else if (enabled && !current.current) void load()
        else if (prior) { setReadRequired(true); setError('操作已在另一页面处理，请重新读取。') }
      } catch {
        if (!controller.signal.aborted && !identity.signal.aborted) { setStorageReady(false); setUncertain(true); setReadRequired(true); setError('浏览器无法安全读取操作，请检查浏览器存储后重试。') }
      }
    }
    syncStorage.current = sync
    let stop = () => {}
    try { stop = watchPending(() => { setReadRequired(true); void sync() }) } catch { /* sync reports unavailable storage */ }
    void sync()
    return () => { controller.abort(); stop() }
  }, [load, enabled, invalidateConfirmation])

  const clearGoal = useCallback(() => { query.current = { ...query.current, goalId: undefined, goalTaskPage: 1, page: 1 } }, [])
  const canLoad = useCallback(() => !active.current && (!pending.current || !!currentPendingReview.current?.read), [])

  const blocked = busy || uncertain || readRequired || !storageReady
  const readBlocked = busy || readRequired || !storageReady || (uncertain && !pendingReview?.read)
  const confirmation: PlanningConfirmation = {
    preview: confirmationPreview?.value,
    stale: !confirmationPreview || confirmationPreview.value.version !== data?.version,
    blocked, refresh: preview, invalidate: invalidateConfirmation,
    achieveGoal: (payload, saved) => confirm({ type: 'achieveGoal', ...payload }, saved),
    endGoal: (payload, saved) => confirm({ type: 'endGoal', ...payload }, saved),
    deleteTask: (payload, saved) => confirm({ type: 'deleteTask', ...payload }, saved),
    endRecurringTask: (payload, saved) => confirm({ type: 'endRecurringTask', ...payload }, saved),
    deleteRecurringTask: (payload, saved) => confirm({ type: 'deleteRecurringTask', ...payload }, saved),
  }
  const actions: Omit<PlanningActions, 'achieveGoal' | 'endGoal' | 'deleteTask' | 'endRecurringTask' | 'deleteRecurringTask'> = {
    createGoal: (payload, version) => command({ type: 'createGoal', ...payload }, version),
    editGoal: (payload, version) => command({ type: 'editGoal', ...payload }, version),
    reorderGoals: (payload, version) => command({ type: 'reorderGoals', ...payload }, version),
    createTask: (payload, version) => command({ type: 'createTask', ...payload }, version),
    editTask: (payload, version) => command({ type: 'editTask', ...payload }, version),
    completeTask: (payload, version) => command({ type: 'completeTask', ...payload }, version),
    cancelTaskCompletion: (payload, version) => command({ type: 'cancelTaskCompletion', ...payload }, version),
    createRecurringTask: (payload, version) => command({ type: 'createRecurringTask', ...payload }, version),
    editRecurringTask: (payload, version) => command({ type: 'editRecurringTask', ...payload }, version),
    recordRecurringCompletion: (payload, version) => command({ type: 'recordRecurringCompletion', ...payload }, version),
    cancelRecurringCompletion: (payload, version) => command({ type: 'cancelRecurringCompletion', ...payload }, version),
  }
  return { dateChanged, refreshDate: async () => { if (await load()) setDateChanged(false) }, lastAchievement, clearGoal, canLoad, data, busy, blocked, readBlocked, storageReady, recoveryLabel: pending.current && canRetryPlanningEnvelope(pending.current) ? '安全重试同一次操作' : '确认上次操作结果', error, clearError, notice, clearNotice, uncertain, readRequired, actions, load, confirmation, recover, pendingReview, reviewPending }
}
