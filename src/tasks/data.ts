import { addDays, anniversary, period, hundredths, decimal } from '../shared/task-calendar'
import type { project } from '../../worker/task-space/model'
export type Workspace = ReturnType<typeof project>
export type Item = Workspace['items'][number]
export type Row = Workspace['history'][number] & Partial<Pick<Item, 'periods' | 'ended' | 'pending'>> & { preview?: boolean }
export type Filter = { type?: string; date?: string; pinned?: boolean; priority?: string; order?: string; groups?: boolean }
export const tabs = ['今天', '近期', '全部任务', '习惯', '重要日期']
export const kinds = ['一次性任务', '周期性任务', '习惯', '重要日期']
export const levels = ['无', '低', '中', '高']
export const periods = ['天', '周', '月', '季度', '年']
export const week = (date: string) => '日一二三四五六'[new Date(date).getUTCDay()]
export const short = (date: string) => Number(date.slice(5, 7)) + '月' + Number(date.slice(8)) + '日'
export const span = Array.from({ length: 7 }, (_, index) => index + 1)
export const blank = (kind = 0, today = '') => ({
  kind,
  title: '',
  note: '',
  date: kind === 1 || kind === 2 ? today : '',
  time: '',
  priority: 0,
  group: '',
  tags: [] as string[],
  mode: '直接完成',
  unit: '次',
  goal: '1',
  period: kind === 1 ? '周' : '天',
  interval: 1,
  scheduled: kind === 1,
  basis: '计划日期',
  yearly: false,
  use: '普通日期',
  unknown: false,
  pinned: false,
  endsOn: '',
  weekdays: [] as number[],
})
export type Draft = ReturnType<typeof blank> & Partial<Pick<Item, 'id' | 'pending' | 'original' | 'originalTime' | 'periods'>>
export function formInput(f: Draft) {
  const keys = Object.keys(blank()) as (keyof ReturnType<typeof blank>)[]
  return {
    ...Object.fromEntries(keys.filter((k) => k !== 'unknown').map((k) => [k, f[k]])),
    taskId: f.id,
    goal: String(f.goal),
    interval: Number(f.interval),
    time: f.date && (f.kind === 0 || f.scheduled) ? f.time : '',
    weekdays: f.scheduled && f.basis === '计划日期' && f.period === '周' ? f.weekdays : [],
  }
}
export function calendar(today: string) {
  const day = (offset: number) => addDays(today, offset)
  const offsetOf = (date: string) => Math.round((Date.parse(date) - Date.parse(today)) / 86400000)
  const nextDate = (item: Draft) => (item.yearly ? anniversary(item.date, today) : item.date)
  function dateInfo(item: Draft) {
    const next = nextDate(item)
    const delta = offsetOf(next)
    const years = item.unknown ? 0 : Number(next.slice(0, 4)) - Number(item.date.slice(0, 4))
    const reason =
      years > 0 && item.use === '生日' ? `${years} 岁生日` : years > 0 && item.use === '纪念日' ? `第 ${years} 个周年` : ''
    return { delta, reason, label: delta < 0 ? '已经过去' : delta === 0 ? '就是今天' : reason ? '距离' + reason : '还有' }
  }
  const late = (item: Row) => (item.kind === 0 || item.scheduled) && !!item.date && item.date < today && !done(item)
  return { day, offsetOf, nextDate, dateInfo, late }
}
export const done = (item: Row) => !!item.completed
export const frequency = (item: Draft) =>
  item.kind === 3
    ? item.yearly
      ? '每年'
      : '不重复'
    : '每' +
      (item.interval > 1 ? item.interval : '') +
      item.period +
      (item.scheduled && item.date && item.period === '周'
        ? item.weekdays.length
          ? item.weekdays.map((n) => '一二三四五六日'[n - 1]).join('、')
          : week(item.original || item.date)
        : '')
export const progress = (item: Row) => item.total + ' / ' + item.goal + ' ' + item.unit
export const keyOf = (item: Row) => item.id + '-' + item.planId + '-' + item.anchor
export function forDay(item: Row, date: string): Row | null {
  if (!item.periods || item.kind === 0 || item.scheduled) return item
  const p = item.periods
    .slice()
    .reverse()
    .find((p) => p.effective_from && p.effective_from <= date)
  const range = p && period(p, date)
  if (!p || !range) return null
  const records = p.entries.filter((r) => r.anchor === range.anchor)
  const total = decimal(records.reduce((n, r) => n + hundredths(r.amount), 0n))
  return {
    ...item,
    ...range,
    planId: p.id,
    records,
    total,
    unit: p.unit!,
    goal: decimal(hundredths(p.target_amount!)),
    mode: p.completion_mode === 'binary' ? '直接完成' : p.completion_mode === 'count' ? '累计次数' : '累计数量',
    completed: Number(total) >= Number(p.target_amount) ? date : '',
  }
}
export const amountAt = (item: Row, date: string) =>
  decimal(item.records.filter((r) => r.date === date).reduce((n, r) => n + hundredths(r.amount), 0n))
