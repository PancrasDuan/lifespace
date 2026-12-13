import { useState, useRef, useEffect, useContext, type ReactNode } from 'react'
import {
  Plus,
  Search,
  Settings2,
  ChevronDown,
  Check,
  CalendarDays,
  Repeat2,
  Clock3,
  Gift,
  Heart,
  CalendarHeart,
  Flag,
  Pin,
  Ellipsis,
  CakeSlice,
  ListChecks,
  Target,
  Leaf,
  X,
  ArrowRight,
  type LucideIcon,
} from 'lucide-react'
import { AppLayout } from '../app/AppLayout'
import { addDays } from '../shared/task-calendar'
import {
  tabs,
  kinds,
  levels,
  week,
  span,
  short,
  calendar,
  blank,
  done,
  amountAt,
  frequency,
  progress,
  formInput,
  keyOf,
  forDay,
  type Row,
  type Draft,
  type Filter,
  type Workspace,
} from './data'
import { Modal, Confirm, Select, Icon, Editor, DateField, TimeField, SortMenu, WorkspaceContext } from './Editor'
import { Organization } from './Organization'
import { useTasks } from './useTasks'
import '../ledger/transaction-date-time-field.css'
import './tasks.css'

function Saving() {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 450)
    return () => clearTimeout(timer)
  }, [])
  return visible ? (
    <Modal locked title="正在保存" close={() => {}}>
      <p role="status">正在核对任务数据…</p>
    </Modal>
  ) : null
}
function Glyph({ item }: { item: Row }) {
  const Symbol = item.kind === 3 ? (item.use === '生日' ? CakeSlice : item.use === '纪念日' ? Heart : CalendarHeart) : Leaf
  return (
    <span className={'glyph shade' + (parseInt(item.id[0], 16) % 5)}>
      <Symbol />
    </span>
  )
}
function Tags({ item }: { item: Row }) {
  const { tags } = useContext(WorkspaceContext)
  return item.tags.map((tag) => (
    <span key={tag} className={'tag shade' + (tags.find((t) => t.name === tag)?.color ?? tag.charCodeAt(0) % 5)}>
      #{tag}
    </span>
  ))
}
type Dialog = {
  editor?: Draft
  menu?: Row
  anchor?: HTMLElement
  options?: Filter
  details?: Row
  amount?: Row
  date?: string
  value?: string
  invalid?: boolean
  action?: string
  org?: boolean
  move?: Row
  time?: string
}
export function Tasks() {
  const api = useTasks()
  return (
    <AppLayout page="tasks" className="tasks-page">
      {api.data ? (
        <WorkspaceContext.Provider value={api.data}>
          <Board api={api} data={api.data} />
        </WorkspaceContext.Provider>
      ) : (
        <>
          <h1 id="page-title">任务</h1>
          {api.error ? (
            <p role="alert">
              {api.error}
              <button onClick={api.retry}>刷新</button>
            </p>
          ) : (
            <p role="status">正在读取任务…</p>
          )}
        </>
      )}
    </AppLayout>
  )
}
function Board({ api, data }: { api: ReturnType<typeof useTasks>; data: Workspace }) {
  const { items, planningDate } = data
  const { write, busy, pending, error, retry, dismiss, conflict } = api
  useEffect(() => {
    if (!busy || pending) return
    const root = document.querySelector<HTMLElement>('.route-tasks')
    root?.setAttribute('aria-busy', 'true')
    const block = (e: Event) => {
      e.preventDefault()
      e.stopPropagation()
    }
    const events = ['click', 'submit', 'cancel', 'beforeinput', 'keydown']
    events.forEach((event) => root?.addEventListener(event, block, true))
    return () => {
      root?.removeAttribute('aria-busy')
      events.forEach((event) => root?.removeEventListener(event, block, true))
    }
  }, [busy, pending])
  const { day, offsetOf, late, nextDate, dateInfo } = calendar(planningDate)
  const [page, setPage] = useState(0)
  const [status, setStatus] = useState(0)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [recent, setRecent] = useState<Row | null>(null)
  const feedback = useRef<number>(0)
  const [toast, notify] = useState<{ text: string; undo?: () => void } | null>(null)
  const [search, setSearch] = useState<string | null>(null)
  const [filters, setFilters] = useState<Record<number, Filter>>({})
  const [quick, setQuick] = useState<string | null>(null)
  const [selectedDay, selectDay] = useState(1)
  useEffect(() => selectDay(1), [planningDate])
  const timer = useRef<number>(0)
  const base = useRef(data)
  function show(value: Dialog) {
    if (!dialog) base.current = data
    setDialog(value)
  }
  useEffect(
    () => () => {
      clearTimeout(timer.current)
      clearTimeout(feedback.current)
    },
    [],
  )
  const filter = filters[page] || {}
  function message(text: string, undo?: () => void) {
    clearTimeout(timer.current)
    notify({ text, undo })
    timer.current = window.setTimeout(() => notify(null), 5000)
  }
  const close = () => {
    setDialog(null)
  }
  const editable = (item: Draft) =>
    item.scheduled ? { ...item, date: item.original || item.date, time: item.originalTime ?? item.time } : item
  const edit = (item: Draft) => show({ editor: editable(item) })
  const add = (kind: number, date?: string) => edit({ ...blank(kind, planningDate), ...(date ? { date } : {}) })
  function navigate(index: number) {
    if (page !== index || search !== null) selectDay(1)
    setRecent(null)
    setSearch(null)
    setPage(index)
    setStatus(0)
    setQuick(null)
    window.scrollTo(0, 0)
  }
  function run(action: string, input: object, text: string) {
    write(
      action,
      input,
      () => {
        close()
        message(text)
      },
      dialog ? base.current : data,
    )
  }
  function save(item: Draft, deferred = false) {
    write(
      item.id ? 'edit' : 'create',
      formInput(item),
      () => {
        close()
        setQuick(null)
        message(deferred ? '新规则将从下个周期生效' : '已保存')
      },
      dialog ? base.current : data,
    )
  }
  const target = (item: Row) => ({ taskId: item.id, planId: item.planId, anchor: item.anchor })
  function record(item: Row, date = day(0), amount = '1') {
    const input = { ...target(item), occurredOn: date, ...(item.mode === '累计数量' ? { amount, unit: item.unit } : {}) }
    write(
      'record',
      input,
      (r) => {
        close()
        if (page === 0 && search === null && item.kind < 2 && item.mode === '直接完成' && date === planningDate) {
          setRecent(item)
          clearTimeout(feedback.current)
          feedback.current = window.setTimeout(() => setRecent(null), 1000)
        }
        message(item.mode === '直接完成' ? '已完成「' + item.title + '」' : item.title + ' +' + amount + ' ' + item.unit, () =>
          write(
            'revoke',
            { taskId: item.id, activityId: r.activityId },
            () => {
              setRecent(null)
              message('已撤销本次记录')
            },
            { ...data, version: r.version },
          ),
        )
      },
      dialog ? base.current : data,
    )
  }
  function revoke(item: Row, entry: Row['records'][number]) {
    run('revoke', { taskId: item.id, activityId: entry.id }, '已撤销本次记录')
  }
  function act(item: Row) {
    if (item.mode === '累计数量') show({ amount: item, date: day(0) })
    else if (done(item) && item.mode === '直接完成') revoke(item, item.records.at(-1)!)
    else record(item)
  }
  const matches = (item: Row) =>
    (!filter.type || filter.type === kinds[item.kind]) &&
    (!filter.priority || levels[item.priority] === filter.priority) &&
    (!filter.pinned || item.pinned) &&
    (!filter.date || (filter.date === '无日期' ? !item.date : filter.date === '逾期' ? late(item) : nextDate(item) === day(0)))
  const order = (left: Row, right: Row) =>
    Number(right.pinned) - Number(left.pinned) ||
    (filter.order === '优先级'
      ? right.priority - left.priority
      : filter.order === '名称'
        ? left.title.localeCompare(right.title, 'zh')
        : filter.order === '日期'
          ? nextDate(left).localeCompare(nextDate(right))
          : 0)
  const active = items.filter((item) => item.state === 'active' && !item.ended)
  const visible = active.filter(matches).sort(order)
  const valid = (item: Row) => !(item.kind === 0 && done(item))
  const today = visible.filter((item) => item.kind !== 3 && item.date <= day(0))
  const habits = today.filter((item) => item.kind === 2)
  const finished = data.history.filter((item) => item.completed === planningDate && item.kind !== 2 && matches(item))
  const filtered = [filter.type, filter.priority, filter.pinned, filter.date].filter(Boolean).length
  const events = visible.filter((item) => item.kind === 3 && dateInfo(item).delta === 0)
  const inputAction = (item: Row) =>
    item.kind === 3 ||
    item.ended ||
    item.preview ||
    ((item.kind === 2 || (item.kind === 1 && !item.scheduled)) && item.date > planningDate) ? null : item.mode === '直接完成' ? (
      <button
        aria-label={(done(item) ? '撤销' : '完成') + item.title}
        className={'tick priority' + item.priority + (done(item) ? ' checked' : '')}
        onClick={() => act(item)}
      >
        <span>{done(item) && <Check />}</span>
      </button>
    ) : (
      <Icon label={'记录' + item.title} styleName="increase" icon={Plus} onClick={() => act(item)} />
    )
  const more = (item: Row) => (
    <Icon
      label={'更多操作 ' + item.title}
      icon={Ellipsis}
      onClick={(event) => show({ menu: items.find((t) => t.id === item.id) ?? item, anchor: event.currentTarget })}
    />
  )
  function groupBy(list: Row[], render: (item: Row) => ReactNode) {
    if (!list.length && filtered && search === null)
      return (
        <div className="empty">
          没有符合条件的事项
          <button onClick={() => setFiltersAndClose({ order: filter.order, groups: filter.groups })}>清除筛选</button>
        </div>
      )
    if (!list.length)
      return (
        <p className="empty">
          {search !== null ? '没有匹配的事项，试试其他关键词' : status ? '这里还没有记录' : '暂无事项，点击「+」添加'}
        </p>
      )
    if (!filter.groups || search !== null) return list.map(render)
    return [...new Set(list.map((item) => item.group))].map((group) => (
      <div key={group}>
        <h4>{group || '未分组'}</h4>
        {list.filter((item) => item.group === group).map(render)}
      </div>
    ))
  }
  function row(item: Row, offset = 0, history = false) {
    const cumulative = item.mode !== '直接完成'
    const preview = item.preview || item.ended
    const completed = history || (done(item) && item.kind === 0)
    const action = () =>
      history
        ? show({ details: { ...item, periods: items.find((t) => t.id === item.id)?.periods } })
        : edit(items.find((t) => t.id === item.id) ?? item)
    const label = item.ended
      ? '已结束'
      : item.kind === 3
        ? ''
        : item.kind === 2 || item.kind === 1
          ? frequency(item)
          : !item.date
            ? '无日期'
            : late(item)
              ? '逾期 ' + -offsetOf(item.date) + ' 天'
              : item.time || (!offset ? (item.date === day(0) ? '今天' : short(item.date)) : '')
    return (
      <div className={'row ' + (completed ? 'finished' : '')} key={keyOf(item)}>
        {item.kind === 3 ? (
          <Gift />
        ) : completed ? (
          <Icon icon={Check} label="查看完成明细" onClick={action} />
        ) : preview ? (
          <Repeat2 />
        ) : cumulative ? (
          <Target />
        ) : (
          inputAction(item)
        )}
        <button className="copy" onClick={action}>
          <span className="name">
            {item.pinned && <Pin />}
            {item.title}
          </span>
          <span className="tags">
            <Tags item={item} />
          </span>
        </button>
        {history ? (
          <small>{cumulative ? progress(item) : item.completed}</small>
        ) : (
          <>
            {item.priority > 0 && (
              <span className={'rank priority' + item.priority}>
                <Flag />
                {levels[item.priority]}
              </span>
            )}
            <button className={'meta ' + (late(item) ? 'late' : '')} onClick={action}>
              {item.kind === 3 ? (
                item.use
              ) : (
                <>
                  {item.kind === 1 ? <Repeat2 /> : item.time ? <Clock3 /> : null}
                  {label}
                  {item.scheduled && late(item) ? ' · 逾期 ' + -offsetOf(item.date) + ' 天' : ''}
                  {item.kind === 1 && item.time ? ' ' + item.time : ''}
                </>
              )}
            </button>
            {cumulative && <small>{progress(item)}</small>}
            {cumulative && !preview && !completed && inputAction(item)}
            {!item.preview && more(item)}
          </>
        )}
      </div>
    )
  }
  function section(kind: number, Symbol: LucideIcon) {
    const list = today.filter((item) => item.kind === kind && !done(item))
    return (
      <section className="paper block">
        <header>
          <Symbol />
          <h2>{kinds[kind]}</h2>
          <small>{list.length}</small>
          <Icon label={'添加' + kinds[kind]} icon={Plus} onClick={() => (kind ? add(kind) : setQuick(''))} />
        </header>
        {!kind && quick !== null && (
          <form
            className="quick"
            onSubmit={(event) => {
              event.preventDefault()
              if (quick.trim()) {
                save({ ...blank(), title: quick.trim() })
              }
            }}
          >
            <input
              aria-label="快速添加任务"
              autoFocus
              value={quick}
              placeholder="输入任务名称，回车添加"
              onChange={(event) => setQuick(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setQuick(null)
              }}
            />
            <button
              type="button"
              onClick={() => {
                edit({ ...blank(), title: quick })
                setQuick(null)
              }}
            >
              更多
            </button>
            <button className="primary">添加</button>
          </form>
        )}
        {recent?.kind === kind && (
          <div className="row finished" role="status">
            <Check />
            <span className="copy">{recent.title}</span>
            <small>已完成</small>
          </div>
        )}
        {recent?.kind === kind && !list.length ? null : !list.length &&
          !filtered &&
          finished.some((item) => item.kind === kind) ? (
          <p className="empty">已全部完成，可在「今日已完成」查看</p>
        ) : (
          groupBy(list, (item) => row(item))
        )}
      </section>
    )
  }
  function habit(item: Row) {
    return (
      <div key={keyOf(item)} className="habit">
        <Glyph item={item} />
        <button className="copy" onClick={() => edit(item)}>
          <strong>{item.title}</strong>
          <small>
            {frequency(item)} {item.goal} {item.unit}
          </small>
        </button>
        <button className="figure" onClick={() => show({ details: item })}>
          {done(item) && item.mode !== '直接完成' && <Check />}
          {item.mode === '直接完成' ? (done(item) ? '已达标' : '待完成') : progress(item)}
        </button>
        {inputAction(item)}
        {item.mode !== '直接完成' && <progress max={item.goal} value={Number(item.total)} />}
      </div>
    )
  }
  function workspace() {
    return (
      <>
        {events.map((item) => (
          <button key={keyOf(item)} className="announcement" onClick={() => edit(item)}>
            <Gift />
            <strong>{item.title}</strong>
            <span>{dateInfo(item).reason || '就是今天'}</span>
            <ArrowRight />
          </button>
        ))}
        <div className="workspace">
          <div className="tasks">
            {section(0, ListChecks)}
            {section(1, Repeat2)}
          </div>
          <section className="paper habits">
            <header>
              <Leaf />
              <h2>习惯</h2>
              <small>
                {habits.filter(done).length} / {habits.length} 达标
              </small>
              <Icon label="添加习惯" icon={Plus} onClick={() => add(2)} />
            </header>
            {groupBy(habits, habit)}
            <button className="see" onClick={() => navigate(3)}>
              查看七日记录
              <ArrowRight />
            </button>
          </section>
          <details className="paper completed">
            <summary>
              <ChevronDown />
              今日已完成 <small>{finished.length}</small>
            </summary>
            {finished.map((item) => row(item, 0, true))}
          </details>
        </div>
      </>
    )
  }
  function future() {
    const days = span.map((offset) => data.upcoming.filter((item) => item.on === day(offset) && matches(item)).sort(order))
    function focusDay(offset: number) {
      selectDay(offset)
      const target = document.getElementById(day(offset))
      target!.parentElement!.scrollTo({ top: target!.offsetTop })
    }
    return (
      <section className="paper future">
        <div className="week">
          {span.map((offset) => (
            <button key={offset} aria-pressed={selectedDay === offset} onClick={() => focusDay(offset)}>
              周{week(day(offset))}
              <b>{day(offset).slice(-2)}</b>
              <span>{days[offset - 1].length} 项</span>
            </button>
          ))}
        </div>
        <div className="agenda" key={planningDate}>
          {span.map((offset) => (
            <section key={offset} id={day(offset)}>
              <header>
                <h3>
                  {short(day(offset))}　周{week(day(offset))}
                  {offset === 1 ? ' · 明天' : ''}
                </h3>
                <Icon label={'添加至' + short(day(offset))} icon={Plus} onClick={() => add(0, day(offset))} />
              </header>
              {days[offset - 1].length ? (
                groupBy(days[offset - 1], (item) => row(item, offset))
              ) : (
                <p className="empty">暂无安排</p>
              )}
            </section>
          ))}
        </div>
      </section>
    )
  }
  function matrix(item: Row) {
    const start = item.anchor ?? item.date,
      end = item.end ? addDays(item.end, -1) : start
    const stamp = (date: string) => date.slice(5).replace('-', '/')
    return (
      <div className="matrix" key={keyOf(item)}>
        <button className="identity" onClick={() => edit(item)}>
          <Glyph item={item} />
          <span>
            {item.title}
            <small>
              {frequency(item)} {item.goal} {item.unit}
            </small>
          </span>
        </button>
        <div className="cells">
          {span.map((index) => {
            const date = day(index - 7),
              selected = forDay(item, date),
              amount = selected ? Number(amountAt(selected, date)) : 0
            return (
              <button
                key={date}
                disabled={!selected}
                aria-label={short(date) + item.title}
                onClick={() => show({ details: selected!, date })}
              >
                <small>周{week(date)}</small>
                <span className={selected?.completed && selected.end === addDays(date, 1) ? 'met' : amount ? 'some' : ''}>
                  {amount ? selected?.mode === '直接完成' ? <Check /> : amount : '·'}
                </span>
              </button>
            )
          })}
        </div>
        <div className="current">
          <span>
            {item.mode === '直接完成' ? (done(item) ? '已达标' : '待完成') : progress(item)}
            <small>{start === end && start === planningDate ? '今天' : stamp(start) + ' – ' + stamp(end)}</small>
          </span>
          {inputAction(item)}
          {more(item)}
        </div>
      </div>
    )
  }
  function card(item: Row) {
    const { label, delta, reason } = dateInfo(item)
    return (
      <article key={keyOf(item)} className="paper dateCard">
        <header>
          <Glyph item={item} />
          <h3>{item.title}</h3>
          {item.pinned && <Pin />}
          {more(item)}
        </header>
        <button onClick={() => edit(item)} aria-label={'编辑' + item.title}>
          <span>{delta === 0 ? reason : label}</span>
          <strong>
            {delta === 0 ? (
              '就是今天'
            ) : (
              <>
                {Math.abs(delta)} <small>天</small>
              </>
            )}
          </strong>
          <span>
            {item.unknown ? short('2000-' + item.date.slice(-5)) : item.date.replaceAll('-', ' / ')} {item.yearly && <Repeat2 />}
          </span>
          {item.use === '纪念日' && item.date <= day(0) && (
            <small>
              已经过去 {Math.abs(offsetOf(item.date))} 天 · 下次 {short(nextDate(item))}
            </small>
          )}
          <Tags item={item} />
        </button>
      </article>
    )
  }
  function managed(item: Row) {
    return (
      <div className="row" key={keyOf(item)}>
        <button className="copy" onClick={() => edit(item)}>
          {item.title}
        </button>
        <button onClick={() => run('restore', { taskId: item.id }, '已恢复')}>恢复</button>
        {more(item)}
      </div>
    )
  }
  function tableRow(item: Row) {
    return (
      <div className="sheet" key={keyOf(item)}>
        <button className="copy" onClick={() => edit(item)}>
          <span className="name">
            {item.pinned && <Pin />}
            {item.title}
          </span>
          <span className="tags">
            <Tags item={item} />
          </span>
        </button>
        <span>{kinds[item.kind]}</span>
        <span className={item.group ? 'tag shade' + (data.groups.find((g) => g.name === item.group)?.color ?? 3) : ''}>
          {item.group || '未分组'}
        </span>
        <span className={'priority' + item.priority}>
          {item.priority > 0 && <Flag />}
          {item.kind === 3 ? '—' : levels[item.priority]}
        </span>
        <span>
          {item.kind === 3
            ? short(nextDate(item))
            : item.scheduled
              ? frequency(item) + ' · ' + short(item.date)
              : item.kind
                ? frequency(item)
                : item.date
                  ? short(item.date)
                  : '无日期'}
        </span>
        <span>{item.mode === '直接完成' ? '—' : progress(item)}</span>
        {more(item)}
      </div>
    )
  }
  function content() {
    if (search !== null)
      return (
        <section className="paper">
          {groupBy(
            items.filter(
              (item) => item.state !== 'deleted' && (item.title + ' ' + item.note).toLowerCase().includes(search.toLowerCase()),
            ),
            (item) => (item.state === 'active' ? row(item) : managed(item)),
          )}
        </section>
      )
    if (page === 0) return workspace()
    if (page === 1) return future()
    if (page === 2 && status === 1) {
      const entries = data.history.filter(matches)
      return (
        <section className="paper">
          {!entries.length && (filtered ? groupBy([], tableRow) : <p className="empty">暂无完成记录</p>)}
          {[...new Set(entries.map((item) => item.completed))].map((date) => (
            <section key={date}>
              <h4>
                {date} · 周{week(date)}
              </h4>
              {groupBy(entries.filter((item) => item.completed === date).sort(order), (item) => row(item, 0, true))}
            </section>
          ))}
        </section>
      )
    }
    if (status)
      return (
        <section className="paper">
          {groupBy(
            items
              .filter(
                (item) =>
                  matches(item) &&
                  (page === 2 ? item.state === 'abandoned' : item.state === 'archived' && item.kind === page - 1),
              )
              .sort(order),
            managed,
          )}
        </section>
      )
    if (page === 2)
      return (
        <section className="paper">
          <div className="sheet headings">
            {['任务名称', '形态', '分组', '优先级', '日期 / 周期', '进度'].map((title) => (
              <span key={title}>{title}</span>
            ))}
          </div>
          {groupBy(visible.filter(valid), tableRow)}
        </section>
      )
    if (page === 3)
      return (
        <section className="paper">
          <div className="matrix headings">
            <span>习惯</span>
            <div className="cells">
              {span.map((index) => (
                <span key={index}>
                  周{week(day(index - 7))}
                  <b>{Number(day(index - 7).slice(-2))}</b>
                </span>
              ))}
            </div>
            <span>当前进度</span>
          </div>
          {groupBy(
            visible.filter((item) => item.kind === 2),
            matrix,
          )}
        </section>
      )
    const distance = (item: Row) => (dateInfo(item).delta < 0 ? 10000000 - dateInfo(item).delta : dateInfo(item).delta)
    const dates = visible.filter((item) => item.kind === 3)
    if (!filter.order)
      dates.sort((left: Row, right: Row) => Number(right.pinned) - Number(left.pinned) || distance(left) - distance(right))
    return <div className="cards">{groupBy(dates, card)}</div>
  }
  function overlay() {
    if (!dialog) return null
    const { editor, menu, details, date, amount, options } = dialog
    if (editor) return <Editor original={editor} close={close} save={save} />
    if (dialog.org) return <Organization close={close} write={write} />
    if (dialog.move) {
      const item = dialog.move
      return (
        <Modal title="仅本次改期" close={close} dirty={date !== item.date || dialog.time !== item.time}>
          <DateField label="日期" optional={!item.scheduled} value={date ?? ''} change={(date) => show({ ...dialog, date })} />
          {date && <TimeField value={dialog.time ?? ''} change={(time) => show({ ...dialog, time })} />}
          <footer>
            <button onClick={close}>取消</button>
            <button
              className="primary"
              onClick={() => run('reschedule', { ...target(item), date, time: date ? dialog.time : '' }, '已改期')}
            >
              保存
            </button>
          </footer>
        </Modal>
      )
    }
    if (options) {
      const set = (patch: Filter) => show({ options: { ...options, ...patch } })
      return (
        <Modal title="筛选" close={close}>
          {page < 3 && (
            <Select
              label="事项形态"
              options={['全部', ...kinds]}
              change={(type) => set({ type: type === '全部' ? '' : type })}
              value={options.type || '全部'}
            />
          )}
          {page !== 4 && (
            <Select
              label="优先级"
              options={['全部', ...levels]}
              value={options.priority || '全部'}
              change={(priority) => set({ priority: priority === '全部' ? '' : priority })}
            />
          )}
          {page === 2 && (
            <Select
              label="日期"
              options={['全部', '今天', '逾期', '无日期']}
              value={options.date || '全部'}
              change={(date) => set({ date: date === '全部' ? '' : date })}
            />
          )}
          <label>
            仅显示置顶
            <input type="checkbox" role="switch" checked={!!options.pinned} onChange={() => set({ pinned: !options.pinned })} />
          </label>
          <footer>
            <button onClick={() => setFiltersAndClose({ order: filter.order, groups: filter.groups })}>重置</button>
            <button className="primary" onClick={() => setFiltersAndClose(options)}>
              应用
            </button>
          </footer>
        </Modal>
      )
    }
    if (menu) {
      const state = menu.kind >= 2 ? 'archive' : 'abandon'
      const verb = menu.kind >= 2 ? '归档' : '放弃'
      return (
        <Modal title={menu.title} styleName="actionPanel" anchor={dialog.anchor} close={close}>
          <div className="menu">
            <button onClick={() => edit(menu)}>编辑</button>
            <button onClick={() => run('pin', { taskId: menu.id }, menu.pinned ? '已取消置顶' : '已置顶')}>
              {menu.pinned ? '取消置顶' : '置顶'}
            </button>
            <button
              onClick={() =>
                edit({
                  ...menu,
                  id: undefined,
                  title: menu.title + ' 副本',
                  date: menu.original,
                  time: menu.originalTime,
                  pending: undefined,
                  periods: undefined,
                })
              }
            >
              复制新建
            </button>
            {menu.kind !== 3 && <button onClick={() => show({ details: menu })}>行动记录</button>}
            {menu.state === 'active' && !menu.ended && (
              <>
                {(menu.scheduled || menu.kind === 0) && !done(menu) && (
                  <button onClick={() => show({ move: menu, date: menu.date, time: menu.time })}>仅本次改期</button>
                )}
                {menu.scheduled && <button onClick={() => show({ ...dialog, action: '跳过本次' })}>跳过本次</button>}
                {(menu.kind === 1 || menu.kind === 2) && menu.anchor && (
                  <button onClick={() => show({ ...dialog, action: '停止重复' })}>停止重复</button>
                )}
              </>
            )}
            {menu.state === 'active' && <button onClick={() => show({ ...dialog, action: verb })}>{verb}</button>}
            <button className="late" onClick={() => show({ ...dialog, action: '删除' })}>
              删除
            </button>
            {dialog.action && (
              <Confirm
                action={dialog.action}
                cancel={() => show({ ...dialog, action: undefined })}
                accept={() =>
                  run(
                    dialog.action === '删除'
                      ? 'delete'
                      : dialog.action === '停止重复'
                        ? 'stop'
                        : dialog.action === '跳过本次'
                          ? 'skip'
                          : state,
                    dialog.action === '跳过本次' ? target(menu) : { taskId: menu.id },
                    '已' + dialog.action,
                  )
                }
              >
                「{menu.title}」
                {dialog.action === '删除'
                  ? '将从列表移除，无法在界面恢复。已有行动记录保留。'
                  : dialog.action === '停止重复'
                    ? '本期保留，取消下期规则，不再重复。'
                    : dialog.action === '跳过本次'
                      ? '保留本次行动，不计完成，继续下一次。'
                      : verb + '后可恢复，已有记录将保留。'}
              </Confirm>
            )}
          </div>
        </Modal>
      )
    }
    if (details) {
      const byPeriod = details.periods?.[0].advance_mode === 'time'
      const records = details.records.filter((entry) => !date || entry.date === date).reverse()
      return (
        <Modal title={details.title} close={close}>
          {byPeriod && details.periods![0].start_on! <= planningDate && (
            <DateField
              label="查看行动日"
              min={details.periods![0].start_on!}
              max={details.endsOn && details.endsOn < planningDate ? details.endsOn : planningDate}
              value={date || details.completed || planningDate}
              change={(on) => {
                const selected = forDay(details, on)
                if (selected) show({ details: selected, date: on })
              }}
            />
          )}
          <p className="hint">
            {date ? date + ' · ' + amountAt(details, date) + ' ' + details.unit : '行动记录 · ' + progress(details)}
            <br />
            {details.end
              ? details.anchor + ' 至 ' + addDays(details.end, -1) + ' · ' + progress(details)
              : '原计划 ' + (details.anchor || details.original || '无日期') + ' · 安排 ' + (details.date || '无日期')}
          </p>
          {records.map((entry) => (
            <div className="row" key={entry.id}>
              <span className="copy">
                {entry.date}　
                {new Date(entry.recorded).toLocaleTimeString('zh-CN', {
                  timeZone: 'Asia/Shanghai',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
              +{entry.amount} {details.unit}
              {details.state === 'active' && <button onClick={() => revoke(details, entry)}>撤销</button>}
            </div>
          ))}
          {!records.length && <p className="empty">这一天还没有记录</p>}
          {details.state === 'active' && (byPeriod || !done(details) || details.mode !== '直接完成') && (
            <footer>
              <button className="primary" onClick={() => show({ amount: details, date: date || details.completed || day(0) })}>
                补记
              </button>
            </footer>
          )}
        </Modal>
      )
    }
    if (!amount || !date) return null
    const selected = forDay(amount, date)
    const value = selected?.mode === '累计数量' ? (dialog.value ?? '') : '1'
    const current = Number(selected?.total ?? 0)
    return (
      <Modal title={'记录 · ' + amount.title} close={close} dirty={!!dialog.value}>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            const input = event.currentTarget.querySelector<HTMLInputElement>('input[type=number]')!
            if (!input.validity.valid) {
              show({ ...dialog, invalid: true })
              input.focus()
              return
            }
            if (selected) record(selected, date, value)
          }}
        >
          <DateField
            label="行动日期"
            min={amount.periods?.[0]?.advance_mode === 'time' ? (amount.periods[0].start_on ?? undefined) : undefined}
            max={day(0)}
            value={date}
            change={(date) => show({ ...dialog, date, value: undefined, invalid: false })}
          />
          <label>
            本次新增（{selected?.unit}）
            <input
              aria-label="本次新增"
              type="number"
              autoFocus
              step=".01"
              min=".01"
              required
              value={value}
              readOnly={selected?.mode !== '累计数量'}
              onChange={(event) => show({ ...dialog, value: event.target.value, invalid: false })}
            />
          </label>
          {dialog.invalid && <p role="alert">请输入大于 0 的数量，最多两位小数</p>}
          <p className="hint">
            记录后　{Number((current + Number(value)).toFixed(2))} / {selected?.goal} {selected?.unit}
          </p>
          <footer>
            <button type="button" onClick={close}>
              取消
            </button>
            <button className="primary" disabled={!selected || (selected.mode === '直接完成' && current >= 1)}>
              {!selected ? '不在计划内' : selected.mode === '直接完成' && current >= 1 ? '本期已完成' : '记录'}
            </button>
          </footer>
        </form>
      </Modal>
    )
  }
  function setFiltersAndClose(value: Filter) {
    setFilters({ ...filters, [page]: value })
    close()
  }
  const sections = page === 2 ? ['进行中', '已完成', '已放弃'] : [page === 3 ? '进行中' : '全部', '已归档']
  const changed = conflict && dialog?.editor?.id ? items.find((t) => t.id === dialog.editor?.id) : undefined
  const latest = changed ? { ...editable(changed), ...changed.pending } : undefined
  const review = conflict && !!dialog && (!dialog.editor?.id || !!changed)
  function acceptLatest() {
    base.current = data
    dismiss()
  }
  return (
    <>
      <div className="mast">
        <h1 id="page-title" tabIndex={-1}>
          任务
        </h1>
        {search === null ? (
          <button
            className="lookup"
            onClick={() => {
              selectDay(1)
              setSearch('')
            }}
            aria-label="全局搜索"
          >
            <Search />
            <span>搜索任务</span>
          </button>
        ) : (
          <div className="query">
            <input
              aria-label="搜索全部任务和描述"
              autoFocus
              placeholder="搜索全部任务和描述"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setSearch(null)
              }}
            />
            <Icon icon={X} label="退出搜索" onClick={() => setSearch(null)} />
          </div>
        )}
        <button className="primary" onClick={() => add(page === 3 ? 2 : page === 4 ? 3 : 0)}>
          <Plus />
          新建
        </button>
      </div>
      <nav>
        {tabs.map((tab, index) => (
          <button key={tab} aria-current={page === index && search === null ? 'page' : undefined} onClick={() => navigate(index)}>
            {tab}
          </button>
        ))}
      </nav>
      <div className="toolbar">
        {search !== null ? (
          <h3>全局搜索</h3>
        ) : (
          <>
            {page < 2 ? (
              <h3>
                <CalendarDays />
                {page ? short(day(1)) + ' — ' + short(day(7)) : short(planningDate)}
                {!page && <small>星期{week(planningDate)}</small>}
              </h3>
            ) : (
              <div className="states">
                {sections.map((title, index) => (
                  <button key={title} aria-pressed={status === index} onClick={() => setStatus(index)}>
                    {title}
                  </button>
                ))}
              </div>
            )}
            <div className="tools">
              <button
                className="settings"
                aria-label="筛选"
                aria-description={filtered + ' 个条件'}
                data-active={filtered > 0}
                onClick={() => show({ options: filter })}
              >
                <Settings2 />
                <span>筛选</span>
                {filtered > 0 && <b>{filtered}</b>}
              </button>
              <SortMenu key={page} filter={filter} update={setFiltersAndClose} priority={page !== 4} />
            </div>
          </>
        )}
      </div>
      {content()}

      {page === 2 && search === null && (
        <button className="manage" onClick={() => show({ org: true })}>
          管理分组与标签
        </button>
      )}
      {overlay()}
      {toast && (
        <div className="toast" role="status">
          {toast.text}
          {toast.undo && (
            <button
              onClick={() => {
                toast.undo?.()
                notify(null)
              }}
            >
              撤销
            </button>
          )}
        </div>
      )}
      {busy && !pending && <Saving />}
      {(error || pending) && (
        <Modal locked={!!pending} title={pending ? '核对提交结果' : '操作提示'} close={pending ? () => {} : dismiss}>
          <p role="alert">{pending ? '结果未知，请用原请求核对，避免重复记录。' : error}</p>
          {review && <p>当前日期 {planningDate}。草稿已保留，核对后请再次提交。</p>}
          {latest && (
            <div className="hint">
              最新内容
              <h3>{latest.title}</h3>
              <p>{latest.note}</p>
              <p>
                {latest.group || '未分组'} · {latest.tags.join('、') || '无标签'} · {levels[latest.priority]}优先级{' '}
                {latest.pinned ? '· 置顶' : ''}
              </p>
              <p>
                {latest.date || '无日期'} {latest.time}{' '}
                {latest.kind === 3
                  ? latest.use + (latest.yearly ? ' · 每年重复' : ' · 不重复')
                  : latest.mode + ' ' + latest.goal + ' ' + latest.unit}
              </p>
              {(latest.kind === 1 || latest.kind === 2) && (
                <p>
                  {frequency(latest)} · {latest.scheduled ? latest.basis : '周期累计'}{' '}
                  {latest.endsOn ? '截至 ' + latest.endsOn : ''}
                </p>
              )}
              <p>再次保存将以草稿覆盖以上属性。</p>
            </div>
          )}
          <footer>
            <button
              className="primary"
              disabled={busy}
              onClick={pending || error.startsWith('读取') ? retry : review ? acceptLatest : dismiss}
            >
              {pending ? '核对原请求' : error.startsWith('读取') ? '刷新' : review ? '已核对，返回草稿' : '知道了'}
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}
