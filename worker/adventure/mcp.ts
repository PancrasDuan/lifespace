import { z } from 'zod'
import { categoryLabelLimit } from '../../src/shared/adventure-planning'
import { adventureActions } from '../../src/shared/adventure-actions'
import { recurringDetailInputSchema, recurringListInputSchema } from '../../src/shared/adventure-recurring'
import type { McpScope } from '../mcp-oauth-config'
import { ApiError } from '../upstream'
import { executePlanningAction, getRecurringTask, listDateTasks, listRecurringTasks, parsePlanningInput, readPlanningData, type PlanningContext } from './planning'

const page = z.number().int().min(1).max(1_000_000).default(1)
const pageSize = z.number().int().min(1).max(50).default(20)
const goalList = z.strictObject({ page, pageSize, includeTerminal: z.boolean().default(false) })
const goalDetail = z.strictObject({ goalId: z.uuid(), goalTaskPage: page, pageSize })
const workspaceDefaults = { page: 1, pageSize: 20, includeTerminal: false, taskRange: 'today', taskPage: 1, taskScope: 'all', search: '', goalTaskPage: 1 } as const
const context = (value: { version: number; today: string }) => ({ version: value.version, today: value.today, timeZone: 'Asia/Shanghai' as const })
function query<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input)
  if (!result.success) throw new ApiError('INVALID_QUERY', '分页参数无效', 400)
  return result.data
}

const instructions = '先读取真实实体、最新 version、today 和适用能力；完整展示本次操作及字段，等用户明确确认，变更字段后重新确认，不猜测事实。三个 adventure 权限独立，写权限不包含读权限。requestId 每次新操作唯一（建议 UUID），expectedVersion 取用户确认依据。整个 JSON-RPC 请求（含封套）最多 16 KiB。结果未知（包括 ADVENTURE_UNAVAILABLE、超时、响应丢失）：保留原工具、完整参数和请求号，确认仍是同一授权账户且符合本工具安全重试条件后，才以原 requestId、原 expectedVersion、原 today（若有）和完全相同参数重试；重试失败不证明此前未提交，不得换号或刷新版本补写，无法确认时联系维护者。'
const basis = 'expectedVersion 与 today 均取最近服务端读取结果；today 是 Asia/Shanghai 的实际规划日，不是 date、设备时间或用户选择日期。'
const destination = 'destination 使用真实进行中目标 UUID；空字符串表示独立任务。'
const editCategory = `categoryLabel 省略保留原分类，显式 null 或空字符串清除；trim 后最多 ${categoryLabelLimit} 个 Unicode 码点。`

type Tool = { scope: McpScope; description: string; inputSchema: object; annotations: object; call: (c: PlanningContext, input: unknown) => Promise<object> }
function readTool<T>(schema: z.ZodType<T>, description: string, call: (c: PlanningContext, input: T) => Promise<object>, parse = parsePlanningInput): Tool {
  return { scope: 'adventure:read', description, inputSchema: z.toJSONSchema(schema, { io: 'input' }), annotations: { readOnlyHint: true, destructiveHint: false },
    call: (c, input) => call(c, parse(schema, input)) }
}
function writeTool(action: { rpc: string; body: z.ZodType<{ requestId: string; expectedVersion: number }> }, scope: 'adventure:planning:write' | 'adventure:completion:write', description: string): Tool {
  const inputSchema = z.toJSONSchema(action.body, { io: 'input' })
  // The shared schema expresses this lower bound via a refinement; Zod's
  // JSON Schema converter cannot represent that custom predicate itself.
  const requiredCount = inputSchema.properties?.requiredCount
  if (typeof requiredCount === 'object') requiredCount.minimum = 1
  return { scope, description: `${description} ${instructions}`, inputSchema, annotations: { readOnlyHint: false, idempotentHint: action !== adventureActions.completeTask },
    async call(c, input) {
      try { return await executePlanningAction(c, action, parsePlanningInput(action.body, input)) }
      catch (error) {
        // The stable business error code is shared with REST, but a write tool
        // must not describe an unknown commit outcome as a mere read failure.
        if (error instanceof ApiError && error.code === 'ADVENTURE_UNAVAILABLE')
          throw new ApiError(error.code, action === adventureActions.completeTask
            ? '完成结果未确认，仅同规划日、同账户按原请求重试；跨日或不能确认原规划日时，请保留原请求联系维护者，不得更换编号重新提交。'
            : '保存结果未确认，请仅按原请求恢复契约处理，不得更换编号重新提交。', error.status)
        throw error
      }
    } }
}

export const adventureMcpTools = {
  list_adventure_goals: readTool(goalList, '分页读取本人的目标、状态、完成标准、进度与能力；默认只列进行中目标，includeTerminal=true 包含终态。返回 version、today、timeZone、page、pageSize、totalGoals、includeTerminal、goals；各页不保证同一版本，翻页时比较 version/today，不把当前页当作全量。', async (c, input) => {
    const value = await readPlanningData(c, { ...workspaceDefaults, ...input })
    return { ...context(value), page: value.page, pageSize: value.pageSize, totalGoals: value.totalGoals, includeTerminal: value.includeTerminal, goals: value.goals }
  }, query),
  get_adventure_goal: readTool(goalDetail, '读取本人的指定目标详情（包括终态）与一次性相关任务分页。goalDetail.tasks 和 relatedTasks 仅包含现有的一次性任务查询结果，各自 totalTasks、totalRelatedTasks 不代表目标 taskCount（后者还含未结束周期父任务）。不是目标下全部周期父查询。返回 version、today、timeZone、pageSize、goalDetail；翻页比较版本。', async (c, input) => {
    const value = await readPlanningData(c, { ...workspaceDefaults, ...input })
    if (!value.goalDetail) throw new ApiError('NOT_FOUND', '内容不存在或不属于当前账户', 404)
    return { ...context(value), pageSize: value.pageSize, goalDetail: value.goalDetail }
  }, query),
  list_adventure_date_tasks: readTool(recurringListInputSchema, `分页查询指定单日的一次性任务及有效周期子任务，不含周期父。今天含逾期待办，过去仅有效实际完成，未来仅当日待办。每页固定 10 条，progress 和 total 按整个筛选范围；scope=all（全部）/focus（聚焦目标或独立任务），search 默认空。不是跨日搜索。${basis}`, listDateTasks),
  list_adventure_recurring_tasks: readTool(recurringListInputSchema, `分页查询指定单日的周期父任务及当前周期、完成周期数和能力。今天含运行中父和当天结束父，未来仅当日开始且尚未开始的父，过去仅当日结束父。不预测历史/未来运行状态，不是全部父的全局列表。每页 10 条。${basis}`, listRecurringTasks),
  get_adventure_recurring_task: readTool(recurringDetailInputSchema, `按父任务 id 读取周期父信息和本期能力；不提供关联子任务历史分页。${basis}`, getRecurringTask),
  create_adventure_goal: writeTool(adventureActions.createGoal, 'adventure:planning:write', `新建目标：title、至少一项非空完成标准 standards；categoryLabel 可选，缺省为空（trim 后最多 ${categoryLabelLimit} 个 Unicode 码点）。不执行目标达成。`),
  edit_adventure_goal: writeTool(adventureActions.editGoal, 'adventure:planning:write', `统一编辑进行中目标；提交完整 title、standards，不猜测未修改字段。${editCategory}`),
  create_adventure_task: writeTool(adventureActions.createTask, 'adventure:planning:write', `新建一次性任务，title、description、plannedOn（计划执行日期，非实际完成日）和 destination 必填。${destination}`),
  edit_adventure_task: writeTool(adventureActions.editTask, 'adventure:planning:write', `统一编辑待完成的一次性任务，含改期和变更归属；id、title、description、plannedOn、destination 全部必填，即便只修改一项也须保留真实未修改字段。${destination}`),
  complete_adventure_task: writeTool(adventureActions.completeTask, 'adventure:completion:write', '仅在用户明确确认本人一次性任务已真实完成后登记；实际完成日及 XP 由服务端按可信规划日与业务规则确定，不猜测完成、不补填历史日期。此动作无 today 参数，确认与首次执行须在同一规划日；跨日后结果未知或不能确认原规划日时，禁止再次调用，保留原请求并联系维护者核对历史回执。'),
  create_adventure_recurring_task: writeTool(adventureActions.createRecurringTask, 'adventure:planning:write', `新建周期父任务，不产生 XP 或完成记录；periodType 为 week/month/quarter/year，startOn 为今天或未来，requiredCount 为正安全整数。${destination}${basis}`),
  edit_adventure_recurring_task: writeTool(adventureActions.editRecurringTask, 'adventure:planning:write', `统一编辑周期父任务；title、description、requiredCount 必填，不猜测未修改字段。startOn、destination 仅在相应能力允许且需要修改时提供，periodType 永不可改。${destination}${basis}`),
  record_adventure_recurring_completion: writeTool(adventureActions.recordRecurringCompletion, 'adventure:completion:write', `仅在用户明确确认实际完成一次当前周期行动后登记，id 为父任务；服务端计算并原子保存子任务、冻结快照和 XP，不允许模型补填、猜测或直接写奖励。${basis}`),
} satisfies Record<string, Tool>

export type AdventureToolName = keyof typeof adventureMcpTools
export function isAdventureTool(name: string): name is AdventureToolName { return Object.hasOwn(adventureMcpTools, name) }
export const adventureToolDescriptions = Object.entries(adventureMcpTools).map(([name, { description, inputSchema, annotations }]) => ({ name, description, inputSchema, annotations }))
