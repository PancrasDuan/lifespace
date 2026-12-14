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

async function mcp(name: string, args: object, user = owner) {
  const response = await app.request('/api/agent/mcp', {
    method: 'POST',
    headers: { ...testAccessHeaders(user), Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  }, env)
  expect(response.status).toBe(200)
  const { result } = await response.json() as { result: { structuredContent: unknown; isError?: boolean } }
  return result.structuredContent
}

it('收藏工具拒绝伪造账户、非法网址、缺失版本与动作覆盖', async () => {
  const input = { requestId: crypto.randomUUID(), url: create.url }
  for (const [name, args, code] of [
    ['list_bookmarks', { owner: other }, 'INVALID_QUERY'],
    ['create_bookmark', { ...input, owner: other }, 'INVALID_BOOKMARK'],
    ['create_bookmark', { ...input, action: 'delete' }, 'INVALID_BOOKMARK'],
    ['create_bookmark', { ...input, url: 'https://user@example.org' }, 'INVALID_URL'],
    ['update_bookmark', { ...input, id: other, title: '', tags: [] }, 'INVALID_BOOKMARK'],
    ['delete_bookmark', { requestId: input.requestId, id: other }, 'INVALID_BOOKMARK'],
  ] as const) expect(await mcp(name, args)).toMatchObject({ error: { code } })
})

it.skipIf(!origin)('收藏 MCP 与网页共享账户、筛选、版本和幂等回执', async () => {
  const input = { requestId: crypto.randomUUID(), url: 'https://MCP.example.org' }
  const saved = { saved: true }
  const conflict = { error: { code: 'CONFLICT' } }
  expect(await mcp('create_bookmark', input)).toEqual(saved)
  expect(await mcp('create_bookmark', input)).toEqual(saved)
  expect(await mcp('create_bookmark', { ...input, requestId: crypto.randomUUID() })).toMatchObject({ error: { code: 'DUPLICATE' } })
  const [link] = await read()
  expect(link).toMatchObject({ title: 'mcp.example.org', tags: [] })
  expect(await mcp('list_bookmarks', { keyword: 'MCP' }, other)).toEqual({ items: [] })
  const target = { id: link.id, revision: link.revision }
  const edit = { ...target, requestId: crypto.randomUUID(), url: input.url, title: '参考资料', tags: ['Web', ' Web '] }
  expect(await mcp('update_bookmark', edit, other)).toMatchObject(conflict)
  expect(await mcp('update_bookmark', edit)).toEqual(saved)
  expect(await mcp('update_bookmark', edit)).toEqual(saved)
  const [updated] = await read()
  expect(updated).toMatchObject({ title: edit.title, tags: ['Web'] })
  for (const keyword of ['参考', 'MCP', 'web'])
    expect(await mcp('list_bookmarks', { keyword, tag: 'Web' })).toEqual({ items: [updated] })
  expect(await mcp('list_bookmarks', { keyword: '参考', tag: 'web' })).toEqual({ items: [] })
  expect(await mcp('list_bookmarks', { keyword: '缺失', tag: 'Web' })).toEqual({ items: [] })
  const remove = { ...target, requestId: crypto.randomUUID() }
  expect(await mcp('delete_bookmark', remove)).toMatchObject(conflict)
  remove.revision = updated.revision
  expect(await mcp('delete_bookmark', remove, other)).toMatchObject(conflict)
  expect(await mcp('delete_bookmark', remove)).toEqual(saved)
  expect(await mcp('delete_bookmark', remove)).toEqual(saved)
  expect(await mcp('create_bookmark', input)).toEqual(saved)
  expect(await read()).toEqual([])
})
