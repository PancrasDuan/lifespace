import { useState, useRef, useLayoutEffect, type ReactNode } from 'react'
import { group, type Data, type Summary } from './aggregate'
import { compact, color, duration, money, Meter, Tabs } from './display'

const metrics = ['Token', '费用', 'AI 工时'] as const
type Metric = (typeof metrics)[number]
type Day = Data['days'][number]
const value = (s: Summary & { hours?: number | null }, m: Metric) =>
  m === 'Token' ? s.total : m === '费用' ? (s.cost ?? 0) : (s.hours ?? 0)
const short = (d: Day) => d.date.slice(5).replace('-', '/')
const info = (d: Day) =>
  d.date +
  ' · ' +
  compact(d.total) +
  ' Token · ' +
  (d.rows.length ? money(d) : '—') +
  ' · ' +
  duration(d.hours) +
  ' AI 并发工时'
type Props = { data: Data; date: string; period: string; inspect: (date: string) => void; children: ReactNode }

export function Charts({ data, date, period, inspect, children }: Props) {
  const [metric, setMetric] = useState<Metric>('Token')
  const [stack, toggle] = useState(true)
  const { days, current, agents, weekdays, peak } = data
  const mode = current.mixed && metric === '费用' ? 'Token' : metric
  const max = days.reduce((peak, d) => Math.max(peak, value(d, mode)), 0)
  const weekMax = Math.max(...weekdays.map((n) => n ?? 0))
  const active = days.find((d) => d.date === date) ?? days.reduce((a, b) => (value(b, mode) > value(a, mode) ? b : a))
  const index = days.indexOf(active)
  const bars = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = bars.current!
    const bar = el.children[index] as HTMLElement
    if (bar.offsetLeft < el.scrollLeft || bar.offsetLeft + bar.offsetWidth > el.scrollLeft + el.clientWidth) {
      el.scrollLeft = bar.offsetLeft - el.clientWidth / 2
    }
  }, [index, days.length])
  const stacked = stack && mode !== 'AI 工时'
  return (
    <>
      <div className="pair">
        <section>
          <header>
            <div>
              <h2>多维趋势图</h2>
              {period}每日消耗与 Agent 构成
            </div>
            <button className="pill" disabled={mode === 'AI 工时'} aria-pressed={stacked} onClick={() => toggle(!stack)}>
              {stacked ? '● ' : ''}按 Agent 堆叠
            </button>
            <Tabs options={metrics} value={mode} select={setMetric} disable={current.mixed ? '费用' : undefined} />
          </header>
          <div className="summary" aria-live="polite">
            <b>{info(active)}</b>
            <div>
              {mode === 'AI 工时' ? '按设备/天汇总 · Token 前三' : 'Top 3'} ·{' '}
              {group(active.rows, (r) => r.client)
                .sort((a, b) => (mode === '费用' ? (b.cost ?? -1) - (a.cost ?? -1) : b.total - a.total))
                .slice(0, 3)
                .map((s) => s.name + ' (' + (mode === '费用' ? money(s) : compact(s.total)) + ')')
                .join(' · ') || '暂无记录'}
            </div>
          </div>
          <div className="plot">
            <div className="axis">
              {[1, 0.75, 0.5, 0.25, 0].map((n) => (
                <span key={n}>
                  {compact(max * n)}
                  {mode === 'AI 工时' ? 'h' : ''}
                </span>
              ))}
            </div>
            <div
              className="bars"
              ref={bars}
              data-long={days.length > 30}
              role="slider"
              tabIndex={0}
              aria-label="趋势查日"
              aria-valuemin={1}
              aria-valuemax={days.length}
              aria-valuenow={index + 1}
              aria-valuetext={info(active)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault()
                  inspect(days[Math.min(days.length - 1, Math.max(0, index + (e.key === 'ArrowLeft' ? -1 : 1)))].date)
                }
              }}
            >
              {days.map((d) => (
                <div
                  key={d.date}
                  className={active === d ? 'chosen' : ''}
                  onMouseEnter={() => inspect(d.date)}
                  onClick={() => inspect(d.date)}
                >
                  {(stacked
                    ? group(d.rows, (r) => r.client).map((s) => [value(s, mode), agents.findIndex((a) => a.name === s.name)])
                    : [[value(d, mode), 0]]
                  ).map(([n, i]) => (
                    <i key={i} style={{ height: (max ? (100 * n) / max : 0) + '%', background: color(i) }} />
                  ))}
                </div>
              ))}
            </div>
          </div>
          <header className="dates">
            <span>{short(days[0])}</span>
            <div className="step">
              <button disabled={!index} aria-label="前一天" onClick={() => inspect(days[index - 1].date)}>
                ‹
              </button>
              <b className="amber">{short(active)}</b>
              <button disabled={index === days.length - 1} aria-label="后一天" onClick={() => inspect(days[index + 1].date)}>
                ›
              </button>
            </div>
            <span>{short(days.at(-1)!)}</span>
          </header>
          {stacked && (
            <div className="legend">
              {agents.map((a, i) => (
                <span key={a.name}>
                  <i style={{ background: color(i) }} />
                  {a.name}
                </span>
              ))}
            </div>
          )}
        </section>
        <section className="rhythm">
          <header>
            <h2>使用节律与并发工时</h2>
            {period}
          </header>
          <div className="facts">
            <div>
              活跃天数
              <b>
                {current.days}/{days.length} 天
              </b>
            </div>
            <div>
              最长连续活跃<b>{data.longest} 天</b>
            </div>
            <div>
              最高并发<b>{data.concurrency ?? '—'} 会话</b>
            </div>
            <div>
              最长单次会话<b>{duration(data.session === null ? null : data.session / 3600000)}</b>
            </div>
          </div>
          <div>并发峰值与最长会话取设备最新上报。</div>
          <div className="rhythmCharts">
            <div>
              周一～周日 活跃节律
              <div className="week">
                {weekdays.map((n, i) => (
                  <div key={i} title={duration(n)}>
                    <i style={{ height: (80 * (n ?? 0)) / (weekMax || 1) + '%', background: color(i < 5 ? 0 : 2) }} />
                    {n === null && <span>—</span>}
                    {'一二三四五六日'[i]}
                  </div>
                ))}
              </div>
            </div>
            <div>
              Top 3 高能并发日
              {peak.length ? (
                peak.map((d) => (
                  <div key={d.date}>
                    <header>
                      {short(d)}
                      <b>{duration(d.hours)}</b>
                    </header>
                    <Meter value={d.hours!} max={peak[0].hours!} />
                  </div>
                ))
              ) : (
                <p>暂无工时</p>
              )}
            </div>
          </div>
        </section>
      </div>
      {children}
      <Calendar data={data} inspect={inspect} selected={active.date} />
    </>
  )
}
function Calendar({ data, inspect, selected }: { data: Data; inspect: Props['inspect']; selected: string }) {
  const [metric, setMetric] = useState<Metric>('Token')
  const ref = useRef<HTMLDivElement>(null)
  const { calendar } = data
  const currencies = new Set(calendar.flatMap((d) => d.rows.filter((r) => r.priced).map((r) => r.currency)))
  const mode = metric === '费用' && currencies.size > 1 ? 'Token' : metric
  const max = Math.max(...calendar.map((d) => value(d, mode)))
  const pad = (new Date(calendar[0].date).getUTCDay() + 6) % 7
  useLayoutEffect(() => {
    const el = ref.current!
    el.scrollLeft = el.scrollWidth
  }, [])
  const selectedIndex = calendar.findIndex((d) => d.date === selected)
  return (
    <section>
      <header>
        <h2>使用日历 · {data.today.slice(0, 4)} 全年</h2>
        <span className="wide">全年累计活跃 {calendar.filter((d) => d.rows.length).length} 天</span>
        <Tabs options={metrics} value={mode} select={setMetric} disable={currencies.size > 1 ? '费用' : undefined} />
        <div className="scale">
          少
          {[0, 1, 2, 3, 4].map((i) => (
            <i key={i} className={'heat' + i} />
          ))}
          多
        </div>
      </header>
      {currencies.size > 1 && <p>全年含多币种，费用不可合并。</p>}
      <div className="scroll" ref={ref}>
        <div className="calendar">
          {calendar.map((d, i) => {
            const v = value(d, mode)
            const pos = pad + i
            return (
              <button
                key={d.date}
                className={'heat' + (v ? Math.ceil((4 * v) / max) : 0)}
                style={
                  {
                    '--weekday': pos % 7,
                    gridColumn: 1 + Math.floor(pos / 7),
                    gridRow: 1 + (pos % 7),
                  } as React.CSSProperties
                }
                data-month={d.date.endsWith('-01') ? Number(d.date.slice(5, 7)) + '月' : undefined}
                title={info(d)}
                aria-label={info(d)}
                aria-pressed={selected === d.date}
                tabIndex={i === (selectedIndex < 0 ? calendar.length - 1 : selectedIndex) ? 0 : -1}
                onClick={() => inspect(d.date)}
                onKeyDown={(e) => {
                  const step = ({ ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 } as Record<string, number>)[e.key]
                  if (step) {
                    e.preventDefault()
                    const next = calendar[i + step]
                    if (next) {
                      inspect(next.date)
                      ref.current!.querySelectorAll('button')[i + step].focus()
                    }
                  }
                }}
              />
            )
          })}
        </div>
      </div>
      {selectedIndex >= 0 && <div>{info(calendar[selectedIndex])}</div>}
    </section>
  )
}
