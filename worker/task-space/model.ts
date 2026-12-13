import { z } from 'zod'
import { ApiError } from '../upstream'
import { addDays, anniversary, decimal, hundredths, nextAnchor, period, type Rule } from '../../src/shared/task-calendar'
import { Temporal } from '@js-temporal/polyfill'

type Entry = { id: string; date: string; amount: string; recorded: string }
type Occurrence = {
  id: string
  has_activity: boolean
  anchor_on: string | null
  scheduled_on: string | null
  scheduled_time: string | null
  period_end: string | null
  skipped_at: string | null
  records: Entry[]
}
type Plan = Rule & { occurrences: Occurrence[] }
type Task = {
  id: string
  title: string
  kind: 'task' | 'habit' | 'date'
  description: string
  group_id: string | null
  tags: string[]
  priority: number
  pinned: boolean
  status: string
  plans: Plan[]
}
type Label = { id: string; name: string; name_key: string; color: string | null }
export type Snapshot = {
  version: string
  planningDate: string
  tasks: Task[]
  groups: Label[]
  tags: Label[]
  receipt?: { digest: string; result: object }
}
function invalid(message = '请核对输入内容'): never {
  throw new ApiError('INVALID_INPUT', message, 400)
}
function missing(): never {
  throw new ApiError('NOT_FOUND', '事项不存在', 404)
}
function successor(): never {
  throw new ApiError('SUCCESSOR_EXISTS', '后续已有记录或规则，不能改变之前的结算', 409)
}
const uuid = () => crypto.randomUUID()
const day = z.iso.date().refine((v) => !v.startsWith('0000'))
const clock = z.union([z.literal(''), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)])
const amount = z
  .string()
  .regex(/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/)
  .refine((v) => Number(v) > 0)
const name = z.string().trim().min(1).max(60)
const label = (name: string) => ({ name, key: name.normalize('NFC').toLowerCase() })
const form = z.strictObject({
  title: z.string().trim().min(1).max(200),
  note: z.string().max(4000).default(''),
  priority: z.int().min(0).max(3).default(0),
  pinned: z.boolean().default(false),
  group: z.union([name, z.literal('')]).default(''),
  tags: z.array(name).max(50).default([]),
  kind: z.int().min(0).max(3).default(0),
  date: z.union([day, z.literal(''), z.string().regex(/^--\d\d-\d\d$/)]).default(''),
  time: clock.default(''),
  use: z.enum(['生日', '纪念日', '普通日期']).default('普通日期'),
  yearly: z.boolean().default(false),
  scheduled: z.boolean().default(false),
  basis: z.enum(['计划日期', '完成日期']).default('计划日期'),
  mode: z.enum(['直接完成', '累计次数', '累计数量']).default('直接完成'),
  goal: amount.default('1'),
  unit: z.string().trim().min(1).max(20).default('次'),
  period: z.enum(['天', '周', '月', '季度', '年']).default('天'),
  interval: z.int().min(1).max(999).default(1),
  weekdays: z.array(z.int().min(1).max(7)).max(7).default([]),
  endsOn: z.union([day, z.literal('')]).default(''),
})
type Form = z.infer<typeof form>
function makeRule(f: Form, today: string): Rule {
  const recurring = f.kind === 1 || f.kind === 2,
    special = f.kind === 3,
    unknown = f.date.startsWith('--')
  if (f.kind !== 0 && !f.date) invalid('请选择日期')
  if (unknown && (!special || f.use !== '生日' || !day.safeParse('2000' + f.date.slice(1)).success)) invalid('请核对生日月日')
  if ((f.scheduled && f.kind !== 1) || (f.time && (!f.date || (f.kind !== 0 && !f.scheduled)))) invalid('请核对时间')
  if (f.endsOn && (!recurring || f.endsOn < f.date)) invalid('截止日不能早于开始日')
  if (f.weekdays.length && (!f.scheduled || f.period !== '周' || f.basis !== '计划日期'))
    invalid('指定星期仅适用于按计划日期的周重复')
  if (f.mode === '累计次数' && !Number.isInteger(Number(f.goal))) invalid('次数必须是整数')
  const yearly = special && (f.use !== '普通日期' || f.yearly)
  const mode = special ? 'none' : f.mode === '直接完成' ? 'binary' : f.mode === '累计次数' ? 'count' : 'amount'
  return {
    id: uuid(),
    effective_from: recurring ? f.date : today,
    start_on: unknown ? null : f.date || null,
    start_time: f.time || null,
    month_day: unknown ? f.date.slice(2) : null,
    date_purpose: special ? (f.use === '生日' ? 'birthday' : f.use === '纪念日' ? 'anniversary' : 'plain') : null,
    frequency: recurring
      ? ({ 天: 'day', 周: 'week', 月: 'month', 季度: 'month', 年: 'year' } as const)[f.period]
      : yearly
        ? 'year'
        : null,
    interval_count: recurring ? f.interval * (f.period === '季度' ? 3 : 1) : yearly ? 1 : null,
    weekdays: f.weekdays.length ? [...new Set(f.weekdays)].sort() : null,
    repeat_basis: f.scheduled && f.basis === '完成日期' ? 'completion' : recurring ? 'scheduled' : null,
    advance_mode: recurring ? (f.scheduled ? 'execution' : 'time') : null,
    ends_on: f.endsOn || null,
    completion_mode: mode,
    target_amount: special ? null : mode === 'binary' ? '1' : decimal(hundredths(f.goal)),
    unit: special ? null : mode === 'binary' ? '次' : f.unit,
  }
}
function ruleFields(p: Rule) {
  const quarterly = p.frequency === 'month' && p.interval_count! % 3 === 0
  return {
    mode: p.completion_mode === 'count' ? '累计次数' : p.completion_mode === 'amount' ? '累计数量' : '直接完成',
    goal: decimal(hundredths(p.target_amount ?? '1')),
    unit: p.unit ?? '次',
    scheduled: p.advance_mode === 'execution',
    basis: p.repeat_basis === 'completion' ? '完成日期' : '计划日期',
    period: quarterly ? '季度' : { day: '天', week: '周', month: '月', year: '年' }[p.frequency ?? 'day'],
    interval: (p.interval_count ?? 1) / (quarterly ? 3 : 1),
    endsOn: p.ends_on ?? '',
    weekdays: p.weekdays ?? [],
    time: p.start_time?.slice(0, 5) ?? '',
  }
}
function progress(p: Rule, records: Pick<Entry, 'amount' | 'date'>[]) {
  let sum = 0n,
    completed = ''
  const goal = hundredths(p.target_amount ?? '1')
  for (const r of records) {
    sum += hundredths(r.amount)
    if (!completed && sum >= goal) completed = r.date
  }
  return { total: decimal(sum), completed }
}
function occurrence(p: Plan, anchor: string | null) {
  return p.occurrences.find((o) => o.anchor_on === anchor)
}
function execution(p: Plan) {
  const last = p.occurrences
    .slice()
    .reverse()
    .find((o) => o.skipped_at || progress(p, o.records).completed)
  if (!last) {
    const start = p.start_on!
    if (!p.weekdays?.length || p.weekdays.includes(Temporal.PlainDate.from(start).dayOfWeek)) return start
    return nextAnchor(p, start, start)
  }
  const settled = last.skipped_at
    ? Temporal.Instant.from(last.skipped_at).toZonedDateTimeISO('Asia/Shanghai').toPlainDate().toString()
    : progress(p, last.records).completed
  return nextAnchor(p, last.anchor_on!, settled)
}
function current(t: Task, on: string) {
  const first = t.plans[0]
  const p =
    first.advance_mode === 'execution'
      ? t.plans
          .slice()
          .reverse()
          .find((p) => p.effective_from)!
      : first.advance_mode === 'time'
        ? (t.plans
            .slice()
            .reverse()
            .find((p) => p.effective_from! <= on) ?? first)
        : first
  const next = t.plans[t.plans.indexOf(p) + 1]
  const bucket = p.advance_mode === 'time' ? period(p, on) : null
  const anchor = p.advance_mode === 'execution' ? execution(p) : (bucket?.anchor ?? null)
  const ended =
    !!p.advance_mode &&
    (p.advance_mode === 'execution' ? !anchor || (!!p.ends_on && anchor > p.ends_on) : !!p.ends_on && on > p.ends_on)
  return { p, anchor, next, end: bucket?.end, ended }
}
function row(s: Snapshot, t: Task, p: Plan, anchor: string | null, end?: string) {
  const o = occurrence(p, anchor)
  const records = o?.records ?? []
  const kind = t.kind === 'date' ? 3 : t.kind === 'habit' ? 2 : p.advance_mode ? 1 : 0
  const original = p.month_day ? '--' + p.month_day : (p.start_on ?? '')
  const date =
    o && p.advance_mode !== 'time' ? (o.scheduled_on ?? '') : p.advance_mode === 'execution' ? (anchor ?? '') : original
  return {
    id: t.id,
    title: t.title,
    note: t.description,
    kind,
    state: t.status,
    pinned: t.pinned,
    priority: t.priority,
    group: s.groups.find((g) => g.id === t.group_id)?.name ?? '',
    tags: t.tags.map((id) => s.tags.find((tag) => tag.id === id)!.name),
    planId: p.id,
    anchor,
    occurrenceId: o?.id ?? null,
    original,
    originalTime: p.start_time?.slice(0, 5) ?? '',
    date,
    ...ruleFields(p),
    end: end ?? o?.period_end ?? null,
    time: o ? (o.scheduled_time?.slice(0, 5) ?? '') : (p.start_time?.slice(0, 5) ?? ''),
    use: p.date_purpose === 'birthday' ? '生日' : p.date_purpose === 'anniversary' ? '纪念日' : '普通日期',
    yearly: kind === 3 && !!p.frequency,
    unknown: !!p.month_day,
    ...progress(p, records),
    records,
  }
}
export function project(s: Snapshot) {
  const { version, planningDate: today, groups, tags } = s
  const history: ReturnType<typeof row>[] = []
  const upcoming: (ReturnType<typeof row> & { preview: boolean; on: string })[] = []
  const limit = addDays(today, 7)
  const items = s.tasks.map((t) => {
    const { p, anchor, end, next, ended } = current(t, today)
    const item = row(s, t, p, anchor, end)
    const periods = t.plans.map((plan) => {
      const { occurrences, ...rule } = plan
      for (const o of occurrences)
        if (!o.skipped_at && progress(rule, o.records).completed) history.push(row(s, t, plan, o.anchor_on))
      return {
        ...rule,
        hasOccurrence: !!occurrences.length,
        entries: occurrences.flatMap((o) => o.records.map((r) => ({ ...r, anchor: o.anchor_on }))),
      }
    })
    if (!ended && t.status === 'active' && p.advance_mode !== 'time' && !item.completed) {
      const on = item.yearly ? anniversary(item.date, today) : item.date
      if (on > today && on <= limit) upcoming.push({ ...item, on, preview: false })
      // A pending execution rule starts only once this occurrence settles.
      if (anchor && p.advance_mode === 'execution' && (next ?? p).repeat_basis === 'scheduled') {
        const first = next ? nextAnchor(next, anchor, anchor, true) : anchor
        if (first) {
          const preview = next ? { ...next, start_on: first } : p
          let cursor = first > today && next ? first : nextAnchor(preview, anchor < today ? today : anchor, today)
          while (cursor && cursor <= limit && (!preview.ends_on || cursor <= preview.ends_on)) {
            upcoming.push({ ...row(s, t, preview, cursor), on: cursor, preview: true })
            cursor = nextAnchor(preview, cursor, cursor)
          }
        }
      }
    }
    return { ...item, periods, ended, pending: next ? ruleFields(next) : undefined }
  })
  history.sort((a, b) => b.completed.localeCompare(a.completed))
  return { version, planningDate: today, groups, tags, items, history, upcoming }
}

function arrangement(p: Plan, anchor: string | null, end?: string) {
  const o = occurrence(p, anchor)
  return {
    planId: p.id,
    anchor,
    occurrenceId: o?.id ?? uuid(),
    date: o ? o.scheduled_on : p.advance_mode ? anchor : p.start_on,
    time: o ? o.scheduled_time : p.start_time,
    start: end ? anchor : null,
    end: end ?? null,
  }
}
function save(s: Snapshot, t: Task | undefined, f: Form) {
  const rule = makeRule(f, s.planningDate)
  const kind = f.kind === 2 ? 'habit' : f.kind === 3 ? 'date' : 'task'
  const names = f.tags.map(label)
  const tags = names.filter((v, i) => names.findIndex((n) => n.key === v.key) === i)
  const data = {
    taskId: t?.id ?? uuid(),
    kind,
    title: f.title,
    note: f.note,
    pinned: f.pinned,
    priority: f.priority,
    group: f.group ? label(f.group) : null,
    tags,
  }
  if (!t) return { ...data, plan: rule }
  const { p, next, anchor, end, ended } = current(t, s.planningDate)
  if (t.kind !== kind || rule.advance_mode !== p.advance_mode) invalid('如需更换执行方式，请复制新建')
  if (!p.advance_mode) {
    if (t.kind === 'date') return { ...data, plan: { ...rule, id: p.id, effective_from: p.effective_from } }
    const old = occurrence(p, null)
    if (
      old?.has_activity &&
      (p.completion_mode !== rule.completion_mode ||
        p.unit !== rule.unit ||
        hundredths(p.target_amount!) !== hundredths(rule.target_amount!))
    )
      invalid('已有行动，请复制新建后更换完成要求')
    const plan = { ...rule, id: p.id, effective_from: p.effective_from, start_on: p.start_on, start_time: p.start_time }
    const schedule = arrangement(p, null)
    if (schedule.date === rule.start_on && (schedule.time?.slice(0, 5) ?? null) === rule.start_time) return { ...data, plan }
    return { ...data, plan, ...schedule, date: rule.start_on, time: rule.start_time }
  }
  if (t.plans.length === 1 && p.start_on! > s.planningDate && !p.occurrences.length)
    return { ...data, plan: { ...rule, id: p.id } }
  if (f.date !== p.start_on) invalid('开始日期已固定，请使用仅本次改期')
  const equal = (a: Rule, b: Rule) => JSON.stringify(ruleFields(a)) === JSON.stringify(ruleFields(b))
  if (equal(rule, next ?? p)) return data
  if (ended) invalid('计划已结束，请复制新建')
  if (next && equal(rule, p)) return { ...data, removePlan: next.id }
  const from = end ?? null
  if (rule.ends_on && rule.ends_on < (from ?? anchor!)) invalid('截止日早于下期，请使用停止重复')
  if (!from && rule.ends_on && nextAnchor(rule, anchor!, s.planningDate, true)! > rule.ends_on)
    invalid('截止日前没有下一次，请使用停止重复')
  return { ...data, plan: { ...rule, id: next?.id ?? rule.id, effective_from: from, start_on: from ?? p.start_on } }
}

function settle(t: Task, p: Plan, anchor: string, before: string, after: string) {
  if (p.advance_mode !== 'execution' || before === after) return {}
  const next = t.plans[t.plans.indexOf(p) + 1]
  const later = p.occurrences.some((o) => o.anchor_on! > anchor)
  const rule = later ? p : (next ?? p)
  const candidate = after ? nextAnchor(rule, anchor, after, rule !== p) : null
  if (before && after && candidate === nextAnchor(rule, anchor, before, rule !== p)) return {}
  if (before && (later || (next && (next.occurrences.length || t.plans.at(-1) !== next || !next.effective_from)))) successor()
  if (!next) return {}
  if (after && (!candidate || (next.ends_on && candidate > next.ends_on))) invalid('下次日期超过新规则截止日，请先调整规则')
  const { occurrences, ...plan } = next
  return { plan: { ...plan, start_on: candidate ?? p.start_on, effective_from: candidate } }
}
const idInput = z.strictObject({ taskId: z.uuid() })
const target = idInput.extend({ planId: z.uuid(), anchor: day.nullable() })
const orgInput = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('delete'), id: z.uuid() }),
  z.strictObject({ operation: z.literal('save'), id: z.uuid().optional(), name, color: z.enum(['0', '1', '2', '3', '4']) }),
])
export function decide(s: Snapshot, action: string, input: Record<string, unknown>) {
  const today = s.planningDate
  const result = (data: object, dependsOnDay = false) => ({ data, dependsOnDay })
  if (action === 'tag' || action === 'group') {
    const values = action === 'tag' ? s.tags : s.groups
    const v = orgInput.safeParse(input).data ?? invalid()
    if (v.id && !values.some((g) => g.id === v.id)) missing()
    const orgId = v.id ?? uuid()
    if (v.operation === 'delete') return result({ operation: v.operation, orgId })
    const { key } = label(v.name)
    if (values.some((g) => g.id !== v.id && g.name_key === key)) invalid('名称已存在')
    return result({ orgId, ...v, key })
  }
  if (action === 'create') {
    const f = form.safeParse(input).data ?? invalid()
    return result(save(s, undefined, f), f.kind === 1 || f.kind === 2)
  }
  const t = s.tasks.find((t) => t.id === input.taskId) ?? missing()
  const taskId = t.id
  const c = current(t, today)
  if (action === 'edit') {
    const v = form.extend({ taskId: z.uuid() }).safeParse(input).data ?? invalid()
    return result(save(s, t, v), !!c.p.advance_mode)
  }
  if (['pin', 'abandon', 'archive', 'restore', 'delete', 'stop'].includes(action)) {
    if (!idInput.safeParse(input).success) invalid()
    if (action === 'delete') return result({ taskId })
    if (action === 'pin') return result({ taskId, pinned: !t.pinned })
    if (action === 'restore' && t.status !== 'active') return result({ taskId, status: 'active' })
    if (t.status !== 'active') invalid()
    if (action === 'abandon' && t.kind === 'task') return result({ taskId, status: 'abandoned' })
    if (action === 'archive' && t.kind !== 'task') return result({ taskId, status: 'archived' })
    if (action === 'stop' && c.p.advance_mode && !c.ended && c.anchor) {
      const { occurrences, ...plan } = c.p
      return result({ taskId, removePlan: c.next?.id, plan: { ...plan, ends_on: c.end ? addDays(c.end, -1) : c.anchor } }, true)
    }
    invalid()
  }
  if (t.status !== 'active' || t.kind === 'date') invalid('当前事项不能记录行动')
  if (action === 'revoke') {
    const { activityId } = idInput.extend({ activityId: z.uuid() }).safeParse(input).data ?? invalid()
    for (const p of t.plans)
      for (const o of p.occurrences) {
        const rest = o.records.filter((r) => r.id !== activityId)
        if (rest.length !== o.records.length)
          return result({
            taskId,
            activityId,
            ...settle(t, p, o.anchor_on!, progress(p, o.records).completed, progress(p, rest).completed),
          })
      }
    missing()
  }
  if (action === 'skip' || action === 'reschedule') {
    const v =
      (action === 'skip' ? target : target.extend({ date: z.union([day, z.literal('')]), time: clock })).safeParse(input).data ??
      invalid()
    const { p, anchor, ended } = c
    if (
      ended ||
      p.advance_mode === 'time' ||
      v.planId !== p.id ||
      v.anchor !== anchor ||
      progress(p, occurrence(p, anchor)?.records ?? []).completed
    )
      invalid()
    const data = { taskId, ...arrangement(p, anchor) }
    if (action === 'skip') {
      if (!anchor) invalid()
      return result({ ...data, ...settle(t, p, anchor, '', today) }, true)
    }
    const { date, time } = input as { date: string; time: string }
    if (!date && (anchor || time)) invalid('请选择日期')
    return result({ ...data, date: date || null, time: time || null })
  }
  if (action !== 'record') missing()
  const v =
    target.extend({ occurredOn: day, amount: amount.optional(), unit: z.string().optional() }).safeParse(input).data ?? invalid()
  if (v.occurredOn > today) invalid('不能记录未来行动')
  const active = current(t, v.occurredOn)
  const p = t.plans.find((plan) => plan.id === v.planId) ?? missing()
  const o = occurrence(p, v.anchor)
  // An extra increment on a completed execution belongs to that exact occurrence.
  const extra = p.advance_mode === 'execution' && o && progress(p, o.records).completed
  const { anchor, end, ended } = extra ? { anchor: v.anchor, end: undefined, ended: false } : active
  if (p.advance_mode === 'time' && !end) invalid('行动日期不在计划内')
  if ((!extra && p !== active.p) || ended || v.anchor !== anchor || o?.skipped_at) invalid('请重新核对所属计划和周期')
  const records = o?.records ?? []
  const before = progress(p, records).completed
  if (p.completion_mode === 'binary' && before) invalid('本次已完成')
  if (p.completion_mode === 'amount' ? !v.amount || v.unit !== p.unit : v.amount !== undefined || v.unit !== undefined)
    invalid('请核对数量和单位')
  const value = v.amount ?? '1'
  const entry = { date: v.occurredOn, amount: value }
  const after = progress(
    p,
    [...records, entry].sort((a, b) => a.date.localeCompare(b.date)),
  ).completed
  return result(
    {
      taskId,
      ...arrangement(p, anchor, end),
      activityId: uuid(),
      amount: value,
      occurredOn: v.occurredOn,
      ...settle(t, p, anchor!, before, after),
    },
    true,
  )
}
