import { useMemo, useState } from 'react'
import {
  aggregate,
  dimensions,
  deviceName,
  periods,
  buckets,
  keys,
  group,
  type Dimension,
  type Filters,
  type Period,
  type Raw,
  type Data,
} from './aggregate'
import { compact, pct, money, duration, color, Tabs, Meter, Bar } from './display'
import { Charts } from './Charts'
import { Distribution } from './Distribution'

export function TokenDashboard({ raw }: { raw: Raw }) {
  const [period, setPeriod] = useState<Period>('近 30 天')
  const [filters, setFilters] = useState<Filters>({})
  const [date, select] = useState('')
  const data = useMemo(() => aggregate(raw, period, filters), [raw, period, filters])
  const update = (key: Dimension, value: string) => {
    setFilters({ ...filters, [key]: value })
    select('')
  }
  const reset = () => {
    setFilters({})
    setPeriod('近 30 天')
    select('')
  }
  const choose = (v: Period) => {
    setPeriod(v)
    select('')
  }
  const inspect = (v: string) => {
    if (v < data.days[0].date) setPeriod('今年')
    select(v)
  }
  const { current } = data
  const filtered = !!(filters.modelId || filters.client || filters.providerId)
  return (
    <>
      <div className="controls" data-year={period === '今年'}>
        <Tabs options={periods} value={period} select={choose} />
        <div className="pickers">
          {(Object.keys(dimensions) as Dimension[]).map((key) => (
            <label key={key}>
              <select aria-label={dimensions[key]} value={filters[key] ?? ''} onChange={(e) => update(key, e.target.value)}>
                <option value="">
                  全部{key === 'client' ? ' ' : ''}
                  {dimensions[key]}
                </option>
                {key === 'device_id'
                  ? raw.devices
                      .filter((d) => data.options.get(key)!.has(d.device_id))
                      .map((d) => (
                        <option key={d.device_id} value={d.device_id}>
                          {deviceName(d)}
                        </option>
                      ))
                  : [...data.options.get(key)!].sort().map((v) => <option key={v}>{v}</option>)}
              </select>
              <span aria-hidden className="material-symbol">
                expand_more
              </span>
            </label>
          ))}
          <button onClick={reset}>重置</button>
        </div>
      </div>
      {!current.rows.length ? (
        <section role="status">
          {data.all.length ? '当前筛选无匹配记录' : '暂无用量记录'} <button onClick={reset}>重置筛选</button>{' '}
          <button onClick={() => choose('全部')}>查看全部时间</button>
        </section>
      ) : (
        <>
          {current.mixed && <p role="status">多币种费用不合并，按模型查看原币费用。</p>}
          {filtered && <div>AI 并发工时按设备/天统计，不随 Agent、模型或提供方拆分。</div>}
          <Overview data={data} />
          <Charts data={data} period={period} date={date} inspect={inspect}>
            <Distribution data={data} update={update} />
          </Charts>
        </>
      )}
      <div className="pair bottom">
        <section>
          <header>
            <h2>同步设备</h2>共 {data.devices.length} 台
          </header>
          {data.devices.map((d) => {
            const total = current.rows.filter((r) => r.device_id === d.device_id).reduce((a, b) => a + b.total, 0)
            const late = Date.parse(raw.serverTime) - Date.parse(d.last_submitted_at) > 48 * 3600000
            return (
              <div className="device" key={d.device_id}>
                <header>
                  <b title={d.device_id}>● {deviceName(d)}</b>
                  {compact(total)}
                </header>
                <header>
                  <span>
                    v{d.cli_version ?? '—'} ·{' '}
                    {new Date(d.last_submitted_at).toLocaleString('zh-CN', {
                      timeZone: 'Asia/Shanghai',
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })}
                  </span>
                  <span className={late ? 'amber' : ''}>
                    {late ? '超过 48h 未同步' : '同步正常'} · {pct(total, current.total)}
                  </span>
                </header>
                <Meter value={total} max={current.total} index={late ? 1 : 0} />
              </div>
            )
          })}
        </section>
        <Details data={data} period={period} />
      </div>
    </>
  )
}

function Overview({ data }: { data: Data }) {
  const { current: s, prior, work, days } = data
  const t = s.tokens,
    coverage = pct(s.priced, s.total)
  const delta = prior?.total ? (s.total / prior.total - 1) * 100 : null
  return (
    <>
      <div className="kpis">
        <section>
          总 Token 用量
          <header>
            <strong title={String(s.total)}>{compact(s.total)}</strong>
            {delta !== null && (
              <em>
                {delta > 0 ? '+' : ''}
                {delta.toFixed(1)}%
              </em>
            )}
          </header>
          <div>
            {prior && (prior.total ? '相比上一周期 · ' : '上期无用量 · ')}日均 {compact(s.total / days.length)}
          </div>
        </section>
        <section>
          API 等价估算<strong>{money(s)}</strong>
          <Meter value={s.priced} max={s.total} />
          <div>
            仅计已定价 {coverage}（未计价 {compact(s.total - s.priced)} 不计入）· 均价{' '}
            {s.unit === null ? '—' : money(s, s.unit) + '/1M'}
          </div>
        </section>
        <section>
          缓存命中率<strong>{pct(t.cacheRead, t.cacheRead + t.input + t.cacheWrite)}</strong>
          <div>
            缓存读取 {compact(t.cacheRead)} · 全新输入 {compact(t.input)}
          </div>
        </section>
        <section>
          AI 并发工时
          <header>
            <strong>{duration(work)}</strong>
            {data.devices.some((d) => d.last_time_metrics?.sessionCount !== undefined) && (
              <em>
                最新上报 {compact(data.devices.reduce((sum, d) => sum + (d.last_time_metrics?.sessionCount ?? 0), 0))} 会话
              </em>
            )}
          </header>
          <div>
            {compact(s.messages)} 轮对话 · 均值 {s.average === null ? '—' : compact(s.average) + '/轮'}
          </div>
        </section>
      </div>
      <section className="buckets">
        <header>
          <b>Token 五桶结构解剖</b>总计 {compact(s.total)}
        </header>
        <Bar values={keys.map((k) => t[k])} />
        <div className="legend">
          {keys.map((k, i) => (
            <span key={k}>
              <i style={{ background: color(i) }} />
              {buckets[k]} <b>{compact(t[k])}</b>{' '}
              {i < 2 ? pct(t[k], s.total) : k === 'reasoning' ? '（占输出 ' + pct(t[k], t.output + t.reasoning) + '）' : ''}
            </span>
          ))}
        </div>
      </section>
    </>
  )
}

function Details({ data, period }: { data: Data; period: Period }) {
  const [open, toggle] = useState(false)
  const [date, expand] = useState('')
  return (
    <section>
      <header>
        <h2>每日明细矩阵</h2>
        <span className="wide">{period}</span>
        <button className="pill" aria-expanded={open} onClick={() => toggle(!open)}>
          {open ? '收起' : '展开'}明细
        </button>
      </header>
      {open &&
        [...data.days]
          .reverse()
          .filter((d) => d.rows.length)
          .map((d) => (
            <div key={d.date} className="detail">
              <button aria-expanded={date === d.date} onClick={() => expand(date === d.date ? '' : d.date)}>
                <b>{d.date}</b> {compact(d.total)} · {money(d)} · {duration(d.hours)}
              </button>
              {date === d.date && (
                <table>
                  <thead>
                    <tr>
                      <th>Agent × Model</th>
                      <th>Token</th>
                      <th>费用</th>
                      <th>消息</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group(d.rows, (r) => JSON.stringify([r.client, r.modelId])).map((s) => (
                      <tr key={s.name}>
                        <td>
                          {s.rows[0].client} × {s.rows[0].modelId}
                        </td>
                        <td>{s.total.toLocaleString()}</td>
                        <td>{money(s)}</td>
                        <td>{s.messages}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
    </section>
  )
}
