import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHmac } from 'node:crypto'
import { ledgerPageSchema, ledgerReceiptSchema, ledgerDetailSchema } from '../../src/shared/ledger'
import { installLedgerDatabase, ledgerAuthKv, ledgerEnv, ledgerRequest, ledgerRpc, ledgerTestAccount, ordinaryEntry } from '../support/ledger-database'
import { testAccessHeaders } from '../support/auth-kv'
import app from '../../worker/index'

describe.skipIf(!ledgerRpc)('账单正式 HTTP 与隔离 PostgreSQL/PostgREST 边界补充', () => {
  let restore: () => void
  beforeEach(() => { restore = installLedgerDatabase() })
  afterEach(() => restore())
  const read = async (owner: string, query = '') => {
    const response = await ledgerRequest(owner, '/api/ledger/entries' + query)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    return ledgerPageSchema.parse(await response.json())
  }
  const write = async (owner: string, input?: Awaited<ReturnType<typeof ordinaryEntry>>) => {
    input ??= await ordinaryEntry(owner)
    const response = await ledgerRequest(owner, '/api/ledger/entries', input)
    expect(response.status).toBe(200)
    return ledgerReceiptSchema.parse(await response.json())
  }
  it('浏览器 anon/authenticated 角色通过真实 PostgREST 直访两表和三个 RPC 均被拒绝', async () => {
    const owner = crypto.randomUUID()
    await write(owner)
    const direct = (role: string, path: string, body?: unknown) => {
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
      const payload = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role, exp: Math.floor(Date.now() / 1000) + 300 })}`
      const signature = createHmac('sha256', process.env.LEDGER_LOCAL_JWT_SECRET!).update(payload).digest('base64url')
      return fetch(new URL(path, ledgerRpc), { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${payload}.${signature}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    }
    // A positive control proves signatures work; denials below must come from privileges.
    expect((await direct('service_role', '/rpc/ledger_list', { p_owner: owner, p_page: 1 })).status).toBe(200)
    expect([401, 403, 404]).toContain((await direct('service_role', '/rpc/ledger_apply_balance', { p_owner: owner, p_account: await ledgerTestAccount(owner), p_delta: 1 })).status)
    for (const role of ['anon', 'authenticated']) {
      for (const table of ['ledger_entries', 'ledger_owner_revision']) expect([401, 403, 404]).toContain((await direct(role, `/${table}?select=*`)).status)
      for (const [name, params] of [
        ['ledger_list', { p_owner: owner, p_page: 1 }],
        ['ledger_detail', { p_owner: owner, p_id: crypto.randomUUID(), p_refund_page: 2, p_version: 2 }],
        ['ledger_create', { p_owner: owner, p_input: await ordinaryEntry(owner), p_version: null }],
      ] as const) expect([401, 403, 404]).toContain((await direct(role, `/rpc/${name}`, params)).status)
    }
    expect(await read(owner)).toMatchObject({ total: 1, version: 2 })
  })
  it('空账户版本零、首次并发独立写入、同编号并发去重、异内容拒绝且重试返回当前版本', async () => {
    const owner = crypto.randomUUID()
    expect(await read(owner)).toEqual({ items: [], total: 0, page: 1, pageSize: 30, version: 0 })
    const input = await ordinaryEntry(owner)
    const receipts = await Promise.all(Array.from({ length: 8 }, () => write(owner, input)))
    expect(new Set(receipts.map(item => item.entryId)).size).toBe(1)
    expect(await read(owner)).toMatchObject({ total: 1, version: 2 })
    const copies = await Promise.all(Array.from({ length: 5 }, () => write(owner)))
    expect(new Set(copies.map(item => item.entryId)).size).toBe(5)
    expect(await read(owner)).toMatchObject({ total: 6, version: 7 })
    expect(await write(owner, input)).toEqual({ entryId: receipts[0].entryId, version: 7, deleted: false })
    const reused = await ledgerRequest(owner, '/api/ledger/entries', { ...input, note: '另一笔内容' })
    expect(reused.status).toBe(409)
    expect(await reused.json()).toMatchObject({ error: { code: 'REQUEST_ID_REUSED' } })
    expect(await read(owner)).toMatchObject({ total: 6, version: 7 })
  })
  it('61 条同秒流水分页 30／30／1，标识稳定倒序且不漏不重', async () => {
    const owner = crypto.randomUUID()
    const receipts = await Promise.all(Array.from({ length: 61 }, () => write(owner)))
    const pages = await Promise.all([read(owner), read(owner, '?page=2'), read(owner, '?page=3')])
    expect(pages.map(page => page.items.length)).toEqual([30, 30, 1])
    const ids = pages.flatMap(page => page.items.map(entry => entry.id))
    expect(ids).toEqual(receipts.map(item => item.entryId).sort().reverse())
    expect(pages.every(page => page.total === 61 && page.version === 62)).toBe(true)
    expect(await read(owner, '?page=2')).toEqual(pages[1])
  })
  it('插入后版本更新故障完整回滚，错误响应不泄露数据库细节且同 owner 可继续创建', async () => {
    const owner = crypto.randomUUID()
    const response = await ledgerRequest(owner, '/api/ledger/entries', await ordinaryEntry(owner, { note: 'ledger91-rollback' }))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: { code: 'SAVE_UNKNOWN' } })
    expect(await read(owner)).toMatchObject({ items: [], total: 0, version: 1 })
    await write(owner)
    expect(await read(owner)).toMatchObject({ total: 1, version: 2 })
  })
  it('金额、分类、Unicode 码点、trim 与 UTC 秒精度约束拒绝无效写入并保留版本', async () => {
    const owner = crypto.randomUUID()
    for (const invalid of [
      { amountCents: 0 }, { amountCents: -100000000000 }, { amountCents: -1.5 }, { amountCents: 1 }, { amountCents: '10' },
      { direction: 'refund' }, { categoryCode: 'salary' }, { categoryCode: 'custom' }, { accountName: ' \t\u3000' },
      { accountName: '😀'.repeat(51) }, { note: '中'.repeat(500) + '😀' }, { occurredAt: '2099-01-01T00:00:00.000Z' },
      { occurredAt: '2026-01-02T03:04:05.001Z' }, { occurredAt: '2026-02-30T00:00:00.000Z' },
      { owner: crypto.randomUUID() }, { ownerId: crypto.randomUUID() }, { parentEntryId: crypto.randomUUID() }, { status: 'completed' },
    ]) expect((await ledgerRequest(owner, '/api/ledger/entries', await ordinaryEntry(owner, invalid))).status).toBe(400)
    expect(await read(owner)).toMatchObject({ total: 0, version: 1 })
    const receipt = await write(owner, await ordinaryEntry(owner, { amountCents: -99999999999, accountId: await ledgerTestAccount(owner, '\u3000' + '😀'.repeat(50) + '\u00a0'), note: '\n' + '中😀'.repeat(250) + '\t' }))
    const detail = ledgerDetailSchema.parse(await (await ledgerRequest(owner, `/api/ledger/entries/${receipt.entryId}`)).json())
    expect(detail.entry).toMatchObject({ amountCents: -99999999999, accountName: '😀'.repeat(50), note: '中😀'.repeat(250), occurredAt: '2026-01-02T03:04:05.000Z', parentEntryId: null, status: 'completed' })
    await write(owner, await ordinaryEntry(owner, { direction: 'income', amountCents: 99999999999, categoryCode: 'salary' }))
    expect(await read(owner)).toMatchObject({ total: 2, version: 4 })
  })
  it('历史分类读取与退款继承独立于普通新建词表，旧命令回执仍可重放', async () => {
    const owner = crypto.randomUUID()
    // This disposable service fixture represents a legitimate historical
    // ordinary category no longer listed by the current Worker policy.
    const input = await ordinaryEntry(owner, { categoryCode: 'synthetic_future_category', amountCents: -100 })
    const fixture = (version: number | null) => fetch(new URL('/rpc/ledger_create', ledgerRpc!), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_owner: owner, p_input: input, p_version: version }),
    })
    const prepared = await fixture(null)
    expect(prepared.status).toBe(200)
    expect(await read(owner)).toMatchObject({ total: 0, version: 1 })
    const committed = await fixture((await prepared.json() as { version: number }).version)
    expect(committed.status).toBe(200)
    const original = ledgerReceiptSchema.parse(await committed.json())
    expect((await read(owner)).items[0]).toMatchObject({ categoryCode: input.categoryCode, amountCents: -100 })
    const disallowed = await ledgerRequest(owner, '/api/ledger/entries', { ...input, requestId: crypto.randomUUID() })
    expect(disallowed.status).toBe(400)
    expect(await disallowed.json()).toMatchObject({ error: { code: 'INVALID_ENTRY' } })
    expect(await write(owner, input)).toEqual(original)
    const refund = await ledgerRequest(owner, `/api/ledger/entries/${original.entryId}/refunds`, {
      requestId: crypto.randomUUID(), amountCents: 50, occurredAt: input.occurredAt, note: '',
    })
    expect(refund.status).toBe(200)
    const child = ledgerReceiptSchema.parse(await refund.json())
    const detail = ledgerDetailSchema.parse(await (await ledgerRequest(owner, `/api/ledger/entries/${child.entryId}`)).json())
    expect(detail.entry).toMatchObject({ categoryCode: input.categoryCode, parentEntryId: original.entryId })
    expect(await read(owner)).toMatchObject({ total: 2, version: 3 })
  })
  it('提交前余额被正常修正时拒绝过期决策、重读并按新余额判定', async () => {
    const owner = crypto.randomUUID(), accountId = await ledgerTestAccount(owner)
    const input = await ordinaryEntry(owner, { accountId, direction: 'income', categoryCode: 'salary', amountCents: 100 })
    const ledgerFetch = globalThis.fetch
    let prepares = 0, commits = 0
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith('/rpc/ledger_create')) {
        const params = JSON.parse(String(init?.body))
        if (params.p_version === null) prepares++
        else if (++commits === 1) {
          const correction = await ledgerRequest(owner, `/api/ledger/accounts/${accountId}`, {
            requestId: crypto.randomUUID(), balanceCents: 99_999_999_999, expectedBalanceCents: 0,
          }, 'PATCH')
          expect(correction.status).toBe(200)
        }
      }
      return ledgerFetch(url, init)
    }
    try {
      const denied = await ledgerRequest(owner, '/api/ledger/entries', input)
      expect(denied.status).toBe(409)
      expect(await denied.json()).toMatchObject({ error: { code: 'BALANCE_LIMIT' } })
    } finally { globalThis.fetch = ledgerFetch }
    expect([prepares, commits]).toEqual([2, 1])
    expect(await read(owner)).toMatchObject({ total: 0, version: 2 })
  })
  it('已提交但丢失回执不在 Worker 内自动重写', async () => {
    const owner = crypto.randomUUID(), input = await ordinaryEntry(owner, { amountCents: -100 })
    const ledgerFetch = globalThis.fetch
    let prepares = 0, commits = 0
    globalThis.fetch = async (url, init) => {
      const response = await ledgerFetch(url, init)
      if (String(url).endsWith('/rpc/ledger_create')) {
        const params = JSON.parse(String(init?.body))
        if (params.p_version === null) prepares++
        else {
          commits++
          expect(response.ok).toBe(true)
          return Response.json({ message: 'LEDGER_VERSION_CHANGED', code: 'P0001' }, { status: 503 })
        }
      }
      return response
    }
    try {
      expect((await ledgerRequest(owner, '/api/ledger/entries', input)).status).toBe(503)
    } finally { globalThis.fetch = ledgerFetch }
    expect([prepares, commits]).toEqual([1, 1])
    const committed = await read(owner)
    expect(committed).toMatchObject({ version: 2, total: 1 })
    expect(await write(owner, input)).toEqual({ entryId: committed.items[0].id, version: 2, deleted: false })
    expect(await read(owner)).toEqual(committed)
  })
  it('trim 只移除 Unicode 空白，保留账户和备注两端的普通字母 v', async () => {
    const owner = crypto.randomUUID()
    const receipt = await write(owner, await ordinaryEntry(owner, { accountId: await ledgerTestAccount(owner, '\vrev\v'), note: '\vv\v' }))
    const detail = ledgerDetailSchema.parse(await (await ledgerRequest(owner, `/api/ledger/entries/${receipt.entryId}`)).json())
    expect(detail.entry).toMatchObject({ accountName: 'rev', note: 'v' })
  })
  it('每个请求重新鉴权与身份映射、本人列表详情隔离，未交付命令和直接编辑拒绝', async () => {
    const owner = crypto.randomUUID(), other = crypto.randomUUID()
    const receipt = await write(owner)
    expect(await read(other)).toMatchObject({ total: 0, version: 0 })
    expect((await ledgerRequest(other, `/api/ledger/entries/${receipt.entryId}`)).status).toBe(404)
    expect((await ledgerRequest(owner, `/api/ledger/entries/${receipt.entryId}`, { note: '篡改' }, 'PATCH')).status).toBe(404)
    expect((await ledgerRequest(owner, `/api/ledger/entries/${receipt.entryId}/refunds`, {})).status).toBe(400)
    expect((await ledgerRequest(owner, `/api/ledger/entries/${receipt.entryId}/delete`, {})).status).toBe(400)
    const unauthenticated = await app.request('/api/ledger/entries', {}, ledgerEnv)
    expect(unauthenticated.status).toBe(401)
    const original = ledgerAuthKv.value
    ledgerAuthKv.value = '[]'
    try {
      // Bypass the fixture helper, which would add the removed mapping again.
      expect((await app.request('/api/ledger/entries', { headers: testAccessHeaders(owner, 'ledger@example.invalid') }, ledgerEnv)).status).toBe(403)
    } finally { ledgerAuthKv.value = original }
    for (const query of ['?ownerId=' + other, '?page=0', '?page=1.2', '?pageSize=100']) expect((await ledgerRequest(owner, '/api/ledger/entries' + query)).status).toBe(400)
    expect(await read(owner)).toMatchObject({ total: 1, version: 2 })
  })
})
