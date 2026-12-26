import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import app from './authenticated-app'
import { starsResultSchema } from '../../src/shared/stars-contracts'

const get = vi.fn<() => Promise<string | null>>()
const put = vi.fn<(_key: string, value: string) => Promise<void>>()
const env: Partial<CloudflareEnv> = {
  GITHUB_USERNAME: 'PancrasDuan',
  HOROSCOPE_KV: { get, put } as unknown as KVNamespace,
  GITHUB_TOKEN: 'test-github-token',
  STARS_READ_LIMITER: { limit: async () => ({ success: true }) },
}

function makeRawStar(id: number, overrides: Record<string, unknown> = {}) {
  return {
    starred_at: '2026-12-20T08:00:00Z',
    repo: {
      id,
      private: false,
      name: `repo-${id}`,
      full_name: `google/repo-${id}`,
      owner: { login: 'google', type: 'Organization', avatar_url: 'https://avatars.githubusercontent.com/u/1342004?v=4' },
      description: `Description for repo ${id}`,
      html_url: `https://github.com/google/repo-${id}`,
      homepage: `https://repo-${id}.example.com`,
      language: 'TypeScript',
      topics: ['cli', 'ai', 'cli'],
      stargazers_count: 1200 + id,
      archived: false,
      pushed_at: '2026-12-24T12:00:00Z',
      private_note: 'test-github-token',
      ...overrides,
    },
  }
}

beforeEach(() => {
  get.mockReset().mockResolvedValue(null)
  put.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('未配置或非法的 GitHub 用户名与限流器返回 503 且不请求上游', async () => {
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)

  for (const brokenEnv of [
    {},
    { ...env, GITHUB_USERNAME: '../bad' },
    { ...env, HOROSCOPE_KV: undefined },
    { ...env, STARS_READ_LIMITER: undefined },
  ]) {
    const response = await app.request('/api/stars', {}, brokenEnv)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: { code: 'STARS_NOT_CONFIGURED' } })
  }
  expect(fetchMock).not.toHaveBeenCalled()
})

test('拉取星标并透传只读认证头，过滤多余字段与非法链接', async () => {
  const fetchMock = vi.fn(async (input: URL, init: RequestInit) => {
    expect(input.origin).toBe('https://api.github.com')
    expect(input.pathname).toBe('/users/PancrasDuan/starred')
    expect(input.searchParams.get('per_page')).toBe('100')
    expect(input.searchParams.get('page')).toBe('1')
    expect(init.method).toBe('GET')
    expect(init.redirect).toBe('manual')
    const headers = new Headers(init.headers)
    expect(headers.get('Accept')).toBe('application/vnd.github.star+json')
    expect(headers.get('Authorization')).toBe('Bearer test-github-token')
    expect(headers.get('User-Agent')).toBe('lifespace-stars/1.0')
    return Response.json([
      makeRawStar(1, { homepage: 'vite.dev', topics: ['topic-0', ...Array.from({ length: 13 }, (_, i) => 'topic-' + i)] }),
      makeRawStar(2, { homepage: 'javascript:alert(1)', description: '  ', language: null, archived: true }),
      makeRawStar(3, { html_url: 'https://evil.example.com/phish' }),
      makeRawStar(4, { private: true }),
      makeRawStar(5, { visibility: 'internal' }),
      makeRawStar(6, { private: undefined }),
    ])
  })
  vi.stubGlobal('fetch', fetchMock)

  const response = await app.request('/api/stars', {}, env)
  expect(response.status).toBe(200)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  const text = await response.text()
  expect(text).not.toContain('test-github-token')
  expect(text).not.toContain('avatar_url')

  const body = starsResultSchema.parse(JSON.parse(text))
  expect(body.username).toBe('PancrasDuan')
  expect(body.cacheHit).toBe(false)
  expect(body.stale).toBe(false)
  expect(body.truncated).toBe(false)
  expect(body.warning).toBeNull()
  expect(body.items).toHaveLength(2)
  expect(JSON.parse(put.mock.calls[0][1])).toEqual(body)
  expect(body.items[0]).toMatchObject({
    id: 1,
    name: 'repo-1',
    fullName: 'google/repo-1',
    owner: 'google',
    ownerType: 'Organization',
    homepage: 'https://vite.dev/',
    topics: Array.from({ length: 13 }, (_, i) => 'topic-' + i),
    archived: false,
  })
  expect(body.items[1]).toMatchObject({
    id: 2,
    description: null,
    homepage: null,
    language: null,
    archived: true,
  })
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('支持分页聚合、去重并在达到 20 页上限时标记 truncated', async () => {
  const fetchMock = vi.fn(async (input: URL) => {
    const page = Number(input.searchParams.get('page'))
    if (page === 1) {
      const pageItems = Array.from({ length: 100 }, (_, i) => makeRawStar(i + 1))
      return new Response(JSON.stringify(pageItems), {
        headers: {
          'Content-Type': 'application/json',
          Link: '<https://api.github.com/users/PancrasDuan/starred?page=2>; rel="next"',
        },
      })
    }
    return Response.json([makeRawStar(100), makeRawStar(101)])
  })
  vi.stubGlobal('fetch', fetchMock)

  const response = await app.request('/api/stars', {}, { ...env, GITHUB_TOKEN: undefined })
  expect(response.status).toBe(200)
  const body = starsResultSchema.parse(await response.json())
  expect(body.items).toHaveLength(101)
  expect(body.truncated).toBe(false)
  expect(fetchMock).toHaveBeenCalledTimes(2)

  // 超过 20 页上限时停止请求并标记 truncated
  const fullPagesFetch = vi.fn(async (input: URL) => {
    const page = Number(input.searchParams.get('page'))
    const pageItems = Array.from({ length: 100 }, (_, i) => makeRawStar(page * 1000 + i))
    return new Response(JSON.stringify(pageItems), {
      headers: {
        'Content-Type': 'application/json',
        Link: `<https://api.github.com/users/PancrasDuan/starred?page=${page + 1}>; rel="next"`,
      },
    })
  })
  vi.stubGlobal('fetch', fullPagesFetch)
  const truncatedResponse = await app.request('/api/stars', {}, env)
  const truncatedBody = starsResultSchema.parse(await truncatedResponse.json())
  expect(fullPagesFetch).toHaveBeenCalledTimes(20)
  expect(truncatedBody.items).toHaveLength(2000)
  expect(truncatedBody.truncated).toBe(true)
})

test('KV 读取故障返回 503，不回源', async () => {
  get.mockRejectedValue(new Error('test-github-token'))
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  const response = await app.request('/api/stars', {}, env)
  expect(response.status).toBe(503)
  expect(await response.json()).toMatchObject({ error: { code: 'STARS_CACHE_UNAVAILABLE' } })
  expect(fetchMock).not.toHaveBeenCalled()
})

test('KV 写失败仅记录事件，仍返回合法结果', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  put.mockRejectedValue(new Error('test-github-token'))
  vi.stubGlobal('fetch', async () => Response.json([makeRawStar(1)]))
  const response = await app.request('/api/stars', {}, env)
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ cacheHit: false, items: [{ id: 1 }] })
  expect(warn.mock.calls).toEqual([[JSON.stringify({ event: 'stars_cache_write_failed' })]])
})

test('损坏、超限、异用户、未来或非干净快照均按未命中处理', async () => {
  vi.stubGlobal('fetch', async () => Response.json([]))
  const clean = await (await app.request('/api/stars', {}, env)).json() as object
  for (const value of [
    '{', '{}', JSON.stringify(clean).padEnd(2_000_001),
    ...[{ username: 'other' }, { fetchedAt: new Date(Date.now() + 60000).toISOString() },
      { stale: true }, { cacheHit: true }, { warning: { code: 'x', message: 'x' } }]
      .map(fields => JSON.stringify({ ...clean, ...fields })),
  ]) {
    get.mockResolvedValue(value)
    expect(await (await app.request('/api/stars', {}, env)).json()).toMatchObject({ cacheHit: false })
  }
})

test('满 1 小时重新限流，限流失败只回退到不足 24 小时的快照', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const start = Date.now()
  vi.stubGlobal('fetch', async () => Response.json([]))
  get.mockResolvedValue(await (await app.request('/api/stars', {}, env)).text())
  const limited = { ...env, STARS_READ_LIMITER: { limit: async () => ({ success: false }) } }
  for (const age of [3_600_000, 86_399_999]) {
    vi.setSystemTime(start + age)
    const response = await app.request('/api/stars', {}, limited)
    expect(await response.json()).toMatchObject({ cacheHit: true, stale: true, warning: { code: 'STARS_RATE_LIMITED' } })
  }
  vi.setSystemTime(start + 86_400_000)
  expect((await app.request('/api/stars', {}, limited)).status).toBe(429)
})

test('KV 缓存命中跳过上游与限流，refresh=1 强制回源并在失败时回退快照', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  put.mockImplementation(async (_key, value) => { get.mockResolvedValue(value) })
  const limiter = vi.fn(async () => ({ success: true }))
  let callCount = 0
  const fetchMock = vi.fn(async () => {
    callCount++
    if (callCount === 1) return Response.json([makeRawStar(1)])
    return new Response(JSON.stringify({ message: 'API rate limit exceeded test-github-token' }), {
      status: 403,
      headers: { 'x-ratelimit-remaining': '0', 'Content-Type': 'application/json' },
    })
  })
  vi.stubGlobal('fetch', fetchMock)

  const testEnv = { ...env, STARS_READ_LIMITER: { limit: limiter } }

  // 第一次回源并写入缓存
  const first = starsResultSchema.parse(await (await app.request('/api/stars', {}, testEnv)).json())
  expect(first.cacheHit).toBe(false)
  expect(first.items).toHaveLength(1)
  expect(limiter).toHaveBeenCalledTimes(1)
  expect(fetchMock).toHaveBeenCalledTimes(1)

  expect(get).toHaveBeenCalledWith('stars:v1:pancrasduan')
  expect(put).toHaveBeenCalledWith('stars:v1:pancrasduan', JSON.stringify(first), { expirationTtl: 86400 })
  vi.setSystemTime(Date.now() + 3_599_999)
  // 第二次走缓存，不触发上游与限流
  const second = starsResultSchema.parse(await (await app.request('/api/stars', {}, testEnv)).json())
  expect(second.cacheHit).toBe(true)
  expect(second.stale).toBe(false)
  expect(limiter).toHaveBeenCalledTimes(1)
  expect(fetchMock).toHaveBeenCalledTimes(1)

  // refresh=1 回源失败时，回退 24h 内旧快照并附带告警（不泄露 token）
  const refreshed = await app.request('/api/stars?refresh=1', {}, testEnv)
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(limiter).toHaveBeenCalledTimes(2)
  expect(put).toHaveBeenCalledTimes(1)
  expect(refreshed.status).toBe(200)
  const refreshedText = await refreshed.text()
  expect(refreshedText).not.toContain('test-github-token')
  const staleResult = starsResultSchema.parse(JSON.parse(refreshedText))
  expect(staleResult.cacheHit).toBe(true)
  expect(staleResult.stale).toBe(true)
  expect(staleResult.warning?.code).toBe('STARS_RATE_LIMITED')
  expect(staleResult.items).toHaveLength(1)
})

test('上游错误与限流正确映射且只读接口拒绝写入方法', async () => {
  const cases = [
    { status: 401, headers: {}, expectedStatus: 502, code: 'STARS_TOKEN_INVALID' },
    { status: 403, headers: { 'x-ratelimit-remaining': '0' }, expectedStatus: 429, code: 'STARS_RATE_LIMITED' },
    { status: 403, headers: { 'retry-after': '60' }, expectedStatus: 429, code: 'STARS_RATE_LIMITED' },
    { status: 404, headers: {}, expectedStatus: 502, code: 'STARS_USER_NOT_FOUND' },
    { status: 500, headers: {}, expectedStatus: 502, code: 'STARS_UNAVAILABLE' },
  ] as const

  for (const item of cases) {
    vi.stubGlobal('fetch', async () => new Response('test-github-token', { status: item.status, headers: item.headers }))
    const response = await app.request('/api/stars', {}, env)
    expect(response.status).toBe(item.expectedStatus)
    const text = await response.text()
    expect(text).not.toContain('test-github-token')
    expect(JSON.parse(text)).toMatchObject({ error: { code: item.code } })
  }

  // 本地限流触发且无缓存时返回 429
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  const limited = await app.request('/api/stars', {}, {
    ...env,
    STARS_READ_LIMITER: { limit: async () => ({ success: false }) },
  })
  expect(limited.status).toBe(429)
  expect(fetchMock).not.toHaveBeenCalled()

  // POST 方法不可用
  const postRes = await app.request('/api/stars', { method: 'POST' }, env)
  expect(postRes.status).toBe(404)
})
