import { z } from 'zod'
import {
  starsFreshMs,
  starsResultSchema,
  starsRetentionMs,
  type StarRepo,
  type StarsResult,
} from '../src/shared/stars-contracts'
import { BodyLimitError, readBoundedBody } from './read-body'
import { traceUpstreamFailure, traceUpstreamStatus, upstreamFailureType } from './trace'
import { ApiError } from './upstream'

const userAgent = 'lifespace-stars/1.0'
const pageSize = 100
const maxPages = 20
const pageBodyLimit = 2_000_000
const maxSnapshotChars = 2_000_000
const pageTimeoutMs = 10_000
const totalTimeoutMs = 25_000
const usernamePattern = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/

export type StarsEnv = Partial<Pick<CloudflareEnv, 'GITHUB_USERNAME' | 'GITHUB_TOKEN' | 'STARS_READ_LIMITER' | 'HOROSCOPE_KV'>>

const rawRepoSchema = z.object({
  private: z.boolean().optional(),
  visibility: z.string().optional(),
  id: z.number().int().positive(),
  name: z.string().min(1),
  full_name: z.string().min(1),
  owner: z.object({ login: z.string().min(1), type: z.string().nullish() }),
  description: z.string().nullish(),
  html_url: z.string().min(1),
  homepage: z.string().nullish(),
  language: z.string().nullish(),
  topics: z.array(z.string()).nullish(),
  stargazers_count: z.number().int().nonnegative().nullish(),
  archived: z.boolean().nullish(),
  pushed_at: z.string().nullish(),
})

const rawEntrySchema = z.union([
  z.object({
    starred_at: z.string().nullish(),
    repo: rawRepoSchema,
  }),
  rawRepoSchema,
])

const rawPageSchema = z.array(rawEntrySchema)

function parseIsoTimestamp(value: string | null | undefined): string | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isFinite(date.valueOf()) ? date.toISOString() : null
}

function sanitizeGithubUrl(value: string): string | null {
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.port) return null
    return url.href
  } catch {
    return null
  }
}

function sanitizeHomepage(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed || trimmed.length > 2048) return null
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
    ? trimmed
    : /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?:\/.*)?$/.test(trimmed)
      ? `https://${trimmed}`
      : null
  if (!candidate) return null
  try {
    const url = new URL(candidate)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname.includes('.')) return null
    return url.href
  } catch {
    return null
  }
}

function normalizeEntry(entry: z.infer<typeof rawEntrySchema>): StarRepo | null {
  const repo = 'repo' in entry ? entry.repo : entry
  if (repo.private || (repo.visibility !== undefined && repo.visibility !== 'public')) return null
  if (repo.private === undefined && repo.visibility === undefined) return null
  const starredAt = 'repo' in entry ? parseIsoTimestamp(entry.starred_at) : null
  const htmlUrl = sanitizeGithubUrl(repo.html_url)
  if (!htmlUrl) return null
  const name = repo.name.trim()
  const fullName = repo.full_name.trim()
  const owner = repo.owner.login.trim()
  if (!name || !fullName || !owner) return null
  const rawDescription = repo.description?.trim() ?? ''
  const description = rawDescription ? rawDescription.slice(0, 500) : null
  const language = repo.language?.trim() || null
  const topics = [...new Set((repo.topics ?? []).map(topic => topic.trim()).filter(Boolean))]
  return {
    id: repo.id,
    name,
    fullName,
    owner,
    ownerType: repo.owner.type === 'Organization' ? 'Organization' : 'User',
    description,
    htmlUrl,
    homepage: sanitizeHomepage(repo.homepage),
    language,
    topics,
    stargazersCount: repo.stargazers_count ?? 0,
    archived: Boolean(repo.archived),
    starredAt,
    pushedAt: parseIsoTimestamp(repo.pushed_at),
  }
}

function hasNextPage(linkHeader: string | null): boolean | null {
  if (!linkHeader) return null
  return /<[^>]+>;\s*rel="next"/i.test(linkHeader)
}

async function fetchGithubStars(username: string, token: string | undefined): Promise<{ items: StarRepo[]; truncated: boolean }> {
  const repos = new Map<number, StarRepo>()
  const deadline = Date.now() + totalTimeoutMs
  const totalSignal = AbortSignal.timeout(totalTimeoutMs)
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github.star+json',
    'User-Agent': userAgent,
    'X-GitHub-Api-Version': '2022-11-28',
  }
  const normalizedToken = token?.trim()
  if (normalizedToken) headers.Authorization = `Bearer ${normalizedToken}`

  let truncated = false
  for (let page = 1; page <= maxPages; page++) {
    if (Date.now() >= deadline) {
      traceUpstreamFailure('timeout')
      throw new ApiError('STARS_TIMEOUT', 'GitHub 星标读取超时，请稍后重试', 504)
    }
    const url = new URL(`https://api.github.com/users/${encodeURIComponent(username)}/starred`)
    url.searchParams.set('per_page', String(pageSize))
    url.searchParams.set('page', String(page))
    url.searchParams.set('sort', 'created')
    url.searchParams.set('direction', 'desc')

    let response: Response
    try {
      const signal = AbortSignal.any([totalSignal, AbortSignal.timeout(pageTimeoutMs)])
      response = await fetch(url, { method: 'GET', headers, redirect: 'manual', signal })
    } catch (error) {
      traceUpstreamFailure(upstreamFailureType(error))
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        throw new ApiError('STARS_TIMEOUT', 'GitHub 星标读取超时，请稍后重试', 504)
      }
      throw new ApiError('STARS_UNAVAILABLE', 'GitHub 数据源暂时不可用，请稍后刷新', 502)
    }

    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      traceUpstreamStatus(response.status)
      if (response.status === 401) throw new ApiError('STARS_TOKEN_INVALID', 'GitHub 授权失效，请检查服务端配置', 502)
      if (
        response.status === 429 ||
        (response.status === 403 &&
          (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')))
      ) {
        throw new ApiError('STARS_RATE_LIMITED', 'GitHub 接口请求额度已达上限，请稍后再试', 429)
      }
      if (response.status === 403) throw new ApiError('STARS_ACCESS_DENIED', 'GitHub 数据源访问受限，请稍后重试', 502)
      if (response.status === 404) throw new ApiError('STARS_USER_NOT_FOUND', '未找到配置的 GitHub 用户', 502)
      throw new ApiError('STARS_UNAVAILABLE', 'GitHub 数据源暂时不可用，请稍后刷新', 502)
    }

    if (!response.body) {
      traceUpstreamFailure('invalid-response')
      throw new ApiError('STARS_INVALID_RESPONSE', 'GitHub 返回了无效响应', 502)
    }

    let text: string
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      void response.body.cancel().catch(() => undefined)
      traceUpstreamFailure('timeout')
      throw new ApiError('STARS_TIMEOUT', 'GitHub 星标读取超时，请稍后重试', 504)
    }
    try {
      text = await readBoundedBody(response.body, pageBodyLimit, Math.min(pageTimeoutMs, remainingMs))
    } catch (error) {
      traceUpstreamFailure(upstreamFailureType(error))
      if (error instanceof BodyLimitError) throw new ApiError('STARS_INVALID_RESPONSE', 'GitHub 响应体过大', 502)
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        throw new ApiError('STARS_TIMEOUT', 'GitHub 星标读取超时，请稍后重试', 504)
      }
      throw new ApiError('STARS_UNAVAILABLE', 'GitHub 数据源暂时不可用，请稍后刷新', 502)
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(text)
    } catch {
      traceUpstreamFailure('invalid-response')
      throw new ApiError('STARS_INVALID_RESPONSE', 'GitHub 返回了无效响应', 502)
    }

    const decoded = rawPageSchema.safeParse(parsedJson)
    if (!decoded.success) {
      traceUpstreamFailure('invalid-response')
      throw new ApiError('STARS_INVALID_RESPONSE', 'GitHub 返回了无效响应', 502)
    }

    for (const entry of decoded.data) {
      const normalized = normalizeEntry(entry)
      if (normalized && !repos.has(normalized.id)) repos.set(normalized.id, normalized)
    }

    const linkNext = hasNextPage(response.headers.get('link'))
    if (linkNext === false || decoded.data.length < pageSize) break
    if (page === maxPages) {
      truncated = linkNext === true || decoded.data.length === pageSize
      break
    }
  }

  return { items: [...repos.values()], truncated }
}

export async function readStars(env: StarsEnv, params?: URLSearchParams): Promise<StarsResult> {
  const username = env.GITHUB_USERNAME?.trim() ?? ''
  const kv = env.HOROSCOPE_KV
  if (!kv || !username || !usernamePattern.test(username)) {
    throw new ApiError('STARS_NOT_CONFIGURED', 'GitHub 星标来源尚未配置', 503)
  }

  const forceRefresh = params?.get('refresh') === '1'
  const key = `stars:v1:${username.toLowerCase()}`
  let cached: string | null
  try {
    cached = await kv.get(key)
  } catch {
    throw new ApiError('STARS_CACHE_UNAVAILABLE', '星标缓存暂时不可用，请稍后重试', 503)
  }

  let snapshot: StarsResult | undefined
  if (cached && cached.length <= maxSnapshotChars) {
    let parsed: unknown
    try {
      parsed = JSON.parse(cached)
    } catch {
      // 损坏的快照按未命中处理。
    }
    const decoded = starsResultSchema.safeParse(parsed)
    if (decoded.success) {
      const data = decoded.data
      const age = Date.now() - Date.parse(data.fetchedAt)
      if (
        data.username.toLowerCase() === username.toLowerCase() &&
        !data.cacheHit && !data.stale && data.warning === null &&
        age >= 0 && age < starsRetentionMs
      ) {
        snapshot = data
        if (!forceRefresh && age < starsFreshMs) return { ...snapshot, cacheHit: true }
      }
    }
  }

  try {
    if (!env.STARS_READ_LIMITER) throw new ApiError('STARS_NOT_CONFIGURED', '星标读取保护尚未配置', 503)
    let allowed: boolean
    try {
      allowed = (await env.STARS_READ_LIMITER.limit({ key: 'lifespace:stars:read' })).success
    } catch {
      throw new ApiError('STARS_PROTECTION_UNAVAILABLE', '星标读取保护暂时不可用，请稍后重试', 503)
    }
    if (!allowed) throw new ApiError('STARS_RATE_LIMITED', '星标刷新过于频繁，请稍后再试', 429)

    const fetched = await fetchGithubStars(username, env.GITHUB_TOKEN)
    const normalized: StarsResult = {
      username,
      fetchedAt: new Date().toISOString(),
      cacheHit: false,
      stale: false,
      truncated: fetched.truncated,
      warning: null,
      items: fetched.items,
    }
    try {
      await kv.put(key, JSON.stringify(normalized), { expirationTtl: starsRetentionMs / 1000 })
    } catch {
      console.warn(JSON.stringify({ event: 'stars_cache_write_failed' }))
    }
    return normalized
  } catch (error) {
    const age = snapshot ? Date.now() - Date.parse(snapshot.fetchedAt) : NaN
    if (snapshot && age >= 0 && age < starsRetentionMs && error instanceof ApiError) {
      return { ...snapshot, cacheHit: true, stale: true, warning: { code: error.code, message: error.message } }
    }
    throw error
  }
}
