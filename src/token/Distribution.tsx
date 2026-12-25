import { useRef, useState } from 'react'
import { group, type Data, type Dimension } from './aggregate'
import { Bar, Meter, Tabs, color, compact, money, pct } from './display'

const sorts = ['Token', '费用', '消息', '天数'] as const
export function Distribution({ data, update }: { data: Data; update: (key: Dimension, value: string) => void }) {
  const [chosenSort, setSort] = useState<(typeof sorts)[number]>('Token')
  const [provider, setProvider] = useState('模型')
  const dialog = useRef<HTMLDialogElement>(null)
  const { agents, models, providers, current } = data
  const sort = chosenSort === '费用' && current.mixed ? 'Token' : chosenSort
  type Item = (typeof agents)[number]
  const score = (s: Item) => ({ Token: s.total, 费用: s.cost ?? -1, 消息: s.messages, 天数: s.days })[sort]
  const ranked = [...agents].sort((a, b) => score(b) - score(a))
  const list = provider === '模型' ? models : providers
  const priced = group(
    current.rows.filter((r) => r.priced),
    (r) => JSON.stringify([r.modelId, r.currency]),
  )
    .filter((m) => m.unit !== null)
    .sort((a, b) => a.currency!.localeCompare(b.currency!) || a.unit! - b.unit!)
  const unpriced = group(
    current.rows.filter((r) => !r.priced),
    (r) => r.modelId,
  )
  const entry = (m: Item, i: number) => (
    <button
      className="entry"
      key={m.name}
      onClick={() => {
        dialog.current?.close()
        update(provider === '模型' ? 'modelId' : 'providerId', m.name)
      }}
    >
      <header>
        <b>
          {m.name} <em>{[...new Set(m.rows.map((r) => r.client))].join('/')}</em>
        </b>
        <span>
          {compact(m.total)} · {money(m)}
        </span>
      </header>
      <Meter value={m.total} max={list[0].total} index={i === 0 ? 0 : 1} />
    </button>
  )
  return (
    <div className="triple">
      <section>
        <header>
          <h2>Coding Agent 分布</h2>
          <Tabs options={sorts} select={setSort} value={sort} disable={current.mixed ? '费用' : undefined} />
        </header>
        <Bar colors={ranked.map((a) => agents.indexOf(a))} values={ranked.map((a) => Math.max(0, score(a)))} />
        {ranked.map((a) => (
          <button className="entry" key={a.name} onClick={() => update('client', a.name)}>
            <header>
              <b>
                <i style={{ background: color(agents.indexOf(a)) }} />
                {a.name}
              </b>
              <span>
                {sort === '费用'
                  ? money(a)
                  : sort === 'Token'
                    ? compact(a.total) + ' (' + pct(a.total, current.total) + ')'
                    : compact(score(a)) + sort}
              </span>
            </header>
            <div>
              {a.days} 天 · {new Set(a.rows.map((r) => r.modelId)).size} 模型
            </div>
          </button>
        ))}
      </section>
      <section>
        <header>
          <h2>模型构成</h2>
          <Tabs options={['模型', '提供方']} value={provider} select={setProvider} />
          <button onClick={() => dialog.current?.showModal()}>查看全部 {list.length} 个</button>
        </header>
        {list.slice(0, 6).map(entry)}
        <dialog ref={dialog} aria-label={'全部' + provider}>
          <header>
            <h2>全部{provider}</h2>
            <button onClick={() => dialog.current?.close()}>关闭</button>
          </header>
          {list.map(entry)}
        </dialog>
      </section>
      <section>
        <header>
          <h2>模型单位成本 ({current.currency === 'USD' ? '$' : (current.currency ?? '原币')}/1M)</h2>
          {!current.mixed && '由低到高'}
        </header>
        {priced.map((m) => (
          <div className="cost" key={m.name}>
            <b>{m.rows[0].modelId}</b>
            {!current.mixed && <Meter value={m.unit!} max={priced.at(-1)!.unit!} index={priced.at(-1) === m ? 3 : 0} />}
            <span>{money(m, m.unit)}/1M</span>
          </div>
        ))}
        {unpriced.length > 0 && (
          <div className="unknown">
            未计价模型 · Token 已计入总量
            {unpriced.map((m) => (
              <header key={m.name}>
                <b>{m.name}</b>
                {compact(m.total)} · {money(m)}
              </header>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
