import { z } from 'zod'
import { planningTaskSchema, planningReceiptSchema, taskRewardSchema } from '../../src/shared/adventure-planning'
import { planningError, unavailable } from './errors'
import { calculateGrowthChange, growthFactsSchema } from './growth'

const count = z.number().int().nonnegative().safe()
const date = z.iso.date()
const goalStatus = z.enum(['active','achieved','ended'])
const targetSchema = z.object({ id: z.uuid(), status: goalStatus })
const taskStateSchema = z.object({
  id: z.uuid(), title: z.string(), plannedOn: date, status: z.enum(['pending','completed','ended']),
  completedOn: date.nullable(), currentGoalId: z.uuid(), currentGoalKind: z.enum(['real','inbox']),
  currentGoalStatus: goalStatus, historyArrangements: count, effectiveCompletionLocked: z.boolean(),
})
const completionSchema = z.object({
  id: z.uuid(), amount: count, calculation: taskRewardSchema.shape.calculation, invalidated: z.boolean(), occurredOn: date, goalStatus: goalStatus.nullable(),
})
export const taskDecisionFactsSchema = z.object({
  task: taskStateSchema.nullable(), completion: completionSchema.nullable(), completionMatches: z.boolean(), destination: targetSchema.nullable(),
})
type TaskFacts = z.infer<typeof taskDecisionFactsSchema>
export const taskBasisSchema = z.union([
  z.strictObject({ receipt: planningReceiptSchema }),
  z.strictObject({ version: count, today: date, growth: growthFactsSchema, facts: taskDecisionFactsSchema,
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }),
])
export type TaskBasis = Exclude<z.infer<typeof taskBasisSchema>, { receipt: unknown }>
export const taskActions = {
  adventure_create_task: 'createTask', adventure_edit_task: 'editTask', adventure_complete_task: 'completeTask',
  adventure_cancel_task_completion: 'cancelTaskCompletion', adventure_delete_task: 'deleteTask',
} as const
export type TaskAction = typeof taskActions[keyof typeof taskActions]
type TaskRequest = { plannedOn?: unknown; destination?: unknown }

function taskError(facts: TaskFacts, kind: TaskAction, today: string, request: TaskRequest) {
  const { task, completion, destination, completionMatches } = facts
  const destinationError = () => request.destination === undefined ? 'INVALID_COMMAND' : request.destination === '' ? undefined
    : !destination ? 'NOT_FOUND' : destination.status !== 'active' ? 'READ_ONLY' : undefined
  if (kind === 'createTask') {
    if (typeof request.plannedOn !== 'string' || request.plannedOn < '0001-01-01') return 'INVALID_COMMAND'
    if (request.plannedOn < today) return 'RESCHEDULE_PAST'
    return destinationError()
  }
  if (kind === 'cancelTaskCompletion') {
    if (!completion) return 'NOT_FOUND'
    if (completion.invalidated) return 'COMPLETION_CHANGED'
    if (completion.occurredOn !== today) return 'DATE_LOCKED'
  }
  if (!task) return 'NOT_FOUND'
  if (task.status === 'ended') return 'READ_ONLY'
  if (kind !== 'cancelTaskCompletion' && task.status !== 'pending') return 'TASK_NOT_PENDING'
  if (kind === 'editTask') {
    if (typeof request.plannedOn !== 'string' || request.plannedOn < '0001-01-01') return 'INVALID_COMMAND'
    if (request.plannedOn < today && request.plannedOn !== task.plannedOn) return 'RESCHEDULE_PAST'
    const denied = destinationError()
    if (denied) return denied
  }
  if (kind === 'cancelTaskCompletion') {
    if (task.status !== 'completed' || task.completedOn !== today || !completionMatches) return 'COMPLETION_CHANGED'
    if (completion?.goalStatus && completion.goalStatus !== 'active') return 'READ_ONLY'
  }
  if (task.currentGoalStatus !== 'active') return 'READ_ONLY'
}
export function requireTaskDecision(basis: TaskBasis, kind: TaskAction, request: TaskRequest) {
  const error = taskError(basis.facts, kind, basis.today, request)
  if (error) throw planningError(error)
}
const denied = (reason: string) => ({ allowed: false, reason })
const allowed = { allowed:true }
const reasons = {
  READ_ONLY:'任务或相关规划已进入终态，只能查看', TASK_NOT_PENDING:'仅待完成任务可以执行此操作',
  DATE_LOCKED:'仅能取消实际完成日为今天的完成记录', COMPLETION_CHANGED:'这次完成已变化，请重新读取',
  RESCHEDULE_PAST:'只能改到今天或未来', INVALID_COMMAND:'当前不可操作，请重新读取', NOT_FOUND:'当前不可操作，请重新读取',
} as const
export function taskCapabilities(facts: TaskFacts, today: string) {
  const task = facts.task
  const request = { plannedOn: task?.plannedOn, destination: task?.currentGoalKind === 'inbox' ? '' : task?.currentGoalId }
  const capability = (kind: TaskAction) => {
    const error = taskError(facts,kind,today,request)
    return error ? denied(reasons[error]) : allowed
  }
  return { edit:capability('editTask'), complete:capability('completeTask'), cancel:facts.completion ? capability('cancelTaskCompletion') : denied('任务尚未完成'),
    reschedule:denied('请在编辑任务中修改日期'), migrate:denied('请在编辑任务中修改归属'),
    end:denied('请在编辑任务中删除未完成任务'), delete:capability('deleteTask') }
}
export const taskProjectionFactsSchema = planningTaskSchema.omit({ capabilities:true }).extend({ policyFacts:taskDecisionFactsSchema })
export function projectTask({policyFacts,...task}: z.infer<typeof taskProjectionFactsSchema>, today: string) {
  const state=policyFacts.task
  if (!state||state.id!==task.id||state.status!==task.status||state.plannedOn!==task.plannedOn||state.completedOn!==task.completedOn
    || (state.currentGoalKind==='inbox')!==task.independent
    || (!task.independent&&state.currentGoalId!==task.goalId)
    || (policyFacts.completion?.id??null)!==task.completionId) throw unavailable()
  return { ...task, capabilities:taskCapabilities(policyFacts,today) }
}
export function migrationCapability(facts: TaskFacts, id: string, status: z.infer<typeof goalStatus> | null, today: string) {
  const task = facts.task
  if (!task) return denied('目的不存在或不属于当前账户')
  // Same eligibility as editing, but the destination chooser intentionally
  // marks the already-selected destination as a no-op.
  const basis = { ...facts, destination:id === '' || status === null ? null : {id,status} }
  const error = taskError(basis,'editTask',today,{plannedOn:task.plannedOn,destination:id})
  if (task.status !== 'ended' && task.status !== 'pending') return denied('仅待完成任务可以更改归属')
  if (task.effectiveCompletionLocked || error === 'READ_ONLY') return denied('事项、当前归属或历史完成归属已进入终态，只能查看')
  if ((id === '' && task.currentGoalKind==='inbox') || id===task.currentGoalId) return denied('当前归属，无需迁移')
  if (error) return denied(error==='NOT_FOUND' ? '目的不存在或不属于当前账户' : '当前不可迁移，请重新读取')
  return allowed
}
export const migrationTargetStatusSchema = goalStatus.nullable()
export function taskPreview(basis: TaskBasis, kind: TaskAction) {
  const { facts, version, today } = basis
  const common = { version,today,allowed:true as const }
  if (kind==='deleteTask' && facts.task) {
    const task=facts.task
    return { ...common, requiresConfirmation:true as const,operation:kind,entityId:task.id,title:task.title,
      stoppingGoals:[],stoppingTasks:[],preservedCompletedTasks:0,preservedAchievedGoals:0,historicalArrangements:task.historyArrangements,
      goalId:task.currentGoalKind==='real'?task.currentGoalId:null,plannedOn:task.plannedOn,
      message:'删除后任务将从规划中移除，保留历史事实和请求回执，不扣除经验。' }
  }
  if (kind==='cancelTaskCompletion' && facts.completion) {
    const change=calculateGrowthChange(basis.growth,-facts.completion.amount,-1,0)
    return { ...common, requiresConfirmation:true as const,completionId:facts.completion.id,
      reward:{amount:facts.completion.amount,calculation:facts.completion.calculation}, growthBefore:change.before,growthAfter:change.after,
      message:`取消后移除这次行动和 ${facts.completion.amount} 点经验，等级及成就随有效记录更新` }
  }
  return { ...common, requiresConfirmation:false as const,
    message:kind==='completeTask'?'可直接完成行动，按实际完成日记录并实时获得 1 点经验':'保存后更新规划，不改变目标状态或经验' }
}
