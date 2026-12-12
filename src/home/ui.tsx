import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Maximize2, Minimize2, Sparkles, X } from 'lucide-react'
import { MaterialIcon } from '../app/MaterialIcon'

export type CardKind = 'time' | 'weather' | 'calendar' | 'domains' | 'ai' | 'horoscope'
const panels = {
  time: ['世界时间', 'globe'],
  weather: ['今日天气', 'sunny'],
  calendar: ['日期与黄历', 'calendar_month'],
  domains: ['DNSHE 域名', 'language'],
  ai: ['服务状态', 'monitoring'],
  horoscope: ['星座运势', 'auto_awesome'],
} as const

export function Panel({ kind, children, footer, open, refresh, loading, actions }: { kind: CardKind; children: ReactNode; footer?: ReactNode; open?: () => void; refresh?: () => void; loading?: boolean; actions?: ReactNode }) {
  const [title, icon] = panels[kind]
  return <article className={`info-panel home-panel panel-${kind}`} aria-label={title}>
    <div className="panel-heading">
      {open ? <h2><button className="home-panel-title" type="button" aria-label={`查看${title}详情`} onClick={open}>
        <MaterialIcon name={icon} /><span>{title}</span><MaterialIcon name="chevron_right" className="panel-chevron" />
      </button></h2> : <span><Sparkles aria-hidden="true" /><h2>{title}</h2></span>}
      {actions && <div className="panel-heading-actions">{actions}</div>}
    </div>
    <div className="panel-open">{children}</div>
    {(footer || refresh) && <div className="panel-footer"><span>{footer}</span>{refresh && <button type="button" onClick={refresh} aria-label={`刷新${title}`} disabled={loading}>
      <MaterialIcon name="refresh" className={loading ? 'spinning' : ''} />
    </button>}</div>}
  </article>
}

export function Modal({ title, children, close, description, className = '', expandable = false }: { title: string; children: ReactNode; close: () => void; description?: string; className?: string; expandable?: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  const descriptionId = useId()
  useEffect(() => {
    const dialog = ref.current
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const position = { left: window.scrollX, top: window.scrollY }
    const pagePath = window.location.pathname
    if (!dialog?.open) dialog?.showModal()
    return () => {
      dialog?.close()
      if (opener?.isConnected && window.location.pathname === pagePath) {
        opener.focus({ preventScroll: true })
        window.scrollTo({ ...position, behavior: 'instant' })
      }
    }
  }, [])
  return <dialog className={`modal ${className}${expanded ? ' expanded' : ''}`} ref={ref} aria-label={title} aria-describedby={description ? descriptionId : undefined} onClose={close} onClick={event => {
    if (event.target !== event.currentTarget) return
    const box = event.currentTarget.getBoundingClientRect()
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close()
  }}><header><div><span className="eyebrow">LifeSpace</span><h2>{title}</h2>{description && <p className="modal-description" id={descriptionId}>{description}</p>}</div><div className="modal-actions">{expandable && <button aria-label={expanded ? `恢复${title}窗口` : `展开${title}窗口`} onClick={() => setExpanded(value => !value)}>{expanded ? <Minimize2 size={20} /> : <Maximize2 size={20} />}</button>}<button aria-label="关闭详情" onClick={close}><X size={22} /></button></div></header>{children}</dialog>
}
