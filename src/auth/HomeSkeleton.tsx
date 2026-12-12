import { Activity, CalendarDays, Clock3, CloudSun, Globe, Search, Settings2, Sparkles } from 'lucide-react'
import { AppLayout } from '../app/AppLayout'
import '../home/sage-home.css'
import './home-skeleton.css'

const cards = [
  { kind: 'time', title: '世界时间', icon: Clock3 },
  { kind: 'weather', title: '今日天气', icon: CloudSun },
  { kind: 'calendar', title: '日期与黄历', icon: CalendarDays },
  { kind: 'ai', title: '服务状态', icon: Activity },
  { kind: 'domains', title: 'DNSHE 域名', icon: Globe },
  { kind: 'horoscope', title: '星座运势', icon: Sparkles },
]

const groups = [
  { className: 'day-overview', cards: cards.slice(0, 3) },
  { className: 'operations-overview', cards: cards.slice(3, 5) },
  { className: 'zodiac-overview', cards: cards.slice(5) },
]

// The inert skeleton carries no account information and mounts no data hooks.
export function HomeSkeleton() {
  return <section className="auth-loading" role="status" aria-label="正在确认访问资格" aria-busy="true">
    <span className="skeleton-sr-only">正在确认访问资格，请稍候。</span>
    <div inert aria-hidden="true">
      <AppLayout page="home" className="home-app"><div className="auth-home-skeleton">
        <header className="home-header">
          <div className="home-intro"><h1>LifeSpace<span>.</span></h1><p><span className="skeleton-bar skeleton-caption" /></p></div>
          <div className="home-header-actions">
            <div className="search-box"><Search size={20} /><span className="skeleton-bar skeleton-search" /></div>
            <button className="home-settings" type="button" disabled><Settings2 size={18} /></button>
          </div>
        </header>
        {groups.map(group => <div className={group.className} key={group.className}>
          {group.cards.map(({ kind, title, icon: Icon }) => <article className={`info-panel panel-${kind}`} key={kind}>
            <div className="panel-heading"><span><Icon size={17} /><h2>{title}</h2></span></div>
            <div className="skeleton-card-content">
              <span className="skeleton-bar skeleton-value" /><span className="skeleton-bar" /><span className="skeleton-bar skeleton-short" />
            </div>
          </article>)}
        </div>)}
      </div></AppLayout>
    </div>
  </section>
}
