import { expect, it } from 'vitest'
import { anniversary, nextAnchor, period, addDays, type Rule } from '../../src/shared/task-calendar'
const rule: Rule = {
  id: 'test',
  effective_from: '2026-12-13',
  start_on: '2026-01-31',
  start_time: null,
  month_day: null,
  date_purpose: null,
  frequency: 'month',
  interval_count: 1,
  weekdays: null,
  repeat_basis: 'scheduled',
  advance_mode: 'execution',
  ends_on: null,
  completion_mode: 'binary',
  target_amount: '1',
  unit: '次',
}
it('月底、闰日、跨年日期和提前完成严格推进', () => {
  expect(nextAnchor(rule, '2026-01-31', '2026-01-20')).toBe('2026-02-28')
  expect(nextAnchor(rule, '2026-02-28', '2026-02-01')).toBe('2026-03-31')
  expect(
    nextAnchor({ ...rule, repeat_basis: 'completion', frequency: 'day', interval_count: 30 }, '2026-02-28', '2026-01-01'),
  ).toBe('2026-03-02')
  expect(anniversary('--02-29', '2027-02-28')).toBe('2027-02-28')
  expect(anniversary('2024-02-29', '2027-03-01')).toBe('2028-02-29')
  expect(addDays('2026-12-28', 7)).toBe('2027-01-04')
})
it('周一换周，首期和截止日截断，季度自然对齐', () => {
  expect(period({ ...rule, frequency: 'week' }, '2026-12-13')).toEqual({ anchor: '2026-12-13', end: '2026-12-14' })
  expect(period({ ...rule, frequency: 'week', ends_on: '2026-12-16' }, '2026-12-14')).toEqual({
    anchor: '2026-12-14',
    end: '2026-12-17',
  })
  expect(period({ ...rule, interval_count: 3 }, '2027-03-20')).toEqual({ anchor: '2027-01-01', end: '2027-04-01' })
})

it('指定工作日按原节奏，提前完成不产生相同锚点', () => {
  const weekly = { ...rule, start_on: '2026-12-07', frequency: 'week' as const, weekdays: [1, 5], interval_count: 2 }
  expect(nextAnchor(weekly, '2026-12-07', '2026-12-07')).toBe('2026-12-11')
  expect(nextAnchor(weekly, '2026-12-11', '2026-12-11')).toBe('2026-12-21')
})
