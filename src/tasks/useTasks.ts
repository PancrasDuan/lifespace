import { useEffect, useRef, useState, useCallback } from 'react'
import { useVerifiedIdentity } from '../auth/identity'
import { authorizedFetch, authorizedMutation } from '../auth/request'
import type { Workspace } from './data'

type Receipt = { version: string; taskId?: string; activityId?: string }
type Pending = { action: string; body: string }
export function useTasks() {
  const { ownerId, signal } = useVerifiedIdentity()
  const key = 'lifespace.tasks.pending.' + ownerId
  const [data, setData] = useState<Workspace>()
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Pending | undefined>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(key) ?? 'null') ?? undefined
    } catch {
      return undefined
    }
  })
  const writing = useRef(false)
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    const id = ++generation.current
    try {
      const res = await authorizedFetch('/api/tasks', AbortSignal.any([signal, AbortSignal.timeout(15000)]), ownerId)
      if (!res.ok) throw Error()
      const value: Workspace = await res.json()
      if (id === generation.current && !signal.aborted) setData(value)
    } catch {
      if (id === generation.current && !signal.aborted) setError('读取任务失败，请刷新重试')
    }
  }, [ownerId, signal])
  useEffect(() => {
    void refresh()
    const wake = () => {
      if (!writing.current && !document.hidden) void refresh()
    }
    const timer = setInterval(wake, 60000)
    document.addEventListener('visibilitychange', wake)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', wake)
      generation.current++
    }
  }, [refresh])
  const onSuccess = useRef<((r: Receipt) => void) | undefined>(undefined)
  async function submit(request: Pending, success?: (r: Receipt) => void) {
    if (writing.current || signal.aborted) return
    writing.current = true
    generation.current++
    setBusy(true)
    setConflict(false)
    setError('')
    if (success) onSuccess.current = success
    try {
      sessionStorage.setItem(key, JSON.stringify(request))
    } catch {
      setError('无法保存请求，请允许本页使用会话存储后重试')
      writing.current = false
      setBusy(false)
      return
    }
    try {
      const response = await authorizedMutation(
        '/api/tasks/' + request.action,
        request.body,
        AbortSignal.any([signal, AbortSignal.timeout(16000)]),
        ownerId,
      )
      const result = (await response.json()) as Receipt & { error?: { message: string } }
      if (response.status >= 500 || (response.ok && !result.version)) throw Error()
      sessionStorage.removeItem(key)
      setPending(undefined)
      if (!response.ok) {
        await refresh()
        setConflict(response.status === 409)
        setError(result.error?.message ?? '操作失败，请核对后重试')
      } else {
        await refresh()
        onSuccess.current?.(result)
      }
      onSuccess.current = undefined
    } catch {
      if (!signal.aborted) setPending(request)
    } finally {
      writing.current = false
      setBusy(false)
    }
  }
  function write(action: string, input: object, success: (r: Receipt) => void, base = data) {
    if (!base || pending || writing.current) return
    void submit(
      {
        action,
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          expectedVersion: base.version,
          planningDate: base.planningDate,
          input,
        }),
      },
      success,
    )
  }
  return {
    data,
    error,
    busy,
    pending,
    conflict,
    write,
    retry: () => (pending ? submit(pending) : (setError(''), refresh())),
    dismiss: () => {
      setError('')
      setConflict(false)
    },
  }
}
