import type { ReactNode } from 'react'
import { AppNavigation, type AppPage } from './AppNavigation'
import './app.css'
import './sage-routes.css'
import { usePageTitle } from './usePageTitle'

export const pageTitles = { stars: '星标项目', bookmarks: '书签', tasks: '任务', home: '首页', news: '热点新闻', adventure: '人生冒险', finance: '财务', token: 'Token 用量' }

export function AppLayout({
  page,
  children,
  className = '',
  title,
}: {
  page: AppPage
  children: ReactNode
  className?: string
  title?: string
}) {
  usePageTitle(title ?? pageTitles[page])
  return (
    <div className={`lifespace-app theme-light sage-app sage-${page} ${className}`}>
      <a className="skip-link" href="#page-title">跳到主要内容</a>
      <AppNavigation page={page} />
      <main className="app-main"><div className={`route-content route-${page}`}>{children}</div></main>
    </div>
  )
}
