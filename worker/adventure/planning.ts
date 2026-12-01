import { z } from 'zod'
import { growthPageSchema, growthQuerySchema, rewardSourceSchema, rewardSourceQuerySchema } from '../../src/shared/adventure-growth'
import type { Context } from 'hono'
import type { AuthEnv, Identity } from '../auth'
import { readBoundedBody, BodyLimitError } from '../read-body'
import { ApiError } from '../upstream'
import { traceUpstreamFailure, traceUpstreamStatus, upstreamFailureType } from '../trace'
import { adventureClientVersion, adventureClientVersionHeader, adventureReceiptModel } from '../../src/shared/adventure-client-version'
import { storedPlanningEnvelopeSchema } from '../../src/shared/adventure-recovery'
import {
  recurringListInputSchema, recurringDetailInputSchema, recurringChildrenInputSchema,
  recurringListSchema, recurringParentDetailSchema, recurringChildrenSchema, recurringChildDetailSchema,
  dateTaskListSchema,
} from '../../src/shared/adventure-recurring'
import {
  taskListInputSchema, taskListSchema, taskHistorySchema, migrationOptionsSchema, planningPageSchema, planningReceiptSchema, taskRangeSchema, taskScopeSchema, planningSearchSchema,
  planningPreviewInputSchema, planningPreviewSchema,
} from '../../src/shared/adventure-planning'

export type PlanningContext = Context<{ Bindings: AuthEnv; Variables: { identity: Identity } }>
const unavailable = () => new ApiError('ADVENTURE_UNAVAILABLE', '暂时无法读取人生冒险，请稍后重试', 503)
export const oldClientUnavailable = () => new ApiError('CLIENT_UPDATE_REQUIRED', '旧页面操作结果可能未知，请不要刷新或重新提交，请联系维护人员核对。', 503)
const errors = {
  PLANNING_DATE_CHANGED: [409, '规划日期已变化，请刷新后重新确认操作'],
  PERIOD_FULL: [400, '本期已满足要求次数'],
  RECURRING_NOT_STARTED: [400, '周期任务尚未开始'],
  RECURRING_ALREADY_STARTED: [400, '周期任务已经开始'],
  RECURRING_START_PAST: [400, '开始日只能是今天或未来'],
  PENDING_RECURRING_TASKS: [400, '请先处理目标下全部未结束的周期任务'],
  PENDING_TASKS: [400, '请先删除未完成任务，或在编辑任务中移到其他进行中目标／独立任务'],
  VERSION_CONFLICT: [409, '数据已更新，请重新读取后确认操作'],
  REQUEST_ID_REUSED: [409, '请求编号已用于其他操作，请重新确认'],
  RECEIPT_UNKNOWN: [404, '无法确认历史结果，请勿重新提交并联系维护人员'],
  REPLAY_UNAVAILABLE: [409, '历史结果无法安全重放，请重新读取后确认'],
  SAME_DESTINATION: [400, '当前归属无需迁移'],
  NOT_FOUND: [404, '内容不存在或不属于当前账户'],
  READ_ONLY: [400, '内容已进入终态，只能查看'],
  RESCHEDULE_PAST: [400, '只能改到服务端今天或未来，不能补写过去完成'],
  SAME_DATE: [400, '新日期与当前执行日期相同，无需改期'],
  DATE_LOCKED: [400, '仅能取消实际完成日为今天的完成记录'],
  TASK_NOT_PENDING: [400, '仅待完成任务可以执行此操作'],
  DATE_STARTED: [400, '执行日已到，此操作不可用'],
  COMPLETION_CHANGED: [409, '这次完成已变化，请重新读取后确认'],
  INVALID_COMMAND: [400, '输入字段或内容无效'],
  COMMAND_TOO_LARGE: [400, '命令内容超出大小限制'],
  CAPACITY_REACHED: [400, '操作超出当前容量限制，未保存任何变更'],
} as const

async function rpc<T>(c: PlanningContext, name: string, parameters: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  const { SUPABASE_URL: base, SUPABASE_SECRET_KEY: key } = c.env
  if (!base || !key) throw unavailable()
  let url: URL
  try { url = new URL(`/rest/v1/rpc/${name}`, base) } catch { throw unavailable() }
  if (url.protocol !== 'https:' || url.username || url.password) throw unavailable()
  const headers = new Headers({ apikey: key, 'Content-Type': 'application/json' })
  if (key.startsWith('eyJ')) headers.set('Authorization', `Bearer ${key}`)
  let response: Response | undefined
  let fetched = false
  try {
    fetched = true
    response = await fetch(url, {
      method: 'POST', headers,
      body: JSON.stringify({ ...parameters, p_owner: c.get('identity').id }),
      redirect: 'manual', signal: AbortSignal.timeout(10_000),
    })
    if (!response.body) {
      if (response.ok) traceUpstreamFailure('invalid-response')
      else traceUpstreamStatus(response.status)
      throw unavailable()
    }
    const value: unknown = JSON.parse(await readBoundedBody(response.body, 1_048_576, 10_000))
    if (!response.ok) {
      const failure = z.object({ message: z.string() }).safeParse(value)
      const code = failure.success ? failure.data.message : ''
      if (Object.hasOwn(errors, code)) {
        const [status, message] = errors[code as keyof typeof errors]
        throw new ApiError(code, message, status)
      }
      traceUpstreamStatus(response.status)
      throw unavailable()
    }
    const parsed = schema.safeParse(value)
    if (!parsed.success) { traceUpstreamFailure('invalid-response'); throw unavailable() }
    return parsed.data
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (response && !response.ok) traceUpstreamStatus(response.status)
    else if (fetched) traceUpstreamFailure(upstreamFailureType(error))
    throw unavailable()
  }
}

async function input<T>(c: PlanningContext, schema: z.ZodType<T>, byteLimit = 32_768): Promise<T> {
  if (!/^application\/json(?:;|$)/i.test(c.req.header('Content-Type') ?? ''))
    throw new ApiError('INVALID_COMMAND', '请发送 JSON 命令', 400)
  try {
    if (!c.req.raw.body) throw new Error('empty')
    return schema.parse(JSON.parse(await readBoundedBody(c.req.raw.body, byteLimit, 5_000)))
  } catch (error) {
    throw new ApiError(error instanceof BodyLimitError ? 'COMMAND_TOO_LARGE' : 'INVALID_COMMAND', '输入字段或内容无效', 400)
  }
}

const planningQuerySchema = z.object({
    page: z.coerce.number().int().min(1).max(1_000_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
    taskRange: taskRangeSchema.default('today'),
    taskPage: z.coerce.number().int().min(1).max(1_000_000).default(1),
    taskScope: taskScopeSchema.default('all'), search: planningSearchSchema.default(''), goalId: z.uuid().optional(),
    goalTaskPage: z.coerce.number().int().min(1).max(1_000_000).default(1),
    includeTerminal: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
  }).strict()
export function readPlanningData(c: PlanningContext, value: z.infer<typeof planningQuerySchema>) {
  return rpc(c, 'adventure_workspace_read', { p_page: value.page, p_page_size: value.pageSize,
    p_task_range: value.taskRange, p_task_page: value.taskPage, p_task_scope: value.taskScope, p_search: value.search,
    p_goal_id: value.goalId ?? null, p_goal_task_page: value.goalTaskPage, p_include_terminal: value.includeTerminal }, planningPageSchema)
}
export async function readPlanning(c: PlanningContext) {
  const parsed = planningQuerySchema.safeParse(c.req.query())
  if (!parsed.success) throw new ApiError('INVALID_QUERY', '分页参数无效', 400)
  return c.json(await readPlanningData(c, parsed.data))
}

export async function previewPlanning(c: PlanningContext) {
  const value = await input(c, planningPreviewInputSchema)
  return c.json(await rpc(c, 'adventure_planning_preview', { p_expected_version: value.expectedVersion, p_command: value.command }, planningPreviewSchema))
}

export async function writePlanningAction(c: PlanningContext, action: { rpc: string; body: z.ZodType<{ requestId: string; expectedVersion: number }> }) {
  if (c.req.header(adventureClientVersionHeader) !== adventureClientVersion)
    throw oldClientUnavailable()
  return c.json(await executePlanningAction(c, action, await input(c, action.body)))
}
export function executePlanningAction(c: PlanningContext, action: { rpc: string }, value: { requestId: string; expectedVersion: number }) {
  const { requestId, expectedVersion, ...payload } = value
  return rpc(c, action.rpc, {
    p_request_id: requestId, p_expected_version: expectedVersion, p_payload: payload,
  }, planningReceiptSchema)
}
export function parsePlanningInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new ApiError('INVALID_COMMAND', '输入字段或内容无效', 400)
  return parsed.data
}

// This is a read-only lookup: it must never fall through to a command when a receipt is absent.
export async function lookupPlanningReceipt(c: PlanningContext) {
  const lookupSchema = z.strictObject({ requestId: z.string(), expectedVersion: z.number(), command: z.unknown(), nonce: z.string().regex(/^[0-9a-f]{64}$/) }).transform((value, ctx) => {
    const parsed = storedPlanningEnvelopeSchema.safeParse({ requestId: value.requestId, expectedVersion: value.expectedVersion, command: value.command })
    if (!parsed.success) { ctx.addIssue({ code: 'custom', message: 'Invalid envelope' }); return z.NEVER }
    return { ...parsed.data, nonce: value.nonce }
  })
  const value = await input(c, lookupSchema, 32_768 + 128)
  // Historical receipts do not store expectedVersion; lookup binds only the
  // authenticated owner, request ID and normalized command digest.
  let receipt
  try {
    receipt = await rpc(c, 'adventure_receipt_lookup', {
      p_request_id: value.requestId, p_command: value.command,
    }, planningReceiptSchema)
  } catch (failure) {
    if (!(failure instanceof ApiError) || failure.code !== 'RECEIPT_UNKNOWN') throw failure
    return c.json({ requestId: value.requestId, nonce: value.nonce,
      error: { code: failure.code, message: failure.message } }, 404)
  }
  c.header('X-Lifespace-Adventure-Model', adventureReceiptModel)
  return c.json({ requestId: value.requestId, nonce: value.nonce, receipt })
}

export async function readMigrationOptions(c: PlanningContext) {
  const parsed = z.strictObject({ kind: z.literal('task'), id: z.uuid(), page: z.coerce.number().int().min(1).max(1_000_000).default(1) }).safeParse(c.req.query())
  if (!parsed.success) throw new ApiError('INVALID_QUERY', '迁移候选参数无效', 400)
  return c.json(await rpc(c, 'adventure_migration_options', { p_kind: parsed.data.kind, p_id: parsed.data.id, p_page: parsed.data.page }, migrationOptionsSchema))
}

export async function readTaskHistory(c: PlanningContext) {
  const parsed = z.strictObject({ id: z.uuid(), page: z.coerce.number().int().min(1).max(1_000_000).default(1) }).safeParse(c.req.query())
  if (!parsed.success) throw new ApiError('INVALID_QUERY', '任务历史分页参数无效', 400)
  return c.json(await rpc(c, 'adventure_task_history', { p_task: parsed.data.id, p_page: parsed.data.page }, taskHistorySchema))
}

export async function readGrowth(c: PlanningContext) {
  const parsed = growthQuerySchema.safeParse(c.req.query())
  if (!parsed.success) throw new ApiError('INVALID_QUERY', '成长流水游标参数无效', 400)
  return c.json(await rpc(c, 'adventure_growth_read', { p_version: parsed.data.version ?? null, p_cursor: parsed.data.cursor ?? null }, growthPageSchema))
}

export async function readRewardSource(c: PlanningContext) {
  const parsed = rewardSourceQuerySchema.safeParse(c.req.query())
  if (!parsed.success) throw new ApiError('INVALID_QUERY', '奖励来源分页参数无效', 400)
  return c.json(await rpc(c, 'adventure_reward_source', { p_event: parsed.data.id, p_page: parsed.data.page, p_version: parsed.data.version ?? null }, rewardSourceSchema))
}

export async function readTaskList(c: PlanningContext) {
  if (Object.keys(c.req.query()).length) throw new ApiError('INVALID_QUERY', '任务查询条件请放入请求体', 400)
  const value = await input(c, taskListInputSchema)
  return c.json(await rpc(c, 'adventure_task_list', {
    p_date: value.date, p_scope: value.scope, p_expected_version: value.expectedVersion, p_today: value.today, p_page: value.page,
  }, taskListSchema))
}

async function recurringRead<I, O>(c: PlanningContext, inputSchema: z.ZodType<I>, read: (c: PlanningContext, value: I) => Promise<O>) {
  if (Object.keys(c.req.query()).length) throw new ApiError('INVALID_QUERY', '查询条件请放入请求体', 400)
  return c.json(await read(c, await input(c, inputSchema)))
}
const listParameters = (value: z.infer<typeof recurringListInputSchema>) => ({
  p_expected_version: value.expectedVersion, p_today: value.today, p_date: value.date,
  p_scope: value.scope, p_search: value.search, p_page: value.page,
})
const detailParameters = (value: z.infer<typeof recurringDetailInputSchema>) => ({ p_expected_version: value.expectedVersion, p_today: value.today, p_id: value.id })
export const listRecurringTasks = (c: PlanningContext, value: z.infer<typeof recurringListInputSchema>) => rpc(c, 'adventure_recurring_list', listParameters(value), recurringListSchema)
export const getRecurringTask = (c: PlanningContext, value: z.infer<typeof recurringDetailInputSchema>) => rpc(c, 'adventure_recurring_detail', detailParameters(value), recurringParentDetailSchema)
export const listDateTasks = (c: PlanningContext, value: z.infer<typeof recurringListInputSchema>) => rpc(c, 'adventure_date_task_list', listParameters(value), dateTaskListSchema)
export const readRecurringList = (c: PlanningContext) => recurringRead(c, recurringListInputSchema, listRecurringTasks)
export const readRecurringParent = (c: PlanningContext) => recurringRead(c, recurringDetailInputSchema, getRecurringTask)
export const readRecurringChild = (c: PlanningContext) => recurringRead(c, recurringDetailInputSchema,
  (context, value) => rpc(context, 'adventure_recurring_child', detailParameters(value), recurringChildDetailSchema))
export const readRecurringChildren = (c: PlanningContext) => recurringRead(c, recurringChildrenInputSchema,
  (context, value) => rpc(context, 'adventure_recurring_children', { p_expected_version: value.expectedVersion, p_today: value.today, p_parent_id: value.parentId, p_page: value.page }, recurringChildrenSchema))
export const readDateTaskList = (c: PlanningContext) => recurringRead(c, recurringListInputSchema, listDateTasks)
