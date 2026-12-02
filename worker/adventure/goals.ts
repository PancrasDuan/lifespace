import { z } from 'zod'
import { goalRewardSchema, planningGoalSchema, planningReceiptSchema, goalAchievementCoefficients } from '../../src/shared/adventure-planning'
import { planningError, planningErrors, unavailable } from './errors'
import { growthFactsSchema } from './growth'

const count = z.number().int().nonnegative().safe()
const status = z.enum(['active', 'achieved', 'ended'])
export const goalStateFactsSchema = z.object({
  id: z.uuid(), status, pendingTasks: count, pendingRecurring: count, completedTasks: count,
  hasPrevious: z.boolean(), hasNext: z.boolean(),
})
export type GoalStateFacts = z.infer<typeof goalStateFactsSchema>
const targetSchema = z.object({ id: z.uuid(), status })
const rewardFactsSchema = z.object({ actionIds: z.array(z.uuid()), sourceBytes: count })
export const goalDecisionFactsSchema = z.object({
  state: goalStateFactsSchema.nullable(), target: targetSchema.nullable(),
  title: z.string().nullable(), standards: z.array(z.string()).nullable(), reward: rewardFactsSchema.nullable(),
})
export const goalBasisSchema = z.union([
  z.strictObject({ receipt: planningReceiptSchema }),
  z.strictObject({ version: count, today: z.iso.date(), growth: growthFactsSchema, facts: goalDecisionFactsSchema,
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }),
])
export type GoalBasis = Exclude<z.infer<typeof goalBasisSchema>, {receipt: unknown}>
export const goalActions = {
  adventure_edit_goal: 'editGoal', adventure_reorder_goals: 'reorderGoals',
  adventure_end_goal: 'endGoal', adventure_achieve_goal: 'achieveGoal',
} as const
export type GoalAction = typeof goalActions[keyof typeof goalActions]

function goalError(state: GoalStateFacts | null, kind: GoalAction, target?: { id: string; status: z.infer<typeof status> } | null) {
  if (!state) return 'NOT_FOUND'
  if (state.status !== 'active') return 'READ_ONLY'
  if (kind === 'reorderGoals' && target !== undefined && (!target || target.id === state.id || target.status !== 'active')) return 'INVALID_COMMAND'
  if (kind === 'achieveGoal' || kind === 'endGoal') {
    if (state.pendingRecurring > 0) return 'PENDING_RECURRING_TASKS'
    if (state.pendingTasks > 0) return 'PENDING_TASKS'
  }
}
export function requireGoalDecision(basis: GoalBasis, kind: GoalAction, explicitTarget = false) {
  const error = goalError(basis.facts.state, kind, explicitTarget ? basis.facts.target : undefined)
  if (error) throw planningError(error)
}
const allowed = { allowed: true }
const denied = (reason: string) => ({ allowed: false, reason })
export function goalCapabilities(state: GoalStateFacts) {
  const edit = goalError(state, 'editGoal') ? denied('目标已进入终态，只能查看') : allowed
  const terminalError = goalError(state, 'endGoal')
  const achieve = terminalError === 'PENDING_RECURRING_TASKS' ? denied('请先处理未结束周期任务')
    : terminalError === 'PENDING_TASKS' ? denied('请先处理未完成任务') : edit
  const end = terminalError === 'PENDING_RECURRING_TASKS' ? denied('当前不可结束，请重新读取')
    : terminalError === 'PENDING_TASKS' ? denied(planningErrors.PENDING_TASKS[1]) : edit
  return { edit, reorder: edit, moveUp: { allowed: edit.allowed && state.hasPrevious },
    moveDown: { allowed: edit.allowed && state.hasNext }, achieve, end, createTask: edit }
}
export const goalProjectionFactsSchema = planningGoalSchema.omit({capabilities:true}).extend({ policyFacts: goalStateFactsSchema })
export function projectGoal({policyFacts, ...goal}: z.infer<typeof goalProjectionFactsSchema>) {
  if (policyFacts.id!==goal.id||policyFacts.status!==goal.status) throw unavailable()
  return { ...goal, capabilities: goalCapabilities(policyFacts) }
}

export function goalReward(facts: z.infer<typeof rewardFactsSchema>, coefficient: number, checkSourceCapacity = true) {
  const count = facts.actionIds.length
  const amount = count === 0 ? 1 : count * coefficient
  const parsed = goalRewardSchema.safeParse({ amount, calculation: { type: 'goal_actions', actionIds: facts.actionIds, count, coefficient, fallback: count === 0 } })
  if (!parsed.success) throw unavailable()
  const reward = parsed.data
  // The fixed reward shape contains only ASCII keys, UUIDs and scalar values.
  // PostgreSQL's JSONB text adds spaces after separators. Preserve the old
  // combined reward/source 900 KB storage bound without returning big sources.
  const json = JSON.stringify(reward)
  const pgBytes = json.length + (json.match(/[:,]/g)?.length ?? 0)
  if (checkSourceCapacity && facts.sourceBytes + pgBytes + '{"reward": , "actionSources": }'.length > 900000)
    throw planningError('CAPACITY_REACHED')
  return reward
}
export function goalPreview(basis: GoalBasis, kind: GoalAction) {
  const { facts, version, today } = basis
  const common = { version, today, allowed: true as const }
  if (!facts.state || facts.title === null || facts.standards === null) throw unavailable()
  if (kind === 'endGoal') return { ...common, requiresConfirmation: true as const, operation: kind, entityId: facts.state.id, title: facts.title,
    stoppingGoals: [], stoppingTasks: [], preservedCompletedTasks: facts.state.completedTasks, preservedAchievedGoals: 0,
    message: '结束目标后不可恢复；已有完成记录和经验保持不变。' }
  if (kind === 'achieveGoal') {
    if (!facts.reward) throw unavailable()
    const rewards = goalAchievementCoefficients.map(coefficient => goalReward(facts.reward!, coefficient, coefficient === 1))
    return { ...common, requiresConfirmation: true as const, operation: kind, goalId: facts.state.id, title: facts.title, standards: facts.standards, rewards,
      stoppingTasks: [], message: '达成后不可撤销，已有成果与任务历史将只读保留。' }
  }
  return { ...common, requiresConfirmation: false as const, message: '保存后更新规划，不改变目标状态或经验' }
}
