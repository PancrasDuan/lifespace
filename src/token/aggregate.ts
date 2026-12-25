import type { z } from 'zod'
import type { dashboardSchema } from '../../worker/token-usage'

export type Raw = z.infer<typeof dashboardSchema>
export const periods = ['今天', '近 7 天', '近 30 天', '近 90 天', '今年', '全部'] as const
export type Period = (typeof periods)[number]
export const dimensions = { device_id: '设备', client: 'Agent', modelId: '模型', providerId: '提供方' }
export type Dimension = keyof typeof dimensions
export type Filters = Partial<Record<Dimension, string>>
export const buckets = {
  cacheRead: '缓存读取',
  input: '全新输入',
  output: '常规输出',
  reasoning: '深度推理',
  cacheWrite: '缓存写入',
}
export const keys = Object.keys(buckets) as (keyof typeof buckets)[]
export const deviceName = (d: Raw['devices'][number]) => d.device_name?.trim() || d.device_id.slice(0, 8)
const day = 86400000
export const offset = (date: string, n: number) => new Date(Date.parse(date) + n * day).toISOString().slice(0, 10)
export function flatten(raw: Raw) {
  return raw.dailyClients.flatMap(({ device_id, date, client, models }) =>
    models.map((model) => {
      const source = model.costProvenance
      const kind = source && typeof source === 'object' && 'kind' in source ? source.kind : source
      const currency =
        model.currency ?? (source && typeof source === 'object' && 'currency' in source ? source.currency : 'USD')
      return {
        ...model,
        device_id,
        date,
        client,
        providerId: model.providerId?.trim() || '未知提供方',
        currency: typeof currency === 'string' && currency.trim() ? currency.trim().toUpperCase() : '未知币种',
        priced: kind === 'estimated' || kind === 'providerReported',
        total: keys.reduce((n, k) => n + model.tokens[k], 0),
      }
    }),
  )
}
export type Row = ReturnType<typeof flatten>[number]
export function summary(rows: Row[]) {
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }
  let total = 0,
    messages = 0,
    rounds = 0,
    priced = 0,
    cost = 0
  const currencies = new Set<string>()
  for (const row of rows) {
    for (const k of keys) tokens[k] += row.tokens[k]
    total += row.total
    if (row.messages) {
      messages += row.messages
      rounds += row.total
    }
    if (row.priced) {
      currencies.add(row.currency)
      priced += row.total
      if (currencies.size === 1) cost += row.cost
    }
  }
  const currency = currencies.size === 1 ? [...currencies][0] : undefined
  return {
    rows,
    total,
    tokens,
    messages,
    average: messages ? rounds / messages : null,
    priced,
    currency,
    mixed: currencies.size > 1,
    cost: currency ? cost : null,
    unit: currency && priced ? (cost * 1e6) / priced : null,
    days: new Set(rows.map((r) => r.date)).size,
  }
}
export type Summary = ReturnType<typeof summary>
export function group(rows: Row[], key: (r: Row) => string) {
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const name = key(row)
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name)!.push(row)
  }
  return Array.from(groups, ([name, items]) => ({ name, ...summary(items) })).sort((a, b) => b.total - a.total)
}
export function aggregate(raw: Raw, period: Period, filters: Filters) {
  const today = new Date(Date.parse(raw.serverTime) + 8 * 3600000).toISOString().slice(0, 10)
  const year = today.slice(0, 4) + '-01-01'
  const all = flatten(raw)
  const rows = all.filter((r) => Object.entries(filters).every(([k, v]) => !v || r[k as Dimension] === v))
  const devices = raw.devices.filter((d) => !filters.device_id || d.device_id === filters.device_id)
  const hours = new Map<string, number>()
  for (const a of raw.dailyActivity) {
    if (a.active_time_ms !== null && (!filters.device_id || a.device_id === filters.device_id))
      hours.set(a.date, (hours.get(a.date) ?? 0) + a.active_time_ms / 3600000)
  }
  const first = [today, ...rows.map((r) => r.date), ...hours.keys()].reduce((a, b) => (a < b ? a : b))
  const start =
    period === '全部' ? first : period === '今年' ? year : offset(today, 1 - [1, 7, 30, 90][periods.indexOf(period)])
  const length = 1 + (Date.parse(today) - Date.parse(start)) / day
  const previous = period === '全部' ? start : offset(start, -length)
  // Keep each active option available when a period change leaves no matches.
  const options = new Map<Dimension, Set<string>>()
  for (const key of Object.keys(dimensions) as Dimension[]) {
    const values = new Set<string>()
    if (filters[key]) values.add(filters[key])
    for (const r of all) {
      if (r.date < start || r.date > today) continue
      if (Object.entries(filters).every(([k, v]) => key === k || !v || r[k as Dimension] === v)) values.add(r[key])
    }
    options.set(key, values)
  }
  const byDate = new Map(group(rows, (r) => r.date).map((s) => [s.name, s]))
  const daily = (date: string) => ({ date, ...(byDate.get(date) ?? summary([])), hours: hours.get(date) ?? null })
  const calendar = Array.from({ length: (Date.parse(offset(today, 1)) - Date.parse(year)) / day }, (_, i) =>
    daily(offset(year, i)),
  )
  const days = Array.from({ length }, (_, i) => daily(offset(start, i)))
  const current = summary(rows.filter((r) => r.date >= start && r.date <= today))
  const prior = period === '全部' ? null : summary(rows.filter((r) => r.date >= previous && r.date < start))
  const weekdays = Array<number | null>(7).fill(null)
  let streak = 0,
    longest = 0,
    work: number | null = null
  for (const d of days) {
    streak = d.rows.length ? streak + 1 : 0
    longest = Math.max(streak, longest)
    if (d.hours !== null) {
      work = (work ?? 0) + d.hours
      const weekday = (new Date(d.date).getUTCDay() + 6) % 7
      weekdays[weekday] = (weekdays[weekday] ?? 0) + d.hours
    }
  }
  const peak = [...days]
    .filter((d) => d.hours !== null)
    .sort((a, b) => b.hours! - a.hours!)
    .slice(0, 3)
  const metrics = devices.map((d) => d.last_time_metrics)
  const maximum = (xs: (number | undefined)[]) =>
    xs.every((n) => n === undefined) ? null : Math.max(...xs.map((n) => n ?? 0))
  return {
    all,
    options,
    devices,
    today,
    calendar,
    days,
    current,
    prior,
    weekdays,
    longest,
    work,
    peak,
    concurrency: maximum(metrics.map((m) => m?.maxConcurrentSessions)),
    session: maximum(metrics.map((m) => m?.longestContinuousMs)),
    agents: group(current.rows, (r) => r.client),
    models: group(current.rows, (r) => r.modelId),
    providers: group(current.rows, (r) => r.providerId),
  }
}
export type Data = ReturnType<typeof aggregate>
