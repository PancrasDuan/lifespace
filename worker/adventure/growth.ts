import { z } from 'zod'
import { achievementOptions, growthSchema } from '../../src/shared/adventure-planning'
import { planningError, unavailable } from './errors'

const count = z.number().int().nonnegative().safe()
export const growthFactsSchema = z.object({ totalXp: count, actions: count, achievedGoals: count })
export type GrowthFacts = z.infer<typeof growthFactsSchema>
export type Growth = z.infer<typeof growthSchema>
// Cumulative XP at the beginning of a level, using exact integer arithmetic
// even at Number.MAX_SAFE_INTEGER. A floating-point square root alone can
// cross a level boundary when rounding close to that maximum.
const threshold = (level: bigint) => (level - 1n) * (5n * (level - 1n) + 35n) / 2n
export function calculateGrowth(facts: GrowthFacts) {
  const xp = BigInt(facts.totalXp)
  let low = 1n, high = 1n
  while (threshold(high) <= xp) high *= 2n
  while (high - low > 1n) {
    const mid = (low + high) / 2n
    if (threshold(mid) <= xp) low = mid
    else high = mid
  }
  const level = Number(low), progress = Number(xp - threshold(low)), needed = 20 + 5 * (level - 1)
  return { ...facts, level, progress, needed, remaining: needed - progress,
    achievements: achievementOptions.map(([kind, threshold, label]) => {
      const count = kind === 'actions' ? facts.actions : facts.achievedGoals
      return { id: `${kind}_${threshold}`, label, threshold, count, remaining: Math.max(0, threshold - count), unlocked: count >= threshold }
    }) }
}

export function calculateGrowthChange(facts: GrowthFacts, xpDelta: number, actionDelta: number, goalDelta: number) {
  const next = growthFactsSchema.safeParse({ totalXp: facts.totalXp + xpDelta, actions: facts.actions + actionDelta, achievedGoals: facts.achievedGoals + goalDelta })
  if (!next.success) throw planningError('CAPACITY_REACHED')
  const before = calculateGrowth(facts), after = calculateGrowth(next.data)
  return { xpDelta, before, after,
    unlocked: after.achievements.filter((a, i) => a.unlocked && !before.achievements[i].unlocked).map(a => a.label),
    lost: before.achievements.filter((a, i) => a.unlocked && !after.achievements[i].unlocked).map(a => a.label) }
}

export type GrowthAction = 'createTask' | 'editTask' | 'completeTask' | 'cancelTaskCompletion' | 'deleteTask' | 'achieveGoal' | 'recordRecurringCompletion' | 'cancelRecurringCompletion'
export function growthCommit(kind: GrowthAction, basis: {today: string; growth: GrowthFacts; rewardAmount: number|null}) {
  const fixedReward = 1
  // Frozen completion amount or the already computed goal reward; fixed new
  // action XP follows the current product policy. Never use a client amount.
  const amount = kind === 'achieveGoal' || kind === 'cancelTaskCompletion' || kind === 'cancelRecurringCompletion' ? basis.rewardAmount : fixedReward
  if (amount === null || amount <= 0) throw unavailable()
  const actionDelta = kind === 'completeTask' || kind === 'recordRecurringCompletion' ? 1
    : kind === 'cancelTaskCompletion' || kind === 'cancelRecurringCompletion' ? -1 : 0
  const xpDelta = actionDelta * amount + (kind === 'achieveGoal' ? amount : 0)
  const change = calculateGrowthChange(basis.growth, xpDelta, actionDelta, kind === 'achieveGoal' ? 1 : 0)
  const levelNote = change.after.level > change.before.level ? `，升至 ${change.after.level} 级` : ''
  const badgeNote = change.unlocked.length ? `，点亮：${change.unlocked.join('、')}` : ''
  const messages = {
    createTask: '已创建任务', editTask: '已保存任务', deleteTask: '未完成任务已删除',
    cancelTaskCompletion: '已取消完成，成长已同步更新',
    completeTask: `已完成，获得 ${amount} 点经验${levelNote}${badgeNote}`,
    achieveGoal: `目标已达成，获得 ${amount} 点经验${levelNote}${badgeNote}`,
    recordRecurringCompletion: `已记录一次，获得 ${amount} 点经验`,
    cancelRecurringCompletion: '已撤销本次完成，成长已同步更新',
  }
  return { today: basis.today, change, message: messages[kind] }
}

export type GrowthCommit = ReturnType<typeof growthCommit>
