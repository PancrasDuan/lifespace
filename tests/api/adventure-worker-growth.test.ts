import { expect, it } from 'vitest'
import { calculatePeriod } from '../../worker/adventure/recurring'
import { goalReward } from '../../worker/adventure/goals'
import { calculateGrowth, calculateGrowthChange, growthCommit } from '../../worker/adventure/growth'

it('等级边界和最高安全经验值按整数规则解释', () => {
  const xpAt = (level: bigint) => (level - 1n) * (5n * (level - 1n) + 35n) / 2n
  for (const n of [2n, 3n, 5n, 100n, 1000000n, 60000000n]) {
    const boundary = xpAt(n)
    if (boundary > BigInt(Number.MAX_SAFE_INTEGER)) continue
    const previous = calculateGrowth({ totalXp: Number(boundary - 1n), actions: 0, achievedGoals: 0 })
    const next = calculateGrowth({ totalXp: Number(boundary), actions: 0, achievedGoals: 0 })
    expect(previous).toMatchObject({ level: Number(n - 1n), remaining: 1 })
    expect(next).toMatchObject({ level: Number(n), progress: 0, needed: 20 + 5 * Number(n - 1n) })
  }
  const maximum = calculateGrowth({ totalXp: Number.MAX_SAFE_INTEGER, actions: 100, achievedGoals: 10 })
  expect(maximum.progress).toBeLessThan(maximum.needed)
  expect(xpAt(BigInt(maximum.level)) + BigInt(maximum.progress)).toBe(BigInt(Number.MAX_SAFE_INTEGER))
  expect(maximum.achievements.every(item => item.unlocked)).toBe(true)
  expect(() => calculateGrowthChange(maximum, 1, 1, 0)).toThrow()
})

it('有效事实和冻结奖励决定变化；旧大额一次性奖励撤销不按当前 1 点计算', () => {
  const change = calculateGrowthChange({ totalXp: 19, actions: 9, achievedGoals: 0 }, 1, 1, 0)
  expect(change.after).toMatchObject({ level: 2, totalXp: 20, progress: 0, actions: 10 })
  expect(change.unlocked).toEqual(['十次行动'])
  const cancelled = growthCommit('cancelTaskCompletion', {
    today: '2026-12-02', rewardAmount: 7, growth: { totalXp: 7, actions: 1, achievedGoals: 0 },
  })
  expect(cancelled.change).toMatchObject({ xpDelta: -7, after: { totalXp: 0, actions: 0 }, lost: ['迈出第一步'] })
})


it('周期原锚点月末、闰日、季度、周及日期容量', () => {
  expect(calculatePeriod('2024-01-31','month','2024-02-28')).toEqual({number:1,startOn:'2024-01-31',endOn:'2024-02-28'})
  expect(calculatePeriod('2024-01-31','month','2024-02-29')).toEqual({number:2,startOn:'2024-02-29',endOn:'2024-03-30'})
  expect(calculatePeriod('2024-01-31','month','2024-03-31')).toEqual({number:3,startOn:'2024-03-31',endOn:'2024-04-29'})
  expect(calculatePeriod('2024-02-29','year','2028-02-29')).toEqual({number:5,startOn:'2028-02-29',endOn:'2029-02-27'})
  expect(calculatePeriod('2024-01-31','quarter','2024-04-30')).toEqual({number:2,startOn:'2024-04-30',endOn:'2024-07-30'})
  expect(calculatePeriod('2026-12-02','week','2026-12-09')).toEqual({number:2,startOn:'2026-12-09',endOn:'2026-12-15'})
  expect(calculatePeriod('2026-12-02','week','2026-12-01')).toBeNull()
  for(const type of ['week','month','quarter','year'] as const) expect(()=>calculatePeriod('9999-12-31',type,'9999-12-31')).toThrow()
})

it('目标奖励从冻结行动身份计算，零行动保底且保持技术容量',()=>{
  const actionIds=['00000000-0000-4000-8000-000000000055','00000000-0000-4000-8000-000000000056']
  expect(goalReward({actionIds,sourceBytes:2},3)).toEqual({amount:6,calculation:{type:'goal_actions',actionIds,count:2,coefficient:3,fallback:false}})
  expect(goalReward({actionIds:[],sourceBytes:2},3).amount).toBe(1)
  expect(()=>goalReward({actionIds,sourceBytes:900000},1)).toThrow()
  expect(()=>goalReward({actionIds:[actionIds[0],actionIds[0]],sourceBytes:2},1)).toThrow('暂时无法读取人生冒险')
})
