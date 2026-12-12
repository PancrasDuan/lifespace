import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react'
import '../ledger/transaction-date-time-field.css'

function monthFrom(date: Date) {
  return date.toISOString().slice(0, 7)
}

export function TaskDateField({ value, onChange, today, originalDate, label = '执行日期', max = '9999-12-31', disabled = false }: {
  value: string
  onChange: (value: string) => void
  today: string
  originalDate?: string
  label?: string
  max?: string
  disabled?: boolean
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const picker = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value)
  const [month, setMonth] = useState((value || today).slice(0, 7))
  const earliestMonth = (originalDate && originalDate < today ? originalDate : today).slice(0, 7)
  const latestMonth = max.slice(0, 7)
  const dateAllowed = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && (date >= today || date === originalDate) && date <= max
  const invalidDate = Boolean(draft && !dateAllowed(draft))

  function toggle() {
    if (!open) {
      const current = value || today
      setDraft(current)
      setMonth(current.slice(0, 7))
    }
    setOpen(!open)
  }

  useLayoutEffect(() => {
    if (disabled) {
      setOpen(false)
      return
    }
    const button = trigger.current
    const panel = picker.current
    if (!open || !panel || !button) return

    panel.showPopover()
    const position = () => {
      const anchor = button.getBoundingClientRect()
      const { width, height } = panel.getBoundingClientRect()
      const margin = 12
      const left = Math.max(margin, Math.min(anchor.left, innerWidth - width - margin))
      const below = anchor.bottom + 8
      const above = anchor.top - height - 8
      const top = below + height <= innerHeight - margin
        ? below
        : above >= margin ? above : Math.max(margin, (innerHeight - height) / 2)
      panel.style.left = `${left}px`
      panel.style.top = `${top}px`
    }
    position()
    panel.focus({ preventScroll: true })

    function dismissOutside(event: MouseEvent) {
      const target = event.target as Node
      if (panel?.contains(target) || button?.contains(target)) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }

    function handleKeyboard(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        setOpen(false)
        return
      }
      if (event.key !== 'Tab' || !panel?.contains(event.target as Node)) return
      const controls = panel.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    // Consume the outside click before it can activate the parent form.
    document.addEventListener('click', dismissOutside, true)
    document.addEventListener('keydown', handleKeyboard, true)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      document.removeEventListener('click', dismissOutside, true)
      document.removeEventListener('keydown', handleKeyboard, true)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      panel.hidePopover()
      requestAnimationFrame(() => {
        if (!picker.current?.matches(':popover-open')) button.focus({ preventScroll: true })
      })
    }
  }, [open, disabled])

  const first = new Date(`${month}-01T12:00:00Z`)
  const offset = (first.getUTCDay() + 6) % 7
  const last = new Date(first)
  last.setUTCMonth(last.getUTCMonth() + 1, 0)

  function shiftMonth(delta: number) {
    const date = new Date(first)
    date.setUTCMonth(date.getUTCMonth() + delta)
    setMonth(monthFrom(date))
  }

  return <div className="task-date-field" ref={field}>
    <label htmlFor={id}>{label}</label>
    <button id={id} ref={trigger} type="button" className="task-date-trigger"
      disabled={disabled} aria-label={`选择${label}`} aria-describedby={`${id}-value`}
      aria-haspopup="dialog" aria-expanded={open && !disabled}
      aria-controls={open && !disabled ? `${id}-calendar` : undefined} onClick={toggle}>
      <span id={`${id}-value`}>{value || '选择日期'}</span><CalendarDays size={20} aria-hidden="true" />
    </button>
    {open && !disabled && createPortal(
      <div id={`${id}-calendar`} ref={picker} popover="manual" role="dialog" tabIndex={-1}
        aria-label={`选择${label}`} className="lp-time-popover task-date-picker"
        onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault()
          if (event.key === 'Tab') event.stopPropagation()
        }}>
        <header className="lp-tp-header">
          <h3>选择{label}</h3>
          <button type="button" aria-label="关闭日期选择" onClick={() => setOpen(false)}><X size={17} /></button>
        </header>
        <div className="task-date-entry">
          <label htmlFor={`${id}-entry`}>输入日期</label>
          <input id={`${id}-entry`} type="date" value={draft} max={max}
            min={originalDate && originalDate < today ? originalDate : today}
            aria-invalid={invalidDate} aria-describedby={invalidDate ? `${id}-date-error` : undefined}
            onChange={event => {
              const date = event.target.value
              setDraft(date)
              if (dateAllowed(date)) setMonth(date.slice(0, 7))
            }} />
          {invalidDate && <p className="task-date-error" id={`${id}-date-error`}>请选择允许的日期，最晚为 {max}。</p>}
        </div>
        <div className="lp-tp-body">
          <section className="lp-tp-calendar" aria-label={`${label}日历`}>
            <div className="lp-tp-month-nav">
              <button type="button" aria-label="上个月" disabled={month <= earliestMonth} onClick={() => shiftMonth(-1)}><ChevronLeft size={16} /></button>
              <input type="month" aria-label="显示月份" value={month} min={earliestMonth} max={latestMonth}
                onChange={event => {
                  const next = event.target.value
                  if (/^\d{4}-\d{2}$/.test(next) && next >= earliestMonth && next <= latestMonth) setMonth(next)
                }} />
              <button type="button" aria-label="下个月" disabled={month >= latestMonth} onClick={() => shiftMonth(1)}><ChevronRight size={16} /></button>
            </div>
            <div className="lp-tp-weekdays" aria-hidden="true">{['一', '二', '三', '四', '五', '六', '日'].map(day => <span key={day}>{day}</span>)}</div>
            <div className="lp-tp-days">
              {Array.from({ length: 42 }, (_, index) => {
                const day = index - offset + 1
                if (day < 1 || day > last.getUTCDate()) return <span key={index} aria-hidden="true" />
                const date = `${month}-${String(day).padStart(2, '0')}`
                return <button key={index} type="button"
                  className={`lp-tp-day ${date === draft ? 'is-selected' : ''} ${date === today ? 'is-today' : ''}`}
                  aria-label={date} aria-pressed={date === draft} aria-current={date === today ? 'date' : undefined}
                  disabled={!dateAllowed(date)} onClick={() => setDraft(date)}>{day}</button>
              })}
            </div>
          </section>
        </div>
        <footer className="lp-tp-footer task-date-actions">
          <button type="button" className="lp-tp-cancel" onClick={() => setOpen(false)}>取消</button>
          <button type="button" className="lp-tp-confirm" disabled={!dateAllowed(draft)} onClick={() => {
            onChange(draft)
            setOpen(false)
          }}>确认日期</button>
        </footer>
      </div>,
      field.current?.closest('dialog, [role=dialog]') ?? document.body,
    )}
  </div>
}
