import { Temporal } from '@js-temporal/polyfill'

export type Rule = {
  id: string
  effective_from: string | null
  start_on: string | null
  start_time: string | null
  month_day: string | null
  date_purpose: 'birthday' | 'anniversary' | 'plain' | null
  frequency: 'day' | 'week' | 'month' | 'year' | null
  interval_count: number | null
  weekdays: number[] | null
  repeat_basis: 'scheduled' | 'completion' | null
  advance_mode: 'time' | 'execution' | null
  ends_on: string | null
  completion_mode: 'binary' | 'amount' | 'count' | 'none'
  target_amount: string | null
  unit: string | null
}
const date = Temporal.PlainDate.from
export const addDays = (value: string, n: number) => date(value).add({ days: n }).toString()
export function anniversary(start: string, today: string) {
  const origin = date(start.startsWith('--') ? '2000' + start.slice(1) : start)
  const year = date(today).year
  if (!start.startsWith('--') && origin.year > year) return start
  const candidate = origin.with({ year }).toString()
  return candidate >= today ? candidate : origin.with({ year: year + 1 }).toString()
}
export function period(rule: Rule, on: string) {
  const from = rule.effective_from!
  if (on < from || (rule.ends_on && on > rule.ends_on)) return null
  const base = date(from),
    d = date(on),
    size = rule.interval_count!
  let start, end
  if (rule.frequency === 'day' || rule.frequency === 'week') {
    const width = size * (rule.frequency === 'day' ? 1 : 7)
    const first = rule.frequency === 'day' ? base : base.subtract({ days: base.dayOfWeek - 1 })
    start = first.add({ days: Math.floor(first.until(d).days / width) * width })
    end = start.add({ days: width })
  } else {
    const width = size * (rule.frequency === 'year' ? 12 : 1)
    const month = rule.frequency === 'year' ? 1 : size % 3 === 0 ? base.month - ((base.month - 1) % 3) : base.month
    const first = base.with({ month, day: 1 })
    const diff = (d.year - first.year) * 12 + d.month - first.month
    start = first.add({ months: Math.floor(diff / width) * width })
    end = start.add({ months: width })
  }
  if (rule.ends_on && Temporal.PlainDate.compare(end, rule.ends_on) > 0) end = date(rule.ends_on).add({ days: 1 })
  return { anchor: Temporal.PlainDate.compare(start, base) < 0 ? from : start.toString(), end: end.toString() }
}

// Find a candidate strictly after the anchor, always from the original base so Jan 31 survives February.
export function nextAnchor(rule: Rule, anchor: string, completed: string, changed = false) {
  const basis = rule.repeat_basis === 'completion' ? completed : changed ? anchor : rule.start_on!
  const base = date(basis),
    d = date(anchor),
    step = rule.interval_count!
  let candidate
  if (rule.frequency === 'week' && rule.weekdays?.length) {
    const first = base.subtract({ days: base.dayOfWeek - 1 })
    const n = Math.max(0, Math.floor(first.until(d).days / (step * 7)))
    const monday = first.add({ weeks: n * step })
    candidate =
      rule.weekdays.map((i) => monday.add({ days: i - 1 })).find((v) => Temporal.PlainDate.compare(v, d) > 0) ??
      monday.add({ weeks: step, days: rule.weekdays[0] - 1 })
  } else if (rule.frequency === 'day' || rule.frequency === 'week') {
    const days = step * (rule.frequency === 'day' ? 1 : 7)
    candidate = base.add({ days: days * Math.max(1, Math.floor(base.until(d).days / days) + 1) })
  } else {
    const months = step * (rule.frequency === 'year' ? 12 : 1)
    const diff = (d.year - base.year) * 12 + d.month - base.month
    let n = Math.max(1, Math.floor(diff / months))
    candidate = base.add({ months: n * months })
    if (Temporal.PlainDate.compare(candidate, d) <= 0) candidate = base.add({ months: ++n * months })
  }
  return candidate.year > 9999 ? null : candidate.toString()
}
export function hundredths(value: string) {
  const [whole, part = ''] = value.split('.')
  return BigInt(whole) * 100n + BigInt(part.padEnd(2, '0'))
}
export function decimal(n: bigint) {
  return (
    String(n / 100n) +
    (n % 100n
      ? '.' +
        String(n % 100n)
          .padStart(2, '0')
          .replace(/0$/, '')
      : '')
  )
}
