import { it, vi, expect, afterEach } from 'vitest'
import app from '../../worker'
import { authEnv, testAccessHeaders, testJwks, isTestJwks } from '../support/auth-kv'
const env = authEnv({ SUPABASE_URL: 'https://tasks.example.invalid', SUPABASE_SECRET_KEY: 'local' })
afterEach(() => vi.unstubAllGlobals())
it('Tasks 在数据访问之前核对 Access、同源、账户和 JSON 边界', async () => {
  let queries = 0
  vi.stubGlobal('fetch', async (url: RequestInfo | URL) => {
    if (isTestJwks(url)) return testJwks()
    queries++
    throw Error()
  })
  const post = async (headers: Record<string, string>, body = '{}') =>
    (await app.request('/api/tasks/create', { method: 'POST', headers, body }, env)).status
  expect(await post({})).toBe(401)
  expect(await post({ ...testAccessHeaders(), Origin: 'https://other.invalid' })).toBe(403)
  expect(await post({ ...testAccessHeaders(), 'X-LifeSpace-Owner': crypto.randomUUID() })).toBe(401)
  expect(await post({ ...testAccessHeaders(), 'Content-Type': 'text/plain' })).toBe(400)
  expect(await post(testAccessHeaders(), JSON.stringify({ owner_id: crypto.randomUUID() }))).toBe(400)
  expect(queries).toBe(0)
})

it('Tasks RPC 使用当前 Worker 支持的手动重定向，拒绝上游跳转', async () => {
  const redirects: RequestRedirect[] = []
  vi.stubGlobal('fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    if (isTestJwks(url)) return testJwks()
    redirects.push(new Request(url, init).redirect)
    return Response.redirect('https://other.invalid/', 307)
  })
  const response = await app.request('/api/tasks', { headers: testAccessHeaders() }, env)
  expect(response.status).toBe(502)
  expect(redirects).toEqual(['manual'])
})
