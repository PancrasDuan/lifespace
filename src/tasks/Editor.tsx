import { createContext, useContext, useState, useRef, useLayoutEffect, type ReactNode } from 'react'
import {
  Plus,
  ArrowDownWideNarrow,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Check,
  CalendarDays,
  Clock3,
  X,
  type LucideIcon,
} from 'lucide-react'
import { calendar, blank, frequency, kinds, levels, periods, span, type Workspace, type Filter, type Draft } from './data'

export const WorkspaceContext = createContext<Workspace>(null!)
type Field = { value: string; change: (v: string) => void }
type ChoiceProps = Field & { label: string; options: string[]; group?: boolean }
export function Icon({
  icon: Symbol,
  label,
  onClick,
  styleName = '',
  ...attrs
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string; styleName?: string }) {
  return (
    <button type="button" title={label} aria-label={label} className={'icon ' + styleName} onClick={onClick} {...attrs}>
      <Symbol />
    </button>
  )
}
export function Confirm({
  action,
  children,
  cancel,
  accept,
}: {
  action: string
  children: ReactNode
  cancel: () => void
  accept: () => void
}) {
  return (
    <Modal title={action + '？'} close={cancel} styleName={action === '归档' ? 'confirmation' : 'confirmation danger'}>
      <p>{children}</p>
      <footer>
        <button type="button" onClick={cancel}>
          取消
        </button>
        <button type="button" className="primary" onClick={accept}>
          确认{action}
        </button>
      </footer>
    </Modal>
  )
}
export function Modal({
  title,
  close,
  children,
  dirty = false,
  styleName = '',
  anchor,
  locked = false,
}: {
  locked?: boolean
  title: string
  close: () => void
  children: ReactNode
  dirty?: boolean
  styleName?: string
  anchor?: HTMLElement
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [discard, setDiscard] = useState(false)
  useLayoutEffect(() => {
    const panel = ref.current!
    const origin = document.activeElement as HTMLElement | null
    panel.showModal()
    panel.querySelector<HTMLElement>('.titleInput,.groupSearch,.tagSearch')?.focus({ preventScroll: true })
    function position() {
      if (!anchor) return
      const box = anchor.getBoundingClientRect()
      panel.style.left = Math.max(12, box.right - panel.offsetWidth) + 'px'
      const above = box.top - panel.offsetHeight - 4
      const below = box.bottom + 4
      panel.style.top =
        Math.max(
          12,
          below + panel.offsetHeight <= innerHeight - 12 ? below : above >= 12 ? above : innerHeight - panel.offsetHeight - 12,
        ) + 'px'
    }
    position()
    window.addEventListener('resize', position)
    return () => {
      window.removeEventListener('resize', position)
      // The same dialog can switch from an anchored menu to a centered form.
      panel.style.removeProperty('left')
      panel.style.removeProperty('top')
      panel.close()
      if (origin?.isConnected) origin.focus({ preventScroll: true })
      requestAnimationFrame(() => {
        if (document.activeElement === document.body && !document.querySelector('dialog[open]'))
          (origin?.isConnected && origin !== document.body
            ? origin
            : document.querySelector<HTMLElement>('.route-tasks nav [aria-current],.route-tasks .query input')
          )?.focus({ preventScroll: true })
      })
    }
  }, [anchor])
  const exit = () => (locked ? undefined : dirty ? setDiscard(true) : close())
  return (
    <dialog
      className={styleName}
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        event.stopPropagation()
        event.preventDefault()
        exit()
      }}
      onClick={(event) => {
        if (event.target === ref.current && !dirty && !locked) close()
      }}
    >
      <div className="dialogBody">
        <header>
          <h2>{title}</h2>
          {!locked && <Icon icon={X} label="关闭" onClick={exit} />}
        </header>
        {children}
      </div>
      {discard && (
        <Confirm action="放弃修改" cancel={() => setDiscard(false)} accept={close}>
          尚未保存的内容将丢失。
        </Confirm>
      )}
    </dialog>
  )
}
export function DateField({
  label,
  value,
  change,
  optional = false,
  min = '0001-01-01',
  max = '9999-12-31',
}: Field & { label: string; min?: string; max?: string; optional?: boolean }) {
  const { day } = calendar(useContext(WorkspaceContext).planningDate)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value)
  const [month, setMonth] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const close = () => {
    setOpen(false)
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
  }
  const valid = (date: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    date >= min &&
    date <= max &&
    !isNaN(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date
  const first = new Date(month + '-01T00:00:00Z')
  const offset = (first.getUTCDay() + 6) % 7
  const last = new Date(first)
  last.setUTCMonth(last.getUTCMonth() + 1, 0)
  function shift(delta: number) {
    const next = new Date(first)
    next.setUTCMonth(next.getUTCMonth() + delta)
    setMonth(next.toISOString().slice(0, 7))
  }
  return (
    <div className="dateField">
      <span>{label}</span>
      <button
        type="button"
        ref={trigger}
        aria-label={'选择' + label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setDraft(value)
          setMonth((value || day(0)).slice(0, 7))
          setOpen(true)
        }}
      >
        {value || (optional ? '无日期' : '选择日期')}
        <CalendarDays />
      </button>
      {open && (
        <Modal title={'选择' + label} close={close}>
          <div className="calendarBody">
            <input
              aria-label="输入日期"
              placeholder="YYYY-MM-DD"
              value={draft}
              maxLength={10}
              onChange={(event) => {
                const date = event.target.value
                setDraft(date)
                if (valid(date)) setMonth(date.slice(0, 7))
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.preventDefault()
              }}
            />
            {draft.length === 10 && !valid(draft) && (
              <p role="alert">
                {draft > max ? '最晚可选 ' + max : draft < min ? '最早可选 ' + min : '请输入有效日期，如 2026-12-13'}
              </p>
            )}
            <div className="monthNav">
              <Icon icon={ChevronLeft} label="上个月" disabled={month <= min.slice(0, 7)} onClick={() => shift(-1)} />
              <strong aria-live="polite">
                {month.slice(0, 4)} 年 {Number(month.slice(5))} 月
              </strong>
              <Icon icon={ChevronRight} label="下个月" disabled={month >= max.slice(0, 7)} onClick={() => shift(1)} />
            </div>
            <div className="lp-tp-weekdays">
              {[...'一二三四五六日'].map((name) => (
                <span key={name}>{name}</span>
              ))}
            </div>
            <div className="lp-tp-days">
              {Array.from({ length: offset + last.getUTCDate() }, (_, index) => {
                const number = index - offset + 1
                const date = month + '-' + String(number).padStart(2, '0')
                if (number < 1) return <span key={index} />
                return (
                  <button
                    key={index}
                    type="button"
                    aria-label={date}
                    aria-pressed={draft === date}
                    disabled={!valid(date)}
                    className={'lp-tp-day' + (date === draft ? ' is-selected' : '') + (date === day(0) ? ' is-today' : '')}
                    onClick={() => setDraft(date)}
                  >
                    {number}
                  </button>
                )
              })}
            </div>
          </div>
          <footer>
            {optional && (
              <button type="button" onClick={() => setDraft('')}>
                无日期
              </button>
            )}
            <button type="button" onClick={close}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={!valid(draft) && !(optional && !draft)}
              onClick={() => {
                change(draft)
                close()
              }}
            >
              确认日期
            </button>
          </footer>
        </Modal>
      )}
    </div>
  )
}
function Choice({ label, options, value, change, group = false }: ChoiceProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [query, search] = useState('')
  const choose = (option: string) => {
    change(option)
    setAnchor(null)
  }
  const term = query.trim()
  return (
    <>
      <button
        type="button"
        className="choice"
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        aria-label={label + '：' + (value || '未分组')}
        onClick={(event) => {
          search('')
          setAnchor(event.currentTarget)
        }}
      >
        <span>{value || '未分组'}</span>
        <ChevronDown />
      </button>
      {anchor && (
        <Modal title={label} styleName="actionPanel" anchor={anchor} close={() => setAnchor(null)}>
          {group && (
            <input
              className="groupSearch"
              aria-label="搜索或新建分组"
              placeholder="搜索或新建分组"
              value={query}
              onChange={(event) => search(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  if (term) choose(term)
                }
              }}
            />
          )}
          <div className="menu">
            {options
              .filter((option) => option.toLowerCase().includes(term.toLowerCase()))
              .map((option) => (
                <button type="button" key={option} aria-pressed={option === value} onClick={() => choose(option)}>
                  {option || '未分组'}
                  {option === value && <Check />}
                </button>
              ))}
            {term && !options.includes(term) && (
              <button type="button" onClick={() => choose(term)}>
                <Plus />
                新建「{term}」
              </button>
            )}
          </div>
        </Modal>
      )}
    </>
  )
}
export function Select(props: ChoiceProps) {
  return (
    <div className="dateField">
      <span>{props.label}</span>
      <Choice {...props} />
    </div>
  )
}
export function TimeField({ value, change }: Field) {
  const [draft, setDraft] = useState<string | null>(null)
  const parts = (draft || '09:00').split(':')
  const valid = /^([01]\d|2[0-3]):[0-5]\d$/.test(draft ?? '')
  const columns = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!valid) return
    for (const list of columns.current!.querySelectorAll<HTMLElement>('.timeList')) {
      const selected = list.querySelector<HTMLElement>('[aria-pressed=true]')!
      if (selected) list.scrollTop = selected.offsetTop - (list.clientHeight - selected.offsetHeight) / 2
    }
  }, [draft, valid])
  function pick(index: number, number: string) {
    const next = valid ? [...parts] : ['09', '00']
    next[index] = number
    setDraft(next.join(':'))
  }
  return (
    <div className="dateField">
      <span>时间（可选）</span>
      <button type="button" aria-label="选择时间" onClick={() => setDraft(value || '09:00')}>
        {value || '无时间'}
        <Clock3 />
      </button>
      {draft !== null && (
        <Modal title="选择时间" close={() => setDraft(null)}>
          <input
            aria-label="输入时间"
            placeholder="HH:MM"
            maxLength={5}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault()
            }}
          />
          {draft && !valid && <p role="alert">请输入 24 小时制时间，如 09:30</p>}
          <div className="timeColumns" ref={columns}>
            {[24, 60].map((count, index) => (
              <div key={count}>
                <strong>{index ? '分钟' : '小时'}</strong>
                <div className="timeList" role="group" aria-label={index ? '分钟' : '小时'}>
                  {Array.from({ length: count }, (_, number) => {
                    const text = String(number).padStart(2, '0')
                    return (
                      <button
                        type="button"
                        key={text}
                        aria-pressed={valid && parts[index] === text}
                        onClick={() => pick(index, text)}
                      >
                        {text}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
          <footer>
            <button type="button" onClick={() => setDraft('')}>
              无时间
            </button>
            <button type="button" onClick={() => setDraft(null)}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={!!draft && !valid}
              onClick={() => {
                change(draft)
                setDraft(null)
              }}
            >
              确认时间
            </button>
          </footer>
        </Modal>
      )}
    </div>
  )
}
function TagField({ value, change }: { value: string[]; change: (v: string[]) => void }) {
  const [text, setText] = useState('')
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const { tags } = useContext(WorkspaceContext)
  const [options, setOptions] = useState(() => tags.map((t) => t.name))
  const term = text.trim().replace(/^#+/, '').trim()
  const matches = options.filter((tag) => tag.toLowerCase().includes(term.toLowerCase()))
  const exact = matches.find((tag) => tag.toLowerCase() === term.toLowerCase())
  const remove = (tag: string) => change(value.filter((name) => name !== tag))
  function add(tag: string) {
    if (!tag) return
    if (!options.includes(tag)) setOptions([tag, ...options])
    if (!value.includes(tag)) change([...value, tag])
    setText('')
  }
  const close = () => {
    setAnchor(null)
    setText('')
  }
  return (
    <div className="dateField">
      <span>标签</span>
      <div className="tagEditor" role="group" aria-label="标签">
        <button
          type="button"
          className="choice"
          aria-label="选择标签"
          aria-description={value.length ? '已选：' + value.join('、') : '未选择'}
          aria-haspopup="dialog"
          aria-expanded={!!anchor}
          onClick={(event) => setAnchor(event.currentTarget)}
        >
          {!value.length && '选择标签'}
          <ChevronDown />
        </button>
        {value.map((tag) => (
          <span key={tag} className={'tag shade' + (tags.find((t) => t.name === tag)?.color ?? tag.charCodeAt(0) % 5)}>
            <span>#{tag}</span>
            <button type="button" aria-label={'移除标签' + tag} onClick={() => remove(tag)}>
              <X />
            </button>
          </span>
        ))}
      </div>
      {anchor && (
        <Modal title="选择标签" styleName="actionPanel tagPanel" anchor={anchor} close={close}>
          <input
            className="tagSearch"
            aria-label="添加标签"
            placeholder="搜索或输入新标签"
            enterKeyHint="done"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
              event.preventDefault()
              add(exact || term)
            }}
          />
          <p className="tagHelp" role="status">
            {term && !exact ? '按回车新建「' + term + '」' : '可多选，输入新名称后按回车'}
          </p>
          <div className="menu tagOptions">
            {matches.map((tag) => (
              <button
                type="button"
                key={tag}
                aria-pressed={value.includes(tag)}
                onClick={() => (value.includes(tag) ? remove(tag) : add(tag))}
              >
                #{tag}
                {value.includes(tag) && <Check />}
              </button>
            ))}
          </div>
          <footer>
            <small>已选 {value.length} 个</small>
            <button type="button" className="primary" onClick={close}>
              完成
            </button>
          </footer>
        </Modal>
      )}
    </div>
  )
}
export function Editor({
  original,
  close,
  save,
}: {
  original: Draft
  close: () => void
  save: (item: Draft, deferred: boolean) => void
}) {
  const { groups, planningDate } = useContext(WorkspaceContext)
  // Browser Back must have the same discard guard as Escape. Native dialog
  // cancellation handles Android's close request, popstate covers history Back.
  useLayoutEffect(() => {
    const state = { taskEditor: true }
    history.pushState(state, '')
    function back() {
      if (location.pathname !== '/tasks') return
      history.pushState(state, '')
      const panel = Array.from(document.querySelectorAll<HTMLDialogElement>('.route-tasks dialog[open]')).at(-1)
      panel?.dispatchEvent(new Event('cancel', { cancelable: true }))
    }
    window.addEventListener('popstate', back)
    return () => {
      window.removeEventListener('popstate', back)
      if (history.state?.taskEditor && location.pathname === '/tasks') history.back()
    }
  }, [])
  const { dateInfo } = calendar(planningDate)
  const initial = { ...original, ...original.pending, md: original.unknown ? original.date.slice(-5) : '' }
  const [draft, setDraft] = useState(initial)
  const [drafts, setDrafts] = useState<Record<number, typeof initial>>({})
  const [error, setError] = useState<Record<string, string>>({})
  const edit = original.id != null
  const change = (patch: Partial<typeof initial>) => {
    setDraft((current) => ({ ...current, ...patch }))
    setError({})
  }
  const field = (key: keyof typeof initial) => ({
    value: draft[key] as string,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change({ [key]: event.target.value }),
  })
  const kind = draft.kind
  const recurring = kind === 1 || kind === 2
  const special = kind === 3
  const monthlyDay = special && draft.unknown
  const planKeys = ['period', 'interval', 'scheduled', 'basis', 'goal', 'mode', 'unit', 'weekdays', 'time', 'endsOn'] as const
  const deferred =
    edit &&
    recurring &&
    (original.date <= planningDate || !!original.periods?.[0].hasOccurrence) &&
    planKeys.some((key) => JSON.stringify(draft[key]) !== JSON.stringify(original[key]))
  function switchTo(index: number) {
    if (index === kind) return
    setDrafts({ ...drafts, [kind]: draft })
    const { title, note, group, tags, pinned } = draft
    setDraft({ ...(drafts[index] ?? { ...blank(index, planningDate), md: '' }), title, note, group, tags, pinned })
    setError({})
  }
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    function fail(group: string, selector: string, message: string) {
      setError({ group, message })
      const field = event.currentTarget.querySelector<HTMLElement>(selector)!
      field.focus({ preventScroll: true })
      field.scrollIntoView({ block: 'center' })
    }
    if (draft.title.trim().length > 200) return fail('title', '.titleInput', '标题最多 200 个字符')
    if (!draft.title.trim()) return fail('title', '.titleInput', '请输入标题')
    if (!monthlyDay && kind !== 0 && !draft.date) return fail('date', '.dateField button[aria-label^="选择"]', '请选择日期')
    if (
      monthlyDay &&
      (!/^\d\d-\d\d$/.test(draft.md || '') ||
        isNaN(Date.parse('2000-' + draft.md)) ||
        new Date('2000-' + draft.md).toISOString().slice(5, 10) !== draft.md)
    )
      return fail('date', '[placeholder="MM-DD"]', '请填写有效月日，如 08-15')
    if (recurring && draft.endsOn && draft.endsOn < draft.date)
      return fail('period', '[aria-label="选择截止日期"]', '截止日期不能早于开始日期')
    if (recurring && (!Number.isInteger(Number(draft.interval)) || Number(draft.interval) < 1))
      return fail('period', '[aria-label="周期间隔"]', '间隔必须是正整数')
    if (!special && draft.mode !== '直接完成') {
      if (!event.currentTarget.querySelector<HTMLInputElement>('[aria-label="达标数量"]')!.validity.valid)
        return fail(
          'goal',
          '[aria-label="达标数量"]',
          draft.mode === '累计次数' ? '次数必须是正整数' : '数量应大于 0，最多两位小数',
        )
      if (!draft.unit.trim()) return fail('goal', '[aria-label="单位"]', '请填写单位')
    }
    const result = { ...draft, title: draft.title.trim(), goal: String(draft.goal), interval: Number(draft.interval) }
    if (monthlyDay) result.date = '--' + draft.md
    if (!result.date) result.time = ''
    save(result, deferred)
  }
  const info =
    special && monthlyDay
      ? /^\d\d-\d\d$/.test(draft.md) &&
        !isNaN(Date.parse('2000-' + draft.md)) &&
        new Date('2000-' + draft.md).toISOString().slice(5, 10) === draft.md
        ? dateInfo({ ...draft, date: '--' + draft.md })
        : null
      : special && draft.date
        ? dateInfo(draft)
        : null
  const rule = (item: Draft) =>
    `${frequency(item)}${item.scheduled ? '执行' : '累计'} ${item.goal} ${item.unit}${item.scheduled ? ' · 按' + item.basis : ''}${item.time ? ' · ' + item.time : ''}${item.endsOn ? ' · 截至 ' + item.endsOn : ''}`
  return (
    <Modal
      title={edit ? '编辑' + kinds[kind] : '新建事项'}
      close={close}
      dirty={JSON.stringify(draft) !== JSON.stringify(initial)}
    >
      <form noValidate onSubmit={submit}>
        {!edit && (
          <div className="switch">
            {kinds.map((label, index) => (
              <button key={label} type="button" aria-pressed={index === kind} onClick={() => switchTo(index)}>
                {label}
              </button>
            ))}
          </div>
        )}
        <input
          className="titleInput"
          aria-required="true"
          aria-invalid={error.group === 'title'}
          aria-label="标题"
          autoFocus
          placeholder={['准备做什么？', '想定期完成什么？', '想培养什么习惯？', '记住一个重要的日子'][kind]}
          {...field('title')}
        />
        {error.group === 'title' && <p role="alert">{error.message}</p>}
        <textarea aria-label="描述" rows={2} placeholder="添加描述…" {...field('note')} />
        {special && (
          <Select
            label="日期用途"
            options={['普通日期', '纪念日', '生日']}
            value={draft.use}
            change={(use) => change({ use, yearly: use !== '普通日期', unknown: false, date: draft.unknown ? '' : draft.date })}
          />
        )}
        {draft.use === '生日' && (
          <label>
            只记月日
            <input
              type="checkbox"
              role="switch"
              checked={draft.unknown}
              onChange={(event) => change({ unknown: event.target.checked, md: draft.date.slice(-5), date: '' })}
            />
          </label>
        )}
        {kind === 1 && !edit && (
          <Select
            label="执行方式"
            options={['定期执行', '周期累计']}
            value={draft.scheduled ? '定期执行' : '周期累计'}
            change={(mode) => change({ scheduled: mode === '定期执行', time: '', weekdays: [], basis: '计划日期' })}
          />
        )}
        {edit &&
        recurring &&
        (original.periods?.length !== 1 || original.date <= planningDate || original.periods[0].hasOccurrence) ? (
          <p className="hint">
            开始日期　{draft.date} · {draft.scheduled ? '定期执行' : '周期累计'}
          </p>
        ) : monthlyDay ? (
          <label>
            月日
            <input placeholder="MM-DD" {...field('md')} />
          </label>
        ) : (
          <DateField
            label={recurring ? '开始日期' : '日期'}
            optional={kind === 0}
            value={draft.date}
            change={(date) => change({ date, time: date ? draft.time : '' })}
          />
        )}
        {error.group === 'date' && <p role="alert">{error.message}</p>}
        {(kind === 0 || draft.scheduled) && draft.date && <TimeField value={draft.time} change={(time) => change({ time })} />}
        {special && draft.use === '普通日期' && (
          <label>
            每年重复
            <input
              type="checkbox"
              role="switch"
              checked={draft.yearly}
              onChange={(event) => change({ yearly: event.target.checked })}
            />
          </label>
        )}
        {recurring && (
          <div className="dateField">
            每隔
            <div className="line">
              <input aria-label="周期间隔" type="number" min="1" required {...field('interval')} />
              <Choice
                label="周期单位"
                options={periods}
                value={draft.period}
                change={(period) => change({ period, weekdays: [] })}
              />
            </div>
          </div>
        )}
        {error.group === 'period' && <p role="alert">{error.message}</p>}
        {draft.scheduled && (
          <Select
            label="重复依据"
            options={['计划日期', '完成日期']}
            value={draft.basis}
            change={(basis) => change({ basis, weekdays: [] })}
          />
        )}
        {draft.scheduled && draft.period === '周' && draft.basis === '计划日期' && (
          <details>
            <summary>
              指定星期{draft.weekdays.length ? ' · ' + draft.weekdays.map((i) => '一二三四五六日'[i - 1]).join('、') : '（可选）'}
            </summary>
            <div className="days">
              {span.map((i) => (
                <button
                  type="button"
                  key={i}
                  aria-pressed={draft.weekdays.includes(i)}
                  onClick={() =>
                    change({
                      weekdays: draft.weekdays.includes(i)
                        ? draft.weekdays.filter((v) => v !== i)
                        : [...draft.weekdays, i].sort(),
                    })
                  }
                >
                  {'一二三四五六日'[i - 1]}
                </button>
              ))}
            </div>
          </details>
        )}
        {recurring && (
          <DateField label="截止日期" optional min={draft.date} value={draft.endsOn} change={(endsOn) => change({ endsOn })} />
        )}
        {!special && (
          <Select
            label="完成方式"
            options={['直接完成', '累计次数', '累计数量']}
            value={draft.mode}
            change={(mode) => change({ mode, goal: '1', unit: mode === '累计数量' ? '分钟' : '次' })}
          />
        )}
        {!special && draft.mode !== '直接完成' && (
          <div className="dateField">
            达标要求
            <div className="line">
              <input
                aria-label="达标数量"
                type="number"
                min={draft.mode === '累计次数' ? 1 : 0.01}
                step={draft.mode === '累计次数' ? 1 : 0.01}
                required
                {...field('goal')}
              />
              <input aria-label="单位" required placeholder="单位" {...field('unit')} />
            </div>
          </div>
        )}
        {error.group === 'goal' && <p role="alert">{error.message}</p>}
        {recurring && (
          <p className="hint">
            {deferred ? (
              <>
                本期　{rule(original)}
                <br />
                下期　{rule(draft)}
              </>
            ) : (
              rule(draft)
            )}
          </p>
        )}
        {info && (
          <p className="hint">
            {info.label} {info.delta !== 0 && Math.abs(info.delta) + ' 天'}
          </p>
        )}
        <Select
          group
          label="分组"
          options={['', ...groups.map((g) => g.name)]}
          value={draft.group}
          change={(group) => change({ group })}
        />
        <TagField value={draft.tags} change={(tags) => change({ tags })} />
        {!special && (
          <Select
            label="优先级"
            options={levels}
            value={levels[draft.priority]}
            change={(level) => change({ priority: levels.indexOf(level) })}
          />
        )}
        <label>
          置顶
          <input
            type="checkbox"
            role="switch"
            checked={draft.pinned}
            onChange={(event) => change({ pinned: event.target.checked })}
          />
        </label>
        <footer>
          <button type="button" onClick={close}>
            取消
          </button>
          <button className="primary">保存</button>
        </footer>
      </form>
    </Modal>
  )
}
export function SortMenu({ filter, update, priority }: { filter: Filter; update: (v: Filter) => void; priority: boolean }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const choose = (patch: Filter) => {
    update({ ...filter, ...patch })
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  return (
    <div
      className="sort"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setOpen(false)
          trigger.current?.focus()
        }
      }}
    >
      <button
        ref={trigger}
        className="settings"
        aria-label="排序"
        aria-expanded={open}
        data-active={!!(filter.order || filter.groups)}
        onClick={() => setOpen(!open)}
      >
        <ArrowDownWideNarrow />
        <span>排序</span>
      </button>
      {open && (
        <div className="sortList" role="group" aria-label="排序方式">
          {['默认', '名称', '日期', ...(priority ? ['优先级'] : [])].map((label) => {
            const selected = (filter.order || '默认') === label
            return (
              <button key={label} aria-pressed={selected} onClick={() => choose({ order: label === '默认' ? '' : label })}>
                {label}
                {selected && <Check />}
              </button>
            )
          })}
          <button role="switch" aria-checked={!!filter.groups} onClick={() => choose({ groups: !filter.groups })}>
            按分组展示
            <i />
          </button>
        </div>
      )}
    </div>
  )
}
