import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowUpRight,
  Building2,
  ChevronRight,
  Globe,
  LayoutGrid,
  RotateCw,
  Search,
  SlidersHorizontal,
  Star,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AppLayout } from '../app/AppLayout'
import { useVerifiedIdentity } from '../auth/identity'
import { starsFreshMs, type StarRepo, type StarsResult } from '../shared/stars-contracts'
import { fetchStars } from './api'
import { clearLocalStarsCache, loadLocalStarsCache, saveLocalStarsCache } from './local-cache'
import {
  appIconPalette,
  appMonogram,
  buildFacets,
  filterAndSortStars,
  filterCompanies,
  formatShortDate,
  formatStarCount,
  formatSyncTime,
  groupByCompany,
  languageDotColor,
  resolveCompany,
  type CompanyGroup,
  type StarsSort,
  type StarsViewMode,
} from './repo-presentation'
import './stars.css'

const sortOptions: readonly { value: StarsSort; label: string }[] = [
  { value: 'starred', label: '最近星标' },
  { value: 'stars', label: '最多 Star' },
  { value: 'updated', label: '最近更新' },
]

function StarRepoCard({
  repo,
  sort,
  activeTopic,
  onSelectTopic,
  onOpenCompany,
}: {
  repo: StarRepo
  sort: StarsSort
  activeTopic: string | null
  onSelectTopic: (topic: string) => void
  onOpenCompany?: (companyId: string) => void
}) {
  const palette = appIconPalette(repo.fullName)
  const monogram = appMonogram(repo.name)
  const dotColor = languageDotColor(repo.language)
  const company = resolveCompany(repo)
  const dateLabel =
    sort === 'starred' && repo.starredAt
      ? `星标于 ${formatShortDate(repo.starredAt)}`
      : repo.pushedAt
        ? `更新于 ${formatShortDate(repo.pushedAt)}`
        : null

  return (
    <article className="star-card">
      <a
        className="star-card-link"
        href={repo.htmlUrl}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`打开 GitHub 仓库 ${repo.fullName}（在新标签页打开）`}
      >
        <div className="star-card-top">
          <span
            className="star-app-icon"
            aria-hidden="true"
            style={{
              backgroundColor: palette.background,
              color: palette.foreground,
              borderColor: palette.border,
            }}
          >
            <span className="star-app-monogram">{monogram}</span>
            {repo.language && <span className="star-app-lang-dot" style={{ backgroundColor: dotColor }} />}
          </span>
          <div className="star-card-heading">
            <div className="star-card-title-row">
              <h2 className="star-card-name">{repo.name}</h2>
              <ArrowUpRight className="star-launch-icon" size={16} aria-hidden="true" />
            </div>
            <div className="star-card-owner-row">
              <span className="star-card-owner">{repo.owner}</span>
              {repo.archived && <span className="star-archived-badge">已归档</span>}
            </div>
          </div>
        </div>

        <p className={repo.description ? 'star-card-desc' : 'star-card-desc is-empty'}>
          {repo.description ?? '暂无项目简介'}
        </p>

        <div className="star-card-meta">
          {repo.language && (
            <span className="star-meta-item">
              <span className="star-lang-dot" style={{ backgroundColor: dotColor }} aria-hidden="true" />
              {repo.language}
            </span>
          )}
          <span className="star-meta-item" title={`${repo.stargazersCount} Stars`}>
            <Star size={13} aria-hidden="true" />
            {formatStarCount(repo.stargazersCount)}
          </span>
          {dateLabel && <span className="star-meta-item star-meta-date">{dateLabel}</span>}
        </div>
      </a>

      {(repo.topics.length > 0 || repo.homepage || onOpenCompany) && (
        <div className="star-card-footer">
          <div className="star-card-topics" role="group" aria-label={`${repo.name} 标签与归属`}>
            {onOpenCompany && (
              <button
                type="button"
                className="star-company-jump"
                onClick={() => onOpenCompany(company.id)}
                aria-label={`查看 ${company.name} 聚合项目`}
              >
                <Building2 size={12} aria-hidden="true" />
                <span>{company.name}</span>
              </button>
            )}
            {repo.topics.slice(0, 3).map(topic => {
              const selected = activeTopic === topic
              return (
                <button
                  key={topic}
                  type="button"
                  className={selected ? 'star-topic-chip active' : 'star-topic-chip'}
                  aria-pressed={selected}
                  onClick={() => onSelectTopic(topic)}
                >
                  #{topic}
                </button>
              )
            })}
          </div>
          {repo.homepage && (
            <a
              className="star-homepage-link"
              href={repo.homepage}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`打开 ${repo.name} 官网（在新标签页打开）`}
            >
              <Globe size={14} aria-hidden="true" />
              <span>官网</span>
            </a>
          )}
        </div>
      )}
    </article>
  )
}

function CompanyCard({
  group,
  onSelect,
}: {
  group: CompanyGroup
  onSelect: (companyId: string) => void
}) {
  const palette = appIconPalette(group.id)
  const monogram = appMonogram(group.name)
  const previewRepos = group.repos.slice(0, 4)

  return (
    <article className="company-card">
      <div className="company-card-header">
        <span
          className="company-badge"
          aria-hidden="true"
          style={{
            backgroundColor: palette.background,
            color: palette.foreground,
            borderColor: palette.border,
          }}
        >
          {monogram}
        </span>
        <div className="company-card-title-wrap">
          <button
            type="button"
            className="company-card-trigger"
            onClick={() => onSelect(group.id)}
            aria-label={`查看 ${group.name} 的全部 ${group.repos.length} 个星标项目`}
          >
            <h2 className="company-card-name">{group.name}</h2>
          </button>
          <span className="company-kind-label">
            {group.owners.length > 1
              ? `聚合自 ${group.owners.length} 个 GitHub 组织`
              : group.kind === 'Organization'
                ? 'GitHub 组织'
                : '个人作者'}
          </span>
        </div>
        <span className="company-count-pill" aria-hidden="true">
          <span>{group.repos.length} 个项目</span>
          <ChevronRight size={14} />
        </span>
      </div>

      {group.owners.length > 1 && (
        <div className="company-suborgs" aria-label={`${group.name} 包含的 GitHub 组织`}>
          {group.owners.slice(0, 4).map(owner => (
            <span key={owner.name} className="company-suborg-tag">
              {owner.name}
            </span>
          ))}
          {group.owners.length > 4 && (
            <span className="company-suborg-tag company-suborg-more">+{group.owners.length - 4}</span>
          )}
        </div>
      )}

      <div className="company-preview-grid" role="group" aria-label={`${group.name} 代表项目直达`}>
        {previewRepos.map(repo => {
          const repoPalette = appIconPalette(repo.fullName)
          return (
            <a
              key={repo.id}
              className="company-preview-link"
              href={repo.htmlUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`打开 GitHub 仓库 ${repo.fullName}（在新标签页打开）`}
            >
              <span
                className="company-preview-icon"
                aria-hidden="true"
                style={{
                  backgroundColor: repoPalette.background,
                  color: repoPalette.foreground,
                }}
              >
                {appMonogram(repo.name)}
              </span>
              <span className="company-preview-name">{repo.name}</span>
              <ArrowUpRight className="company-preview-arrow" size={13} aria-hidden="true" />
            </a>
          )
        })}
      </div>
    </article>
  )
}

export function Stars() {
  const { ownerId } = useVerifiedIdentity()
  const queryClient = useQueryClient()
  const searchInputRef = useRef<HTMLInputElement>(null)

  const [viewMode, setViewMode] = useState<StarsViewMode>('all')
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(null)
  const [onlyMultiCompanies, setOnlyMultiCompanies] = useState(true)
  const [queryText, setQueryText] = useState('')
  const [selectedLanguage, setSelectedLanguage] = useState<string | null>(null)
  const [selectedTopic, setSelectedTopic] = useState<string | null>(null)
  const [selectedSubOrg, setSelectedSubOrg] = useState<string | null>(null)
  const [sort, setSort] = useState<StarsSort>('starred')
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)

  const localInitial = useMemo(() => loadLocalStarsCache(ownerId), [ownerId])

  useEffect(() => {
    const clear = () => clearLocalStarsCache()
    window.addEventListener('lifespace-auth-rejected', clear)
    window.addEventListener('lifespace-auth-session-changed', clear)
    return () => {
      window.removeEventListener('lifespace-auth-rejected', clear)
      window.removeEventListener('lifespace-auth-session-changed', clear)
    }
  }, [])

  // 键盘快捷聚焦搜索（`/`）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      if (!searchInputRef.current) return
      event.preventDefault()
      searchInputRef.current.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const starsQuery = useQuery<StarsResult>({
    queryKey: ['github-stars', ownerId],
    queryFn: async ({ signal }) => {
      const result = await fetchStars(signal, false)
      saveLocalStarsCache(ownerId, result)
      return result
    },
    initialData: localInitial?.result,
    initialDataUpdatedAt: localInitial?.savedAt,
    staleTime: starsFreshMs,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

  const data = starsQuery.data
  const items = data?.items ?? []

  const facets = useMemo(() => buildFacets(items), [items])
  const companyGroups = useMemo(() => groupByCompany(items), [items])
  const multiCompanyCount = useMemo(
    () => companyGroups.filter(group => group.repos.length >= 2).length,
    [companyGroups],
  )
  const multiCompanyRepoCount = useMemo(
    () => companyGroups.filter(group => group.repos.length >= 2).reduce((sum, group) => sum + group.repos.length, 0),
    [companyGroups],
  )

  const activeCompany = useMemo(
    () => (selectedCompanyId ? companyGroups.find(group => group.id === selectedCompanyId) ?? null : null),
    [companyGroups, selectedCompanyId],
  )

  const visibleCompanies = useMemo(
    () => filterCompanies(companyGroups, { query: queryText, onlyMulti: onlyMultiCompanies }),
    [companyGroups, queryText, onlyMultiCompanies],
  )

  const visibleAllRepos = useMemo(
    () =>
      filterAndSortStars(items, {
        query: queryText,
        language: selectedLanguage,
        topLanguageNames: facets.topLanguageNames,
        topic: selectedTopic,
        sort,
      }),
    [items, queryText, selectedLanguage, facets.topLanguageNames, selectedTopic, sort],
  )

  const visibleCompanyRepos = useMemo(() => {
    if (!activeCompany) return []
    return filterAndSortStars(activeCompany.repos, {
      query: queryText,
      language: null,
      topic: selectedTopic,
      owner: selectedSubOrg,
      sort,
    })
  }, [activeCompany, queryText, selectedTopic, selectedSubOrg, sort])

  const activeFilterCount = (selectedLanguage ? 1 : 0) + (selectedTopic ? 1 : 0)
  const hasAllFilters = Boolean(queryText.trim() || selectedLanguage || selectedTopic)
  const hasCompanyDetailFilters = Boolean(queryText.trim() || selectedTopic || selectedSubOrg)
  const busy = starsQuery.isFetching || refreshing

  async function handleManualRefresh() {
    if (busy) return
    setRefreshing(true)
    setRefreshError(null)
    const controller = new AbortController()
    try {
      const fresh = await fetchStars(controller.signal, true)
      saveLocalStarsCache(ownerId, fresh)
      queryClient.setQueryData(['github-stars', ownerId], fresh)
    } catch (error) {
      setRefreshError(error instanceof Error ? error.message : '星标刷新失败，请稍后再试')
    } finally {
      setRefreshing(false)
    }
  }

  function switchToAll() {
    setViewMode('all')
    setSelectedCompanyId(null)
    setSelectedSubOrg(null)
  }

  function switchToCompanies() {
    setViewMode('companies')
    setSelectedCompanyId(null)
    setSelectedSubOrg(null)
    setSelectedLanguage(null)
    setSelectedTopic(null)
  }

  function openCompanyDetail(companyId: string) {
    setViewMode('companies')
    setSelectedCompanyId(companyId)
    setQueryText('')
    setSelectedLanguage(null)
    setSelectedTopic(null)
    setSelectedSubOrg(null)
    window.scrollTo({ top: 0, behavior: 'auto' })
  }

  function backToCompanies() {
    setSelectedCompanyId(null)
    setQueryText('')
    setSelectedTopic(null)
    setSelectedSubOrg(null)
  }

  function clearAllFilters() {
    setQueryText('')
    setSelectedLanguage(null)
    setSelectedTopic(null)
    setSelectedSubOrg(null)
  }

  function toggleTopic(topic: string) {
    setSelectedTopic(current => (current === topic ? null : topic))
  }

  const syncTime = data ? formatSyncTime(data.fetchedAt) : ''
  const showCompanySubOrgFilter = Boolean(activeCompany && activeCompany.multiRepoOwnersCount >= 2)

  return (
    <AppLayout page="stars">
      <div className="stars-page">
        <header className="stars-header">
          <div className="stars-header-copy">
            <h1 id="page-title" tabIndex={-1}>
              星标项目
            </h1>
            <p className="stars-subtitle">
              {data
                ? `@${data.username} 的 GitHub 星标应用墙，支持搜索筛选与按公司聚合直达`
                : 'GitHub 星标应用墙，支持搜索筛选与按公司聚合直达'}
            </p>
          </div>
          <div className="stars-header-actions">
            {data && syncTime && (
              <span className="stars-sync-meta" aria-live="polite">
                {data.stale ? '缓存快照' : data.cacheHit ? '已缓存' : '已同步'} · {syncTime}
              </span>
            )}
            <button
              type="button"
              className="stars-refresh-btn"
              disabled={busy}
              onClick={() => void handleManualRefresh()}
            >
              <RotateCw size={15} className={busy ? 'spinning' : ''} aria-hidden="true" />
              <span>{busy ? '同步中…' : '刷新同步'}</span>
            </button>
          </div>
        </header>

        {refreshError && (
          <div role="alert" className="stars-banner stars-banner-error">
            <span>{refreshError}</span>
          </div>
        )}

        {data?.warning && (
          <div role="status" className="stars-banner stars-banner-warn">
            <span>{data.warning.message}（当前展示最近一次可用快照）</span>
          </div>
        )}

        {data?.truncated && (
          <div role="status" className="stars-banner stars-banner-warn">
            <span>星标数量超过 2000 条，当前仅展示最近的 2000 个项目。</span>
          </div>
        )}

        {starsQuery.isPending && !data && (
          <section className="stars-loading" aria-busy="true" aria-label="正在加载星标项目">
            <p role="status" className="stars-status-text">
              正在读取 GitHub 星标列表…
            </p>
            <div className="stars-grid" aria-hidden="true">
              {Array.from({ length: 6 }, (_, index) => (
                <div key={index} className="star-card star-card-skeleton">
                  <div className="star-card-top">
                    <span className="skeleton-box skeleton-icon" />
                    <div className="skeleton-lines">
                      <span className="skeleton-box skeleton-title" />
                      <span className="skeleton-box skeleton-owner" />
                    </div>
                  </div>
                  <span className="skeleton-box skeleton-desc" />
                  <span className="skeleton-box skeleton-desc short" />
                </div>
              ))}
            </div>
          </section>
        )}

        {starsQuery.isError && !data && (
          <section role="alert" className="stars-state-panel">
            <h2>暂时无法读取星标项目</h2>
            <p>{starsQuery.error instanceof Error ? starsQuery.error.message : 'GitHub 数据源暂时不可用'}</p>
            <button type="button" className="stars-primary-btn" onClick={() => void starsQuery.refetch()}>
              重新加载
            </button>
          </section>
        )}

        {data && items.length === 0 && (
          <section className="stars-state-panel">
            <h2>还没有星标项目</h2>
            <p>在 GitHub 上 Star 项目后，点击右上角「刷新同步」即可在此查看。</p>
          </section>
        )}

        {data && items.length > 0 && (
          <>
            {/* 统一常驻视图切换栏 + 公司详情返回条 */}
            <div className="stars-mode-bar">
              <div className="stars-view-switcher" role="group" aria-label="浏览视图">
                <button
                  type="button"
                  className={viewMode === 'all' ? 'stars-view-btn active' : 'stars-view-btn'}
                  aria-pressed={viewMode === 'all'}
                  onClick={switchToAll}
                >
                  <LayoutGrid size={15} aria-hidden="true" />
                  <span>全部项目</span>
                  <span className="stars-pill-count">{items.length}</span>
                </button>
                <button
                  type="button"
                  className={viewMode === 'companies' ? 'stars-view-btn active' : 'stars-view-btn'}
                  aria-pressed={viewMode === 'companies'}
                  onClick={switchToCompanies}
                >
                  <Building2 size={15} aria-hidden="true" />
                  <span>按公司聚合</span>
                  <span className="stars-pill-count">{multiCompanyCount || companyGroups.length}</span>
                </button>
              </div>

              {activeCompany && (
                <button type="button" className="stars-back-btn" onClick={backToCompanies}>
                  <ArrowLeft size={15} aria-hidden="true" />
                  <span>返回公司列表</span>
                </button>
              )}
            </div>

            {/* 视图 1：全部项目应用墙 */}
            {viewMode === 'all' && (
              <>
                <section className="stars-controls" aria-label="搜索与筛选">
                  <div className="stars-controls-row">
                    <form className="stars-search-wrap" role="search" onSubmit={event => event.preventDefault()}>
                      <Search className="stars-search-icon" size={17} aria-hidden="true" />
                      <input
                        ref={searchInputRef}
                        type="search"
                        className="stars-search-input"
                        aria-label="搜索星标项目"
                        placeholder="搜索项目名、公司、简介、语言或标签…"
                        title="按 / 键快速聚焦搜索"
                        value={queryText}
                        onChange={event => setQueryText(event.target.value)}
                        onKeyDown={event => {
                          if (event.key === 'Escape' && queryText) {
                            event.preventDefault()
                            setQueryText('')
                          }
                        }}
                      />
                      {queryText && (
                        <button
                          type="button"
                          className="stars-search-clear"
                          aria-label="清空搜索关键词"
                          onClick={() => setQueryText('')}
                        >
                          <X size={16} aria-hidden="true" />
                        </button>
                      )}
                    </form>

                    <div className="stars-sort-group" role="group" aria-label="排序方式">
                      {sortOptions.map(option => (
                        <button
                          key={option.value}
                          type="button"
                          className={sort === option.value ? 'stars-sort-btn active' : 'stars-sort-btn'}
                          aria-pressed={sort === option.value}
                          onClick={() => setSort(option.value)}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>

                    {(facets.languages.length > 0 || facets.topics.length > 0) && (
                      <button
                        type="button"
                        className={
                          mobileFiltersOpen || activeFilterCount > 0
                            ? 'stars-mobile-filter-toggle active'
                            : 'stars-mobile-filter-toggle'
                        }
                        aria-expanded={mobileFiltersOpen}
                        onClick={() => setMobileFiltersOpen(open => !open)}
                      >
                        <SlidersHorizontal size={15} aria-hidden="true" />
                        <span>{activeFilterCount > 0 ? `筛选 (${activeFilterCount})` : '筛选'}</span>
                      </button>
                    )}
                  </div>

                  <div className={mobileFiltersOpen ? 'stars-facets is-open' : 'stars-facets'}>
                    {facets.languages.length > 0 && (
                      <div className="stars-filter-row" role="group" aria-label="按开发语言筛选">
                        <button
                          type="button"
                          className={selectedLanguage === null ? 'stars-filter-pill active' : 'stars-filter-pill'}
                          aria-pressed={selectedLanguage === null}
                          onClick={() => setSelectedLanguage(null)}
                        >
                          <span>全部语言</span>
                          <span className="stars-pill-count">{items.length}</span>
                        </button>
                        {facets.languages.map(lang => {
                          const active = selectedLanguage === lang.name
                          return (
                            <button
                              key={lang.name}
                              type="button"
                              className={active ? 'stars-filter-pill active' : 'stars-filter-pill'}
                              aria-pressed={active}
                              onClick={() => setSelectedLanguage(active ? null : lang.name)}
                            >
                              <span
                                className="star-lang-dot"
                                style={{ backgroundColor: languageDotColor(lang.name) }}
                                aria-hidden="true"
                              />
                              <span>{lang.label}</span>
                              <span className="stars-pill-count">{lang.count}</span>
                            </button>
                          )
                        })}
                      </div>
                    )}

                    {facets.topics.length > 0 && (
                      <div className="stars-filter-row" role="group" aria-label="按热门标签筛选">
                        {facets.topics.map(topic => {
                          const active = selectedTopic === topic.name
                          return (
                            <button
                              key={topic.name}
                              type="button"
                              className={active ? 'stars-topic-filter active' : 'stars-topic-filter'}
                              aria-pressed={active}
                              onClick={() => toggleTopic(topic.name)}
                            >
                              <span>{topic.label}</span>
                              <span className="stars-pill-count">{topic.count}</span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>

                  <div className="stars-summary-row">
                    <p className="stars-summary-text" role="status" aria-live="polite" aria-atomic="true">
                      {hasAllFilters
                        ? `匹配 ${visibleAllRepos.length} / ${items.length} 个项目`
                        : `共 ${items.length} 个星标项目`}
                      {selectedTopic && !facets.topics.some(t => t.name === selectedTopic)
                        ? ` · 标签 #${selectedTopic}`
                        : ''}
                    </p>
                    {hasAllFilters && (
                      <button type="button" className="stars-clear-btn" onClick={clearAllFilters}>
                        清空筛选
                      </button>
                    )}
                  </div>
                </section>

                {visibleAllRepos.length === 0 ? (
                  <section className="stars-state-panel">
                    <h2>没有找到匹配的项目</h2>
                    <p>换个关键词或放宽语言、标签筛选试试。</p>
                    <button type="button" className="stars-primary-btn" onClick={clearAllFilters}>
                      清空筛选条件
                    </button>
                  </section>
                ) : (
                  <section className="stars-grid" aria-label="星标项目列表">
                    {visibleAllRepos.map(repo => (
                      <StarRepoCard
                        key={repo.id}
                        repo={repo}
                        sort={sort}
                        activeTopic={selectedTopic}
                        onSelectTopic={toggleTopic}
                        onOpenCompany={openCompanyDetail}
                      />
                    ))}
                  </section>
                )}
              </>
            )}

            {/* 视图 2：按公司 / 组织聚合列表 */}
            {viewMode === 'companies' && !activeCompany && (
              <>
                <section className="stars-controls" aria-label="公司与组织筛选">
                  <div className="stars-controls-row">
                    <form className="stars-search-wrap" role="search" onSubmit={event => event.preventDefault()}>
                      <Search className="stars-search-icon" size={17} aria-hidden="true" />
                      <input
                        ref={searchInputRef}
                        type="search"
                        className="stars-search-input"
                        aria-label="搜索公司、组织或旗下项目"
                        placeholder="搜索公司、组织或旗下项目…"
                        title="按 / 键快速聚焦搜索"
                        value={queryText}
                        onChange={event => setQueryText(event.target.value)}
                        onKeyDown={event => {
                          if (event.key === 'Escape' && queryText) {
                            event.preventDefault()
                            setQueryText('')
                          }
                        }}
                      />
                      {queryText && (
                        <button
                          type="button"
                          className="stars-search-clear"
                          aria-label="清空搜索关键词"
                          onClick={() => setQueryText('')}
                        >
                          <X size={16} aria-hidden="true" />
                        </button>
                      )}
                    </form>

                    <div className="stars-sort-group" role="group" aria-label="公司显示范围">
                      <button
                        type="button"
                        className={onlyMultiCompanies ? 'stars-sort-btn active' : 'stars-sort-btn'}
                        aria-pressed={onlyMultiCompanies}
                        onClick={() => setOnlyMultiCompanies(true)}
                      >
                        多项目公司 {multiCompanyCount}
                      </button>
                      <button
                        type="button"
                        className={!onlyMultiCompanies ? 'stars-sort-btn active' : 'stars-sort-btn'}
                        aria-pressed={!onlyMultiCompanies}
                        onClick={() => setOnlyMultiCompanies(false)}
                      >
                        全部组织与作者 {companyGroups.length}
                      </button>
                    </div>
                  </div>

                  <div className="stars-summary-row">
                    <p className="stars-summary-text" role="status" aria-live="polite" aria-atomic="true">
                      {queryText.trim()
                        ? `匹配 ${visibleCompanies.length} 个公司/组织`
                        : onlyMultiCompanies
                          ? `共聚合 ${multiCompanyCount} 个多项目公司/组织 · 涵盖 ${multiCompanyRepoCount} 个星标项目`
                          : `共 ${companyGroups.length} 个公司、组织与作者 · 涵盖 ${items.length} 个星标项目`}
                    </p>
                    {queryText.trim() && (
                      <button type="button" className="stars-clear-btn" onClick={() => setQueryText('')}>
                        清空搜索
                      </button>
                    )}
                  </div>
                </section>

                {visibleCompanies.length === 0 ? (
                  <section className="stars-state-panel">
                    <h2>没有找到匹配的公司或组织</h2>
                    <p>
                      {onlyMultiCompanies
                        ? '可尝试切换到「全部组织与作者」或清空搜索关键词。'
                        : '换个关键词试试看。'}
                    </p>
                    <div className="stars-state-actions">
                      {onlyMultiCompanies && (
                        <button
                          type="button"
                          className="stars-primary-btn"
                          onClick={() => setOnlyMultiCompanies(false)}
                        >
                          查看全部组织与作者
                        </button>
                      )}
                      {queryText.trim() && (
                        <button type="button" className="stars-refresh-btn" onClick={() => setQueryText('')}>
                          清空搜索
                        </button>
                      )}
                    </div>
                  </section>
                ) : (
                  <section className="stars-grid stars-companies-grid" aria-label="按公司聚合列表">
                    {visibleCompanies.map(group => (
                      <CompanyCard key={group.id} group={group} onSelect={openCompanyDetail} />
                    ))}
                  </section>
                )}
              </>
            )}

            {/* 视图 3：公司聚合详情 */}
            {viewMode === 'companies' && activeCompany && (
              <>
                <section className="stars-controls stars-company-hero" aria-label={`${activeCompany.name} 聚合详情`}>
                  <div className="company-hero-head">
                    <span
                      className="company-badge company-badge-lg"
                      aria-hidden="true"
                      style={{
                        backgroundColor: appIconPalette(activeCompany.id).background,
                        color: appIconPalette(activeCompany.id).foreground,
                        borderColor: appIconPalette(activeCompany.id).border,
                      }}
                    >
                      {appMonogram(activeCompany.name)}
                    </span>
                    <div className="company-hero-copy">
                      <h2 className="company-hero-title">{activeCompany.name}</h2>
                      <p className="company-hero-meta">
                        共 {activeCompany.repos.length} 个已 Star 项目
                        {activeCompany.owners.length > 1
                          ? ` · 自动归并自 ${activeCompany.owners.length} 个 GitHub 组织`
                          : ''}
                        {` · 累计 ${formatStarCount(activeCompany.totalStars)} Stars`}
                      </p>
                      {activeCompany.owners.length > 1 && !showCompanySubOrgFilter && (
                        <p className="company-hero-orgs">
                          涵盖组织：{activeCompany.owners.map(owner => `${owner.name} (${owner.count})`).join('、')}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="stars-controls-row">
                    <form className="stars-search-wrap" role="search" onSubmit={event => event.preventDefault()}>
                      <Search className="stars-search-icon" size={17} aria-hidden="true" />
                      <input
                        ref={searchInputRef}
                        type="search"
                        className="stars-search-input"
                        aria-label={`搜索 ${activeCompany.name} 旗下项目`}
                        placeholder={`搜索 ${activeCompany.name} 项目或子组织…`}
                        value={queryText}
                        onChange={event => setQueryText(event.target.value)}
                        onKeyDown={event => {
                          if (event.key === 'Escape' && queryText) {
                            event.preventDefault()
                            setQueryText('')
                          }
                        }}
                      />
                      {queryText && (
                        <button
                          type="button"
                          className="stars-search-clear"
                          aria-label="清空搜索关键词"
                          onClick={() => setQueryText('')}
                        >
                          <X size={16} aria-hidden="true" />
                        </button>
                      )}
                    </form>

                    <div className="stars-sort-group" role="group" aria-label="公司项目排序">
                      {sortOptions.map(option => (
                        <button
                          key={option.value}
                          type="button"
                          className={sort === option.value ? 'stars-sort-btn active' : 'stars-sort-btn'}
                          aria-pressed={sort === option.value}
                          onClick={() => setSort(option.value)}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {showCompanySubOrgFilter && (
                    <div className="stars-filter-row" role="group" aria-label="按子组织筛选">
                      <button
                        type="button"
                        className={selectedSubOrg === null ? 'stars-filter-pill active' : 'stars-filter-pill'}
                        aria-pressed={selectedSubOrg === null}
                        onClick={() => setSelectedSubOrg(null)}
                      >
                        <span>全部子组织</span>
                        <span className="stars-pill-count">{activeCompany.repos.length}</span>
                      </button>
                      {activeCompany.owners.map(owner => {
                        const active = selectedSubOrg === owner.name
                        return (
                          <button
                            key={owner.name}
                            type="button"
                            className={active ? 'stars-filter-pill active' : 'stars-filter-pill'}
                            aria-pressed={active}
                            onClick={() => setSelectedSubOrg(active ? null : owner.name)}
                          >
                            <span>{owner.name}</span>
                            <span className="stars-pill-count">{owner.count}</span>
                          </button>
                        )
                      })}
                    </div>
                  )}

                  <div className="stars-summary-row">
                    <p className="stars-summary-text" role="status" aria-live="polite" aria-atomic="true">
                      {hasCompanyDetailFilters
                        ? `匹配 ${visibleCompanyRepos.length} / ${activeCompany.repos.length} 个项目`
                        : `展示 ${activeCompany.name} 全部 ${activeCompany.repos.length} 个项目`}
                      {selectedTopic ? ` · 标签 #${selectedTopic}` : ''}
                    </p>
                    {hasCompanyDetailFilters && (
                      <button type="button" className="stars-clear-btn" onClick={clearAllFilters}>
                        清空筛选
                      </button>
                    )}
                  </div>
                </section>

                {visibleCompanyRepos.length === 0 ? (
                  <section className="stars-state-panel">
                    <h2>没有找到匹配的 {activeCompany.name} 项目</h2>
                    <p>清空筛选条件即可重新查看全部项目。</p>
                    <button type="button" className="stars-primary-btn" onClick={clearAllFilters}>
                      清空筛选条件
                    </button>
                  </section>
                ) : (
                  <section className="stars-grid" aria-label={`${activeCompany.name} 旗下星标项目`}>
                    {visibleCompanyRepos.map(repo => (
                      <StarRepoCard
                        key={repo.id}
                        repo={repo}
                        sort={sort}
                        activeTopic={selectedTopic}
                        onSelectTopic={toggleTopic}
                      />
                    ))}
                  </section>
                )}
              </>
            )}
          </>
        )}
      </div>
    </AppLayout>
  )
}
