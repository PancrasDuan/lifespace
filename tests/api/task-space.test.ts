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
