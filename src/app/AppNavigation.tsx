import { Bookmark, Star } from 'lucide-react'
import { useContext, useLayoutEffect, useRef } from 'react'
import { AccountMenu } from '../auth/AccountMenu'
import { VerifiedIdentityContext } from '../auth/identity'
import { MaterialIcon } from './MaterialIcon'
import { PageLink } from './navigation'

export type AppPage = 'home' | 'news' | 'adventure' | 'finance' | 'token' | 'tasks' | 'bookmarks' | 'stars'

const items = [
  { page: 'home', title: '首页', href: '/', icon: 'home' },
  { page: 'news', title: '新闻', href: '/news', icon: 'newspaper' },
  { page: 'adventure', title: '人生冒险', href: '/adventure', icon: 'volcano' },
  { page: 'finance', title: '财务', href: '/finance', icon: 'wallet' },
  { page: 'token', title: 'Token', href: '/token', icon: 'monitoring' },
  { page: 'tasks', title: '任务', href: '/tasks', icon: 'task_alt' },
  { page: 'bookmarks', title: '书签', href: '/bookmarks', icon: 'bookmark' },
  { page: 'stars', title: '星标', href: '/stars', icon: 'star' },
] as const

const placeholders = [
  { title: '个人目标', icon: 'target' },
  { title: '股票行情', icon: 'show_chart' },
]

export function AppNavigation({ page }: { page: AppPage }) {
  const identity = useContext(VerifiedIdentityContext)
  const nav = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const list = nav.current
    if (list && list.scrollWidth > list.clientWidth) {
      // 仅移动底栏，避免 scrollIntoView 改变浏览器首次 Tab 的起点。
      const active = list.querySelector('[aria-current="page"]')?.getBoundingClientRect()
      if (!active) return
      const bounds = list.getBoundingClientRect()
      if (active.left < bounds.left) list.scrollLeft += active.left - bounds.left
      else if (active.right > bounds.right) list.scrollLeft += active.right - bounds.right
    }
  }, [page])
  return <aside className="app-navigation" aria-label="主导航">
    <PageLink className="brand-mark" href="/" aria-label="LifeSpace 首页">
      <img src="/favicon.svg" alt="" width={41} height={41} />
    </PageLink>
    <nav ref={nav} className="app-nav-items" aria-label="页面">
      {items.map(item => <PageLink key={item.page} href={item.href}
        className={page === item.page ? 'nav-item active' : 'nav-item'}
        aria-current={page === item.page ? 'page' : undefined}>
        <span className="nav-icon">{item.page === 'bookmarks' ? <Bookmark aria-hidden="true" size={22} /> : item.page === 'stars' ? <Star aria-hidden="true" size={22} /> : <MaterialIcon name={item.icon} />}</span>
        <span>{item.title}</span>
      </PageLink>)}
    </nav>
    <div className="app-nav-items app-nav-future" role="group" aria-label="未开放栏目">
      {placeholders.map(item => <button key={item.title} className="nav-item" type="button" disabled>
        <MaterialIcon name={item.icon} /><span>{item.title}</span>
      </button>)}
    </div>
    <AccountMenu email={identity?.email} disabled={!identity} />
  </aside>
}
