import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import app from '../../worker'
import { authEnv, testAccessHeaders, testJwks, isTestJwks } from '../support/auth-kv'

const origin = process.env.BOOKMARKS_LOCAL_RPC
if (origin && !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error('仅限隔离数据库')
const owner = crypto.randomUUID(),
  other = crypto.randomUUID()
const service = 'https://bookmarks.example.invalid'
const env = authEnv({ SUPABASE_URL: service, SUPABASE_SECRET_KEY: 'local' }, [owner, other])
const send = (change?: object, id = owner, requestId = crypto.randomUUID()) =>
  app.request(
    '/api/bookmarks',
    {
      method: change ? 'POST' : 'GET',
      headers: testAccessHeaders(id),
      body: change && JSON.stringify({ requestId, change }),
    },
    env,
  )
const read = async (id = owner) =>
  (await (await send(undefined, id)).json()) as { id: string; revision: string; title: string; tags: string[] }[]
const create = { action: 'create', url: 'https://EXAMPLE.com', title: '', tags: ['工具', ' 工具 ', '文档'] }

beforeEach(() => {
  const original = fetch
  vi.stubGlobal('fetch', (url: RequestInfo | URL, init?: RequestInit) => {
    if (isTestJwks(url)) return Promise.resolve(testJwks())
    const target = new URL(String(url))
    if (!origin || target.origin !== service) throw Error()
    return original(origin + target.pathname.replace('/rest/v1', ''), init)
  })
})
afterEach(() => vi.unstubAllGlobals())
it('拒绝非网页地址、带凭据地址和伪造归属', async () => {
  for (const url of ['javascript:alert(1)', 'file:///a', 'https://user@example.com', 'invalid'])
    expect((await send({ ...create, url })).status).toBe(400)
  expect((await send({ ...create, owner: other })).status).toBe(400)
})
describe.skipIf(!origin)('书签 Worker → PostgREST → PG17', () => {
  it('账户隔离、去重、重放、并发编辑和删除', async () => {
    const request = crypto.randomUUID()
    const results = await Promise.all([send(create, owner, request), send(create, owner, request)])
    expect(results.map((r) => r.status)).toEqual([200, 200])
    expect((await send({ ...create, title: '其他' }, owner, request)).status).toBe(409)
    expect((await send({ ...create, url: 'https://example.com/' })).status).toBe(409)
    const list = await read()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ title: 'example.com', tags: ['工具', '文档'] })
    const { id, revision } = list[0]
    expect(await read(other)).toEqual([])
    expect((await send(create, other)).status).toBe(200)
    const edit = { ...create, action: 'edit', title: '资料', id, revision }
    const remove = { action: 'delete', id, revision }
    for (const change of [edit, remove]) expect((await send(change, other)).status).toBe(409)
    const race = await Promise.all([send(edit), send(edit)])
    expect(race.map((r) => r.status).sort()).toEqual([200, 409])
    expect((await send(remove)).status).toBe(409)
    const [updated] = await read()
    expect(updated.title).toBe('资料')
    expect((await send({ ...remove, revision: updated.revision })).status).toBe(200)
    expect((await send(create, owner, request)).status).toBe(200)
    expect(await read()).toEqual([])
    expect(await read(other)).toHaveLength(1)
  })
})
