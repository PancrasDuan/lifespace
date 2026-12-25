import type { StarRepo } from '../shared/stars-contracts'

export type StarsSort = 'starred' | 'stars' | 'updated'
export type StarsViewMode = 'all' | 'companies'

export const otherLanguageKey = '__other__'

export type AppIconPalette = {
  background: string
  foreground: string
  border: string
}

// Material Sage Calm 协调的低饱和植物/矿物色板，全部组合保持 AAA 级对比度（>= 7:1）。
const iconPalettes: readonly AppIconPalette[] = [
  { background: '#dfede2', foreground: '#1e4d31', border: '#c4dec9' },
  { background: '#dcece9', foreground: '#194b47', border: '#bedbd6' },
  { background: '#e3eaf0', foreground: '#26435a', border: '#c5d4e0' },
  { background: '#f2eadb', foreground: '#5c4119', border: '#e1d1b5' },
  { background: '#f2e4de', foreground: '#633225', border: '#e2c7bc' },
  { background: '#ebe5f0', foreground: '#493059', border: '#d4c6de' },
  { background: '#e8edd9', foreground: '#3c4a1c', border: '#cfd9b4' },
  { background: '#deebf2', foreground: '#1d455e', border: '#bdd5e3' },
  { background: '#f3ebd8', foreground: '#5a4416', border: '#e3d3af' },
  { background: '#efe3e7', foreground: '#5c2d3b', border: '#ddc4cc' },
]

const languageColors: Record<string, string> = {
  TypeScript: '#3178c6',
  JavaScript: '#b88f0e',
  Python: '#3572a5',
  Go: '#008eb4',
  Rust: '#b75329',
  Java: '#b07219',
  Swift: '#d9532f',
  Kotlin: '#7f52ff',
  'C++': '#c93c69',
  C: '#555555',
  'C#': '#178600',
  Shell: '#548c2f',
  HTML: '#d44d2a',
  CSS: '#563d7c',
  Vue: '#34996b',
  Svelte: '#d63a10',
  Dart: '#0081c6',
  Ruby: '#9e2629',
  PHP: '#4f5d95',
  Zig: '#b57614',
  Lua: '#2c4fa3',
  Markdown: '#4f6258',
}

// 常见大厂/开源品牌多 GitHub 组织的精确白名单归并表（不做模糊前缀猜测，防止误归并个人账号）。
const mergedBrandRules: readonly { id: string; name: string; owners: readonly string[] }[] = [
  {
    id: 'company:google',
    name: 'Google',
    owners: [
      'google',
      'google-research',
      'google-gemini',
      'google-labs-code',
      'googlecloudplatform',
      'googlecolab',
      'googleapis',
      'google-deepmind',
      'tensorflow',
      'angular',
      'firebase',
      'flutter',
      'android',
    ],
  },
  { id: 'company:microsoft', name: 'Microsoft', owners: ['microsoft', 'azure', 'dotnet'] },
  { id: 'company:alibaba', name: 'Alibaba', owners: ['alibaba', 'aliyun', 'qwenlm', 'modelscope', 'ant-design', 'alipay'] },
  { id: 'company:tencent', name: 'Tencent', owners: ['tencent', 'tencentcloud', 'tencentopen'] },
  { id: 'company:bytedance', name: 'ByteDance', owners: ['bytedance', 'volcengine'] },
  { id: 'company:vercel', name: 'Vercel', owners: ['vercel', 'vercel-labs'] },
  { id: 'company:anthropic', name: 'Anthropic', owners: ['anthropics'] },
  { id: 'company:openai', name: 'OpenAI', owners: ['openai'] },
  { id: 'company:meta', name: 'Meta', owners: ['meta', 'facebook', 'facebookresearch', 'pytorch', 'meta-llama'] },
  { id: 'company:cloudflare', name: 'Cloudflare', owners: ['cloudflare'] },
  { id: 'company:apache', name: 'Apache', owners: ['apache'] },
  { id: 'company:spring', name: 'Spring', owners: ['spring-projects'] },
  { id: 'company:aws', name: 'AWS', owners: ['aws', 'awslabs', 'amzn'] },
  { id: 'company:apple', name: 'Apple', owners: ['apple', 'swiftlang'] },
  { id: 'company:nvidia', name: 'NVIDIA', owners: ['nvidia', 'nvidia-research'] },
  { id: 'company:huggingface', name: 'Hugging Face', owners: ['huggingface'] },
  { id: 'company:deepseek', name: 'DeepSeek', owners: ['deepseek-ai'] },
]

const ownerToBrand = new Map<string, { id: string; name: string }>(
  mergedBrandRules.flatMap(rule => rule.owners.map(owner => [owner.toLowerCase(), { id: rule.id, name: rule.name }])),
)

export type ResolvedCompany = {
  id: string
  name: string
  kind: 'Organization' | 'User'
  isMergedBrand: boolean
}

export function resolveCompany(repo: Pick<StarRepo, 'owner' | 'ownerType'>): ResolvedCompany {
  const brand = ownerToBrand.get(repo.owner.toLowerCase())
  if (brand) {
    return { id: brand.id, name: brand.name, kind: 'Organization', isMergedBrand: true }
  }
  return {
    id: `owner:${repo.owner.toLowerCase()}`,
    name: repo.owner,
    kind: repo.ownerType,
    isMergedBrand: false,
  }
}

export type CompanySubOrg = { name: string; count: number }

export type CompanyGroup = {
  id: string
  name: string
  kind: 'Organization' | 'User'
  isMergedBrand: boolean
  owners: CompanySubOrg[]
  multiRepoOwnersCount: number
  repos: StarRepo[]
  totalStars: number
  latestStarredAt: number
}

function timestampValue(iso: string | null): number {
  if (!iso) return 0
  const parsed = Date.parse(iso)
  return Number.isFinite(parsed) ? parsed : 0
}

export function groupByCompany(items: readonly StarRepo[]): CompanyGroup[] {
  const buckets = new Map<
    string,
    {
      info: ResolvedCompany
      ownerCounts: Map<string, { display: string; count: number }>
      repos: StarRepo[]
      totalStars: number
      latestStarredAt: number
    }
  >()

  for (const repo of items) {
    const info = resolveCompany(repo)
    let bucket = buckets.get(info.id)
    if (!bucket) {
      bucket = {
        info,
        ownerCounts: new Map(),
        repos: [],
        totalStars: 0,
        latestStarredAt: 0,
      }
      buckets.set(info.id, bucket)
    }
    bucket.repos.push(repo)
    bucket.totalStars += repo.stargazersCount
    const starredMs = timestampValue(repo.starredAt)
    if (starredMs > bucket.latestStarredAt) bucket.latestStarredAt = starredMs

    const ownerKey = repo.owner.toLowerCase()
    const existingOwner = bucket.ownerCounts.get(ownerKey)
    if (existingOwner) existingOwner.count += 1
    else bucket.ownerCounts.set(ownerKey, { display: repo.owner, count: 1 })
  }

  const groups: CompanyGroup[] = []
  for (const bucket of buckets.values()) {
    const owners = [...bucket.ownerCounts.values()]
      .map(entry => ({ name: entry.display, count: entry.count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    const repos = bucket.repos
      .map((repo, index) => ({ repo, index }))
      .sort((a, b) => timestampValue(b.repo.starredAt) - timestampValue(a.repo.starredAt) || a.index - b.index)
      .map(entry => entry.repo)
    groups.push({
      id: bucket.info.id,
      name: bucket.info.name,
      kind: bucket.info.kind,
      isMergedBrand: bucket.info.isMergedBrand,
      owners,
      multiRepoOwnersCount: owners.filter(owner => owner.count >= 2).length,
      repos,
      totalStars: bucket.totalStars,
      latestStarredAt: bucket.latestStarredAt,
    })
  }

  groups.sort(
    (a, b) =>
      b.repos.length - a.repos.length ||
      b.latestStarredAt - a.latestStarredAt ||
      a.name.localeCompare(b.name),
  )
  return groups
}

export function filterCompanies(
  groups: readonly CompanyGroup[],
  options: { query: string; onlyMulti: boolean },
): CompanyGroup[] {
  const terms = options.query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return groups.filter(group => {
    if (options.onlyMulti && group.repos.length < 2) return false
    if (!terms.length) return true
    const haystack = [
      group.name,
      ...group.owners.map(owner => owner.name),
      ...group.repos.flatMap(repo => [repo.name, repo.description ?? '', repo.language ?? '', ...repo.topics]),
    ]
      .join(' ')
      .toLowerCase()
    return terms.every(term => haystack.includes(term))
  })
}

function hashString(input: string): number {
  let hash = 2166136261
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export function appIconPalette(key: string): AppIconPalette {
  const index = hashString(key.toLowerCase()) % iconPalettes.length
  return iconPalettes[index]
}

export function appMonogram(name: string): string {
  const cleaned = name.trim()
  if (!cleaned) return 'GH'

  const segments = cleaned
    .split(/[-_.\s/]+/)
    .flatMap(part => part.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(' '))
    .map(part => part.replace(/^[^a-zA-Z0-9\u4e00-\u9fff]+/, ''))
    .filter(Boolean)

  if (segments.length >= 2) {
    const first = [...segments[0]][0] ?? ''
    const second = [...segments[1]][0] ?? ''
    return `${first}${second}`.toUpperCase()
  }

  const single = segments[0] ?? cleaned
  const chars = [...single].filter(ch => /[a-zA-Z0-9\u4e00-\u9fff]/.test(ch))
  if (chars.length >= 2) {
    if (/[\u4e00-\u9fff]/.test(chars[0])) return chars[0]
    return `${chars[0]}${chars[1]}`.toUpperCase()
  }
  return (chars[0] ?? cleaned[0] ?? 'G').toUpperCase()
}

export function languageDotColor(language: string | null): string {
  if (!language || language === otherLanguageKey) return '#6f7f75'
  return languageColors[language] ?? '#5e7a69'
}

export function formatStarCount(count: number): string {
  if (count >= 100_000) return `${Math.round(count / 1000)}k`
  if (count >= 1000) return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return String(count)
}

export function formatShortDate(iso: string | null): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (!Number.isFinite(date.valueOf())) return null
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'Asia/Shanghai',
  })
    .format(date)
    .replaceAll('/', '-')
}

export function formatSyncTime(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.valueOf())) return ''
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Shanghai',
  }).format(date)
}

export type FacetItem = { name: string; label: string; count: number }

export function buildFacets(items: readonly StarRepo[]): {
  languages: FacetItem[]
  topLanguageNames: Set<string>
  topics: FacetItem[]
} {
  const languageCounts = new Map<string, number>()
  const topicCounts = new Map<string, number>()

  for (const item of items) {
    if (item.language) {
      languageCounts.set(item.language, (languageCounts.get(item.language) ?? 0) + 1)
    }
    for (const topic of item.topics) {
      topicCounts.set(topic, (topicCounts.get(topic) ?? 0) + 1)
    }
  }

  const byCountThenName = (a: FacetItem, b: FacetItem) => b.count - a.count || a.name.localeCompare(b.name)
  const sortedLanguages = [...languageCounts.entries()]
    .map(([name, count]) => ({ name, label: name, count }))
    .sort(byCountThenName)

  const topLanguages = sortedLanguages.slice(0, 8)
  const topLanguageNames = new Set(topLanguages.map(lang => lang.name))
  const coveredCount = topLanguages.reduce((sum, lang) => sum + lang.count, 0)
  const otherCount = items.length - coveredCount
  const languages =
    otherCount > 0 ? [...topLanguages, { name: otherLanguageKey, label: '其他', count: otherCount }] : topLanguages

  const allTopics = [...topicCounts.entries()]
    .map(([name, count]) => ({ name, label: `#${name}`, count }))
    .sort(byCountThenName)
  const frequentTopics = allTopics.filter(item => item.count >= 2)
  const topics = (frequentTopics.length >= 4 ? frequentTopics : allTopics).slice(0, 10)

  return { languages, topLanguageNames, topics }
}

export function filterAndSortStars(
  items: readonly StarRepo[],
  options: {
    query: string
    language: string | null
    topLanguageNames?: ReadonlySet<string>
    topic: string | null
    owner?: string | null
    sort: StarsSort
  },
): StarRepo[] {
  const terms = options.query.trim().toLowerCase().split(/\s+/).filter(Boolean)

  const filtered = items
    .map((repo, index) => ({ repo, index }))
    .filter(({ repo }) => {
      if (options.owner && repo.owner.toLowerCase() !== options.owner.toLowerCase()) return false
      if (options.language) {
        if (options.language === otherLanguageKey) {
          if (repo.language && options.topLanguageNames?.has(repo.language)) return false
        } else if (repo.language !== options.language) {
          return false
        }
      }
      if (options.topic && !repo.topics.includes(options.topic)) return false
      if (!terms.length) return true
      const company = resolveCompany(repo)
      const haystack = [
        repo.name,
        repo.fullName,
        repo.owner,
        company.name,
        repo.description ?? '',
        repo.language ?? '',
        ...repo.topics,
      ]
        .join(' ')
        .toLowerCase()
      return terms.every(term => haystack.includes(term))
    })

  filtered.sort((a, b) => {
    if (options.sort === 'stars') {
      return b.repo.stargazersCount - a.repo.stargazersCount || a.index - b.index
    }
    if (options.sort === 'updated') {
      return timestampValue(b.repo.pushedAt) - timestampValue(a.repo.pushedAt) || a.index - b.index
    }
    return timestampValue(b.repo.starredAt) - timestampValue(a.repo.starredAt) || a.index - b.index
  })

  return filtered.map(({ repo }) => repo)
}
