import type { Summary } from './aggregate'
const number = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 4 })
export const compact = (n: number) => number.format(n)
export const pct = (n: number, d: number) => (!d ? '—' : n > 0 && n / d < 0.001 ? '<0.1%' : ((n * 100) / d).toFixed(1) + '%')
export const duration = (n: number | null) => (n === null ? '—' : n.toFixed(1) + 'h')
export const money = (s: Summary, n = s.cost) =>
  s.mixed
    ? '多币种'
    : n === null
      ? '未计价'
      : (n > 0 && n < 0.01 ? '<' : '') +
        (s.currency === 'USD' ? '$' : s.currency + ' ') +
        (n > 0 && n < 0.01 ? 0.01 : n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const color = (i: number) => 'var(--token-' + (i % 6) + ')'
export function Bar({ values, colors }: { values: number[]; colors?: number[] }) {
  return (
    <div className="track" aria-hidden>
      {values.map((v, i) => (
        <i key={i} style={{ flexGrow: v, background: color(colors?.[i] ?? i) }} />
      ))}
    </div>
  )
}
export function Meter({ value, max, index = 0 }: { value: number; max: number; index?: number }) {
  return (
    <div className="track" aria-hidden>
      <i style={{ width: (max ? (100 * value) / max : 0) + '%', background: color(index) }} />
    </div>
  )
}
export function Tabs<T extends string>({
  options,
  value,
  select,
  disable,
}: {
  options: readonly T[]
  value: T
  select: (v: T) => void
  disable?: T
}) {
  return (
    <div className="tabs">
      {options.map((o) => (
        <button key={o} disabled={o === disable} aria-pressed={value === o} onClick={() => select(o)}>
          {o}
        </button>
      ))}
    </div>
  )
}
