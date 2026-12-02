import { z } from 'zod'
import { calculateGrowth, growthCommit, growthFactsSchema } from './growth'
import { recurringActions, recurringBasisSchema, recurringCounter, requireRecurringDecision, recurringPreview, recurringParentFactsSchema, recurringChildFactsSchema, projectParent, projectChild, type RecurringAction } from './recurring'
import { taskActions, taskBasisSchema, taskDecisionFactsSchema, taskProjectionFactsSchema, projectTask, taskPreview, requireTaskDecision, migrationCapability, migrationTargetStatusSchema, type TaskAction } from './tasks'
import { goalActions, goalBasisSchema, goalProjectionFactsSchema, goalPreview, goalReward, projectGoal, requireGoalDecision, type GoalAction } from './goals'
import { growthPageSchema, growthQuerySchema, rewardSourceSchema, rewardSourceQuerySchema } from '../../src/shared/adventure-growth'
import type { Context } from 'hono'
import type { AuthEnv, Identity } from '../auth'
import { readBoundedBody, BodyLimitError } from '../read-body'
import { ApiError } from '../upstream'
import { planningError, planningErrors, unavailable } from './errors'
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
  planningPreviewInputSchema, planningPreviewSchema, planningLimits,
} from '../../src/shared/adventure-planning'

export type PlanningContext = Context<{ Bindings: AuthEnv; Variables: { identity: Identity } }>
export const oldClientUnavailable = () => new ApiError('CLIENT_UPDATE_REQUIRED', '旧页面操作结果可能未知，请不要刷新或重新提交，请联系维护人员核对。', 503)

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
      if (Object.hasOwn(planningErrors,code)) throw planningError(code as keyof typeof planningErrors)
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

function project<T>(schema:z.ZodType<T>, make:()=>unknown):T {
  try { return schema.parse(make()) }
  catch (error) {
    if (error instanceof ApiError) throw error
    traceUpstreamFailure('invalid-response')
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
const workspaceFactsSchema = planningPageSchema.omit({ limits: true, growth: true, goals: true, goalDetail: true }).extend({
  growth: growthFactsSchema, goals: z.array(goalProjectionFactsSchema).max(50), tasks:z.array(taskProjectionFactsSchema).max(50).default([]),
  goalDetail: planningPageSchema.shape.goalDetail.unwrap().unwrap().extend({ goal: goalProjectionFactsSchema, tasks:z.array(taskProjectionFactsSchema).max(50) }).nullable().default(null),
})
export async function readPlanningData(c: PlanningContext, value: z.infer<typeof planningQuerySchema>) {
  const facts = await rpc(c, 'adventure_workspace_read', { p_page: value.page, p_page_size: value.pageSize,
    p_task_range: value.taskRange, p_task_page: value.taskPage, p_task_scope: value.taskScope, p_search: value.search,
    p_goal_id: value.goalId ?? null, p_goal_task_page: value.goalTaskPage, p_include_terminal: value.includeTerminal }, workspaceFactsSchema)
  return project(planningPageSchema,()=>({ ...facts, limits: planningLimits, growth: calculateGrowth(facts.growth), goals: facts.goals.map(projectGoal),
    tasks:facts.tasks.map(task=>projectTask(task,facts.today)),
    goalDetail: facts.goalDetail && { ...facts.goalDetail, goal: projectGoal(facts.goalDetail.goal), tasks:facts.goalDetail.tasks.map(task=>projectTask(task,facts.today)) } }))
}
export async function readPlanning(c: PlanningContext) {
  const parsed = planningQuerySchema.safeParse(c.req.query())
  if (!parsed.success) throw new ApiError('INVALID_QUERY', '分页参数无效', 400)
  return c.json(await readPlanningData(c, parsed.data))
}

const goalDecisionBasis = (c: PlanningContext, kind: GoalAction, payload: Record<string, unknown>, expectedVersion: number, requestId: string | null) =>
  rpc(c, 'adventure_goal_decision_basis', { p_goal: payload.id, p_target: payload.targetId ?? null, p_include_reward: kind === 'achieveGoal',
    p_expected_version: expectedVersion, p_request_id: requestId, p_command: { type: kind, ...payload } }, goalBasisSchema)

const taskDecisionBasis = (c: PlanningContext, kind: TaskAction, payload: Record<string, unknown>, expectedVersion: number, requestId: string | null) =>
  rpc(c, 'adventure_task_decision_basis', { p_task:payload.id??null, p_completion:payload.completionId??null, p_destination:payload.destination??null,
    p_expected_version:expectedVersion,p_request_id:requestId,p_command:{type:kind,...payload} }, taskBasisSchema)

const recurringDecisionBasis=(c:PlanningContext,kind:RecurringAction,payload:Record<string,unknown>,expectedVersion:number,requestId:string|null)=>
  rpc(c,'adventure_recurring_decision_basis',{p_parent:payload.id??null,p_completion:payload.completionId??null,p_destination:payload.destination??null,
    p_today:payload.today,p_expected_version:expectedVersion,p_request_id:requestId,p_command:{type:kind,...payload}},recurringBasisSchema)

export async function previewPlanning(c: PlanningContext) {
  const value = await input(c, planningPreviewInputSchema)
  const { type, ...payload } = value.command
  if (type === 'editGoal' || type === 'reorderGoals' || type === 'endGoal' || type === 'achieveGoal') {
    const basis = await goalDecisionBasis(c, type, payload, value.expectedVersion, null)
    if ('receipt' in basis || basis.version !== value.expectedVersion) throw unavailable()
    requireGoalDecision(basis, type, 'targetId' in payload)
    return c.json(project(planningPreviewSchema,()=>goalPreview(basis,type)))
  }
  if (type==='createTask'||type==='editTask'||type==='completeTask'||type==='cancelTaskCompletion'||type==='deleteTask') {
    const basis=await taskDecisionBasis(c,type,payload,value.expectedVersion,null)
    if ('receipt' in basis || basis.version!==value.expectedVersion) throw unavailable()
    requireTaskDecision(basis,type,{plannedOn:'plannedOn' in payload?payload.plannedOn:undefined,destination:'destination' in payload?payload.destination:undefined})
    return c.json(project(planningPreviewSchema,()=>taskPreview(basis,type)))
  }
  if (type==='createRecurringTask'||type==='editRecurringTask'||type==='recordRecurringCompletion'||type==='cancelRecurringCompletion'||type==='endRecurringTask'||type==='deleteRecurringTask') {
    const basis=await recurringDecisionBasis(c,type,payload,value.expectedVersion,null)
    if ('receipt' in basis||basis.version!==value.expectedVersion) throw unavailable()
    const request={startOn:'startOn' in payload?payload.startOn:undefined,periodType:'periodType' in payload?payload.periodType:undefined,
      requiredCount:'requiredCount' in payload?payload.requiredCount:undefined,destination:'destination' in payload?payload.destination:undefined}
    requireRecurringDecision(basis,type,request)
    return c.json(project(planningPreviewSchema,()=>recurringPreview(basis,type)))
  }
  return c.json(await rpc(c, 'adventure_planning_preview', { p_expected_version: value.expectedVersion, p_command: value.command }, planningPreviewSchema))
}

export async function writePlanningAction(c: PlanningContext, action: { rpc: string; body: z.ZodType<{ requestId: string; expectedVersion: number }> }) {
  if (c.req.header(adventureClientVersionHeader) !== adventureClientVersion)
    throw oldClientUnavailable()
  return c.json(await executePlanningAction(c, action, await input(c, action.body)))
}
export async function executePlanningAction(c: PlanningContext, action: { rpc: string }, value: { requestId: string; expectedVersion: number }) {
  const { requestId, expectedVersion, ...payload } = value
  const parameters = { p_request_id: requestId, p_expected_version: expectedVersion, p_payload: payload }
  if (Object.hasOwn(goalActions, action.rpc)) {
    const kind = goalActions[action.rpc as keyof typeof goalActions]
    const basis = await goalDecisionBasis(c, kind, payload, expectedVersion, requestId)
    if ('receipt' in basis) return basis.receipt
    if (basis.version !== expectedVersion) throw unavailable()
    requireGoalDecision(basis, kind, Object.hasOwn(payload, 'targetId'))
    const commit = { ...parameters, p_fingerprint: basis.fingerprint }
    if (kind === 'achieveGoal') {
      if (!basis.facts.reward || !('coefficient' in payload) || typeof payload.coefficient !== 'number') throw unavailable()
      const reward = goalReward(basis.facts.reward, payload.coefficient)
      return rpc(c, action.rpc, { ...commit, p_reward: reward,
        p_growth: growthCommit(kind, { today: basis.today, growth: basis.growth, rewardAmount: reward.amount }) }, planningReceiptSchema)
    }
    return rpc(c, action.rpc, commit, planningReceiptSchema)
  }
  if (Object.hasOwn(taskActions,action.rpc)) {
    const kind=taskActions[action.rpc as keyof typeof taskActions]
    const basis=await taskDecisionBasis(c,kind,payload,expectedVersion,requestId)
    if ('receipt' in basis) return basis.receipt
    if (basis.version!==expectedVersion) throw unavailable()
    requireTaskDecision(basis,kind,payload)
    return rpc(c,action.rpc,{...parameters,p_fingerprint:basis.fingerprint,
      p_growth:growthCommit(kind,{today:basis.today,growth:basis.growth,rewardAmount:basis.facts.completion?.amount??null})},planningReceiptSchema)
  }
  if (Object.hasOwn(recurringActions,action.rpc)) {
    const kind=recurringActions[action.rpc as keyof typeof recurringActions]
    const basis=await recurringDecisionBasis(c,kind,payload,expectedVersion,requestId)
    if ('receipt' in basis) return basis.receipt
    if (basis.version!==expectedVersion) throw unavailable()
    requireRecurringDecision(basis,kind,payload)
    const commit={...parameters,p_fingerprint:basis.fingerprint,p_counter:recurringCounter(basis,kind,payload)}
    if (kind==='recordRecurringCompletion'||kind==='cancelRecurringCompletion')
      return rpc(c,action.rpc,{...commit,p_growth:growthCommit(kind,{today:basis.today,growth:basis.growth,rewardAmount:basis.facts.completion?.amount??null})},planningReceiptSchema)
    return rpc(c,action.rpc,commit,planningReceiptSchema)
  }
  return rpc(c, action.rpc, parameters, planningReceiptSchema)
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
  const facts = await rpc(c,'adventure_migration_options',{p_kind:parsed.data.kind,p_id:parsed.data.id,p_page:parsed.data.page},
    migrationOptionsSchema.omit({options:true}).extend({today:z.iso.date(),policyFacts:taskDecisionFactsSchema,
      options:z.array(migrationOptionsSchema.shape.options.element.omit({capability:true}).extend({status:migrationTargetStatusSchema})).max(20)}))
  const {policyFacts,today,...page}=facts
  return c.json(project(migrationOptionsSchema,()=>({...page,options:page.options.map(({status,...option})=>({...option,capability:migrationCapability(policyFacts,option.id,status,today)}))})))
}

export async function readTaskHistory(c: PlanningContext) {
  const parsed = z.strictObject({ id: z.uuid(), page: z.coerce.number().int().min(1).max(1_000_000).default(1) }).safeParse(c.req.query())
  if (!parsed.success) throw new ApiError('INVALID_QUERY', '任务历史分页参数无效', 400)
  return c.json(await rpc(c, 'adventure_task_history', { p_task: parsed.data.id, p_page: parsed.data.page }, taskHistorySchema))
}

export async function readGrowth(c: PlanningContext) {
  const parsed = growthQuerySchema.safeParse(c.req.query())
  if (!parsed.success) throw new ApiError('INVALID_QUERY', '成长流水游标参数无效', 400)
  const facts = await rpc(c, 'adventure_growth_read', { p_version: parsed.data.version ?? null, p_cursor: parsed.data.cursor ?? null },
    growthPageSchema.extend({ growth: growthFactsSchema }))
  return c.json(project(growthPageSchema,()=>({ ...facts, growth: calculateGrowth(facts.growth) })))
}

export async function readRewardSource(c: PlanningContext) {
  const parsed = rewardSourceQuerySchema.safeParse(c.req.query())
  if (!parsed.success) throw new ApiError('INVALID_QUERY', '奖励来源分页参数无效', 400)
  return c.json(await rpc(c, 'adventure_reward_source', { p_event: parsed.data.id, p_page: parsed.data.page, p_version: parsed.data.version ?? null }, rewardSourceSchema))
}

export async function readTaskList(c: PlanningContext) {
  if (Object.keys(c.req.query()).length) throw new ApiError('INVALID_QUERY', '任务查询条件请放入请求体', 400)
  const value = await input(c, taskListInputSchema)
  const facts=await rpc(c,'adventure_task_list',{p_date:value.date,p_scope:value.scope,p_expected_version:value.expectedVersion,p_today:value.today,p_page:value.page},
    taskListSchema.extend({tasks:z.array(taskProjectionFactsSchema).max(10)}))
  return c.json(project(taskListSchema,()=>({...facts,tasks:facts.tasks.map(task=>projectTask(task,facts.today))})))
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
export const listRecurringTasks=async(c:PlanningContext,value:z.infer<typeof recurringListInputSchema>)=>{
  const facts=await rpc(c,'adventure_recurring_list',listParameters(value),recurringListSchema.extend({parents:z.array(recurringParentFactsSchema).max(10)}))
  return project(recurringListSchema,()=>({...facts,parents:facts.parents.map(parent=>projectParent(parent,facts.today))}))
}
export const getRecurringTask=async(c:PlanningContext,value:z.infer<typeof recurringDetailInputSchema>)=>{
  const facts=await rpc(c,'adventure_recurring_detail',detailParameters(value),recurringParentDetailSchema.extend({parent:recurringParentFactsSchema}))
  return project(recurringParentDetailSchema,()=>({...facts,parent:projectParent(facts.parent,facts.today)}))
}
const dateTaskFactsSchema=z.object(dateTaskListSchema.shape).extend({tasks:z.array(z.union([taskProjectionFactsSchema.extend({kind:z.literal('once')}), recurringChildFactsSchema])).max(10)})
export const listDateTasks=async(c:PlanningContext,value:z.infer<typeof recurringListInputSchema>)=>{
  const facts=await rpc(c,'adventure_date_task_list',listParameters(value),dateTaskFactsSchema)
  return project(dateTaskListSchema,()=>({...facts,tasks:facts.tasks.map(task=>task.kind==='once'?{...projectTask(task,facts.today),kind:'once' as const}:projectChild(task,facts.today))}))
}
export const readRecurringList = (c: PlanningContext) => recurringRead(c, recurringListInputSchema, listRecurringTasks)
export const readRecurringParent = (c: PlanningContext) => recurringRead(c, recurringDetailInputSchema, getRecurringTask)
export const readRecurringChild = (c: PlanningContext) => recurringRead(c, recurringDetailInputSchema,
  async(context,value)=>{
    const facts=await rpc(context,'adventure_recurring_child',detailParameters(value),recurringChildDetailSchema.extend({child:recurringChildFactsSchema}))
    return project(recurringChildDetailSchema,()=>({...facts,child:projectChild(facts.child,facts.today)}))
  })
export const readRecurringChildren = (c: PlanningContext) => recurringRead(c, recurringChildrenInputSchema,
  async(context,value)=>{
    const facts=await rpc(context,'adventure_recurring_children',{p_expected_version:value.expectedVersion,p_today:value.today,p_parent_id:value.parentId,p_page:value.page},
      z.object(recurringChildrenSchema.shape).extend({children:z.array(recurringChildFactsSchema).max(10)}))
    return project(recurringChildrenSchema,()=>({...facts,children:facts.children.map(child=>projectChild(child,facts.today))}))
  })
export const readDateTaskList = (c: PlanningContext) => recurringRead(c, recurringListInputSchema, listDateTasks)
