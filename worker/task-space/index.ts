import { z } from 'zod'
import { ApiError } from '../upstream'
import { readBoundedBody } from '../read-body'
import { decide, project, type Snapshot } from './model'

const envelope = z.strictObject({
  requestId: z.uuid(),
  expectedVersion: z.string().regex(/^(0|[1-9]\d{0,18})$/),
  planningDate: z.iso.date(),
  input: z.record(
    z.string(),
    z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.union([z.string(), z.number()]))]),
  ),
})
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, v]) => [key, canonical(v)]),
    )
  return value
}
function conflict(code: string): never {
  throw new ApiError(
    code,
    code === 'DAY_CHANGED'
      ? '上海日期已变化，请核对日期后再操作'
      : code === 'STALE_VERSION'
        ? '数据已更新，请核对后再操作'
        : '请求编号已使用',
    409,
  )
}
export async function taskSpace(env: Partial<CloudflareEnv>, owner: string, request: Request, action?: string) {
  const url = URL.parse(env.SUPABASE_URL ?? ''),
    key = env.SUPABASE_SECRET_KEY ?? ''
  if (url?.protocol !== 'https:' || url.username || url.password || !key)
    throw new ApiError('TASKS_NOT_CONFIGURED', '任务服务未配置', 503)
  const origin = url.origin
  async function rpc<T>(name: 'tasks_snapshot' | 'tasks_commit', args: object): Promise<T> {
    try {
      const response = await fetch(new URL('/rest/v1/rpc/' + name, origin), {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(12000),
        headers: {
          apikey: key,
          'Content-Type': 'application/json',
          ...(key.startsWith('eyJ') ? { Authorization: 'Bearer ' + key } : {}),
        },
        body: JSON.stringify({ p_owner: owner, ...args }),
      })
      if (!response.ok || !response.body) throw Error()
      const value = JSON.parse(await readBoundedBody(response.body, 16_000_000, 12000))
      if (name === 'tasks_snapshot' && (!Array.isArray(value.tasks) || !z.iso.date().safeParse(value.planningDate).success))
        throw Error()
      if (!value.error && !/^\d+$/.test(value.version)) throw Error()
      return value as T
    } catch {
      throw new ApiError('TASKS_UNAVAILABLE', '暂时无法核对任务数据', 502)
    }
  }
  const read = (p_request: string | null) => rpc<Snapshot>('tasks_snapshot', { p_request })
  if (!action) return project(await read(null))
  if (
    ![
      'create',
      'edit',
      'pin',
      'record',
      'revoke',
      'stop',
      'skip',
      'reschedule',
      'abandon',
      'archive',
      'restore',
      'delete',
      'group',
      'tag',
    ].includes(action)
  )
    throw new ApiError('NOT_FOUND', '操作不存在', 404)
  let body: unknown
  try {
    if (!request.body || request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
      throw Error()
    body = JSON.parse(await readBoundedBody(request.body, 65536, 5000))
  } catch {
    throw new ApiError('INVALID_BODY', '请发送有效 JSON', 400)
  }
  const parsed = envelope.safeParse(body)
  if (!parsed.success) throw new ApiError('INVALID_REQUEST', '请核对请求内容', 400)
  const { requestId, expectedVersion, planningDate, input } = parsed.data
  // PostgreSQL text/jsonb cannot represent NUL or unpaired UTF-16 surrogates.
  if (
    Object.values(input)
      .flat()
      .some((v) => typeof v === 'string' && /[\u0000\ud800-\udfff]/u.test(v))
  )
    throw new ApiError('INVALID_INPUT', '输入包含无效字符', 400)
  const bytes = new TextEncoder().encode(JSON.stringify(canonical([action, expectedVersion, planningDate, input])))
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  const snapshot = await read(requestId)
  if (snapshot.receipt) {
    if (snapshot.receipt.digest !== digest) conflict('REQUEST_ID_REUSED')
    return snapshot.receipt.result
  }
  if (snapshot.version !== expectedVersion) conflict('STALE_VERSION')
  const { data, dependsOnDay } = decide(snapshot, action, input)
  if (dependsOnDay && snapshot.planningDate !== planningDate) conflict('DAY_CHANGED')
  const result = await rpc<{ error?: string; version: string }>('tasks_commit', {
    p_request: requestId,
    p_digest: digest,
    p_version: expectedVersion,
    p_day: dependsOnDay ? planningDate : null,
    p_action: action,
    p_data: data,
  })
  if (result.error) conflict(result.error)
  return result
}
