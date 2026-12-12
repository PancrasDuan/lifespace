import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHmac } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { ledgerDeletePreviewSchema, ledgerDetailSchema, ledgerPageSchema, ledgerReceiptSchema } from '../../src/shared/ledger'
import { installLedgerDatabase, ledgerRequest, ledgerRpc, ordinaryEntry } from '../support/ledger-database'

const refundInput = (overrides: Record<string, unknown> = {}) => ({ requestId: crypto.randomUUID(), amountCents: 3000, occurredAt: '2026-01-02T03:04:05.000Z', note: '', ...overrides })
const path = (parent: string) => `/api/ledger/entries/${parent}/refunds`
describe.skipIf(!ledgerRpc)('退款正式 HTTP 与隔离 PostgreSQL/PostgREST 边界补充', () => {
  let restore: () => void
  beforeEach(() => { restore = installLedgerDatabase() })
  afterEach(() => restore())
  const read = async (owner: string, suffix = '') => {
    const response = await ledgerRequest(owner, '/api/ledger/entries' + suffix)
    expect(response.status).toBe(200)
    return ledgerPageSchema.parse(await response.json())
  }
  const write = async (owner: string, input?: Awaited<ReturnType<typeof ordinaryEntry>>) => {
    input ??= await ordinaryEntry(owner, { amountCents: -10000, categoryCode: 'dining' })
    const response = await ledgerRequest(owner, '/api/ledger/entries', input)
    expect(response.status).toBe(200)
    return ledgerReceiptSchema.parse(await response.json())
  }
  const refund = async (owner: string, parent: string, input = refundInput()) => {
    const response = await ledgerRequest(owner, path(parent), input)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    return ledgerReceiptSchema.parse(await response.json())
  }
  const detail = async (owner: string, id: string) => ledgerDetailSchema.parse(await (await ledgerRequest(owner, `/api/ledger/entries/${id}`)).json())
  it('结清后的退款允许信用卡溢缴款，消费信贷拒绝正余额', async () => {
    const owner = crypto.randomUUID()
    for (const accountType of ['credit_card', 'consumer_credit']) {
      const response = await ledgerRequest(owner, '/api/ledger/accounts', { requestId: crypto.randomUUID(), name: accountType, accountType, balanceCents: 0 })
      const { accountId } = await response.json() as { accountId: string }
      const { entryId } = await write(owner, await ordinaryEntry(owner, { accountId, amountCents: -3000 }))
      expect((await ledgerRequest(owner, '/api/ledger/accounts/' + accountId, { requestId: crypto.randomUUID(), balanceCents: 0, expectedBalanceCents: -3000 }, 'PATCH')).status).toBe(200)
      expect((await ledgerRequest(owner, path(entryId), refundInput())).status).toBe(accountType === 'credit_card' ? 200 : 409)
    }
  })

  it('500笔最大备注合法退款的父详情保持有界且所有关联可稳定翻页访问', async () => {
    const owner = crypto.randomUUID(), parent = await write(owner, await ordinaryEntry(owner, { amountCents: -501 }))
    const ids: string[] = []
    for (let index = 0; index < 500; index++) ids.push((await refund(owner, parent.entryId, refundInput({ amountCents: 1, note: '😀'.repeat(500) }))).entryId)
    const first = await ledgerRequest(owner, `/api/ledger/entries/${parent.entryId}`)
    expect(first.status).toBe(200)
    const raw = await first.text()
    expect(Buffer.byteLength(raw)).toBeLessThan(16000)
    expect(JSON.parse(raw)).toMatchObject({ entry: { amountCents: -501, status: 'partial-refund' }, refundCount: 500, refundedCents: 500, refundPage: 1, refundPageSize: 30, version: 502 })
    const seen: string[] = [], observations: { page: number; bytes: number; ms: number }[] = []
    for (let page = 1; page <= 17; page++) {
      const start = performance.now()
      const response = await ledgerRequest(owner, `/api/ledger/entries/${parent.entryId}?refundPage=${page}&version=502`)
      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      const text = await response.text(), value = ledgerDetailSchema.parse(JSON.parse(text))
      observations.push({ page, bytes: Buffer.byteLength(text), ms: performance.now() - start })
      expect(Buffer.byteLength(text)).toBeLessThan(16000)
      expect(value).toMatchObject({ refundCount: 500, refundedCents: 500, refundPage: page, version: 502, entry: { status: 'partial-refund', amountCents: -501 } })
      expect(value.refunds).toHaveLength(page === 17 ? 20 : 30)
      seen.push(...value.refunds.map(item => item.id))
      if (page === 8) expect(await (await ledgerRequest(owner, `/api/ledger/entries/${parent.entryId}?refundPage=8&version=502`)).json()).toEqual(value)
    }
    expect(seen).toEqual(ids.sort().reverse())
    expect(new Set(seen).size).toBe(500)
    for (const id of seen) expect(await detail(owner, id)).toMatchObject({ entry: { id, note: '😀'.repeat(500), amountCents: 1 }, parentEntry: { id: parent.entryId, status: 'partial-refund' } })
    for (const query of ['refundPage=0', 'refundPage=1&refundPage=2', 'refundPage=1e1', 'refundPage=9007199254740992', 'version=-1', 'owner=forged'])
      expect((await ledgerRequest(owner, `/api/ledger/entries/${parent.entryId}?${query}`)).status).toBe(400)
    expect((await ledgerRequest(crypto.randomUUID(), `/api/ledger/entries/${parent.entryId}?refundPage=17&version=502`)).status).toBe(404)
    // A far page remains a valid bounded query, rather than hiding links behind a product cap.
    expect(await (await ledgerRequest(owner, `/api/ledger/entries/${parent.entryId}?refundPage=1000001`)).json()).toMatchObject({ refunds: [], refundCount: 500 })
    expect((await ledgerRequest(owner, path(parent.entryId), refundInput({ amountCents: 2 }))).status).toBe(409)
    const preview = async (id: string) => ledgerDeletePreviewSchema.parse(await (await ledgerRequest(owner, `/api/ledger/entries/${id}/delete-preview`)).json())
    const before = await preview(parent.entryId)
    expect(before.refundCount).toBe(500)
    const lastInput = refundInput({ amountCents: 1 }), last = await refund(owner, parent.entryId, lastInput)
    expect(await detail(owner, parent.entryId)).toMatchObject({ entry: { amountCents: -501, status: 'full-refund' }, refundCount: 501, refundedCents: 501 })
    const stale = await ledgerRequest(owner, `/api/ledger/entries/${parent.entryId}?refundPage=2&version=502`)
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ error: { code: 'LIST_CHANGED' } })
    expect((await ledgerRequest(owner, `/api/ledger/entries/${parent.entryId}/delete`, { scope: before.scope })).status).toBe(409)
    const childScope = (await preview(seen[0])).scope
    const removed = await ledgerRequest(owner, `/api/ledger/entries/${seen[0]}/delete`, { scope: childScope })
    expect(await removed.json()).toMatchObject({ deleted: true, version: 504 })
    expect(await (await ledgerRequest(owner, `/api/ledger/entries/${seen[0]}/delete`, { scope: childScope })).json()).toMatchObject({ version: 504 })
    expect(await detail(owner, parent.entryId)).toMatchObject({ entry: { amountCents: -501, status: 'partial-refund' }, refundedCents: 500, refundCount: 500 })
    const after = await preview(parent.entryId)
    expect(after.refundCount).toBe(500)
    expect(after.scope).not.toBe(before.scope)
    expect(await (await ledgerRequest(owner, `/api/ledger/entries/${parent.entryId}/delete`, { scope: after.scope })).json()).toMatchObject({ deleted: true, version: 505 })
    expect(await read(owner)).toMatchObject({ total: 0, version: 505 })
    for (const id of [parent.entryId, last.entryId, ...seen]) expect((await ledgerRequest(owner, `/api/ledger/entries/${id}`)).status).toBe(404)
    expect(await refund(owner, parent.entryId, lastInput)).toMatchObject({ entryId: last.entryId, deleted: true, version: 505 })
    await writeFile(process.env.LEDGER_ASSOCIATION_HTTP_REPORT || '.cache/ledger-association-http.json', JSON.stringify({ refunds: 500, linksRead: seen.length, pages: observations, fullAndPartialStatus: true, deleteVersion: 505 }, null, 2))
  }, 30000)
  it('并发退款共享 owner 事务锁，累计不超额且失败无流水或版本增量', async () => {
    const owner = crypto.randomUUID(), parent = await write(owner)
    const outcomes = await Promise.all(Array.from({ length: 10 }, async () => ledgerRequest(owner, path(parent.entryId), refundInput())))
    expect(outcomes.filter(item => item.status === 200)).toHaveLength(3)
    for (const response of outcomes.filter(item => item.status !== 200)) {
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ error: { code: 'REFUND_LIMIT' } })
    }
    expect(await read(owner)).toMatchObject({ total: 4, version: 5 })
    expect((await detail(owner, parent.entryId)).entry).toMatchObject({ amountCents: -10000, status: 'partial-refund' })
    await refund(owner, parent.entryId, refundInput({ amountCents: 1000 }))
    expect((await detail(owner, parent.entryId)).entry.status).toBe('full-refund')
    expect((await ledgerRequest(owner, path(parent.entryId), refundInput({ amountCents: 1 }))).status).toBe(409)
    expect(await read(owner)).toMatchObject({ total: 5, version: 6 })
  })
  it('同编号并发只入账一次、额度变化和全额后仍先查重，异内容和不同父复用拒绝', async () => {
    const owner = crypto.randomUUID(), parent = await write(owner), input = refundInput()
    const receipts = await Promise.all(Array.from({ length: 8 }, () => refund(owner, parent.entryId, input)))
    expect(new Set(receipts.map(item => item.entryId)).size).toBe(1)
    expect(await read(owner)).toMatchObject({ total: 2, version: 3 })
    await refund(owner, parent.entryId, refundInput({ amountCents: 7000 }))
    expect(await refund(owner, parent.entryId, input)).toEqual({ entryId: receipts[0].entryId, version: 4, deleted: false })
    const otherParentInput = await ordinaryEntry(owner, { amountCents: -10000, categoryCode: 'dining' })
    const otherParent = await write(owner, otherParentInput)
    for (const [target, content] of [[parent.entryId, { ...input, note: '不同内容' }], [otherParent.entryId, input]] as const) {
      const response = await ledgerRequest(owner, path(target), content)
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ error: { code: 'REQUEST_ID_REUSED' } })
    }
    await refund(owner, otherParent.entryId, refundInput())
    await refund(owner, otherParent.entryId, refundInput())
    expect(await read(owner)).toMatchObject({ total: 6, version: 7 })
    const ordinaryRequest = await ordinaryEntry(owner, { requestId: input.requestId })
    expect((await ledgerRequest(owner, '/api/ledger/entries', ordinaryRequest)).status).toBe(409)
    const reusedOrdinary = await ledgerRequest(owner, path(parent.entryId), refundInput({ requestId: otherParentInput.requestId }))
    expect(reusedOrdinary.status).toBe(409)
    expect(await reusedOrdinary.json()).toMatchObject({ error: { code: 'REQUEST_ID_REUSED' } })
  })
  it('单笔上限的正金额退款完整保存，不经浮点元运算且原支出金额不变', async () => {
    const owner = crypto.randomUUID(), parent = await write(owner, await ordinaryEntry(owner, { amountCents: -99999999999, categoryCode: 'dining' }))
    const child = await refund(owner, parent.entryId, refundInput({ amountCents: 99999999999 }))
    expect(await detail(owner, parent.entryId)).toMatchObject({ entry: { amountCents: -99999999999, status: 'full-refund' }, refunds: [{ id: child.entryId, amountCents: 99999999999 }], refundedCents: 99999999999, version: 3 })
    expect((await detail(owner, child.entryId)).entry.status).toBe('completed')
  })
  it('父资格、跨账户操作和所有非法覆盖字段拒绝；同秒及 Unicode 边界合法并继承支出分类', async () => {
    const owner = crypto.randomUUID(), other = crypto.randomUUID(), parent = await write(owner)
    expect((await ledgerRequest(other, path(parent.entryId), refundInput())).status).toBe(404)
    expect(await read(other)).toMatchObject({ total: 0, version: 0 })
    const income = await write(owner, await ordinaryEntry(owner, { direction: 'income', amountCents: 10000, categoryCode: 'salary' }))
    const child = await refund(owner, parent.entryId, refundInput({ amountCents: 1 }))
    for (const id of [income.entryId, child.entryId]) {
      const response = await ledgerRequest(owner, path(id), refundInput())
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ error: { code: 'REFUND_PARENT_INVALID' } })
    }
    for (const invalid of [
      { amountCents: 0 }, { amountCents: -1 }, { amountCents: 1.5 }, { amountCents: '1' }, { amountCents: 100000000000 },
      { note: '😀'.repeat(501) }, { occurredAt: '2026-01-02T03:04:05.001Z' }, { occurredAt: '2026-02-30T00:00:00Z' },
      { occurredAt: '2099-01-02T03:04:05Z' }, { direction: 'income' }, { owner: other }, { ownerId: other },
      { accountName: '篡改账户' }, { categoryCode: 'salary' }, { parentEntryId: parent.entryId }, { status: 'completed' },
    ]) expect((await ledgerRequest(owner, path(parent.entryId), refundInput(invalid))).status).toBe(400)
    const early = await ledgerRequest(owner, path(parent.entryId), refundInput({ occurredAt: '2026-01-02T03:04:04.000Z' }))
    expect(early.status).toBe(400)
    expect(await early.json()).toMatchObject({ error: { code: 'REFUND_TIME' } })
    const receipt = await refund(owner, parent.entryId, refundInput({ note: '\u3000' + '中😀'.repeat(250) + '\n' }))
    expect((await detail(owner, receipt.entryId)).entry).toMatchObject({ direction: 'income', parentEntryId: parent.entryId, amountCents: 3000, accountName: '招商储蓄卡', categoryCode: 'dining', status: 'completed', note: '中😀'.repeat(250) })
    expect((await ledgerRequest(other, `/api/ledger/entries/${receipt.entryId}`)).status).toBe(404)
    expect(await read(owner)).toMatchObject({ total: 4, version: 5 })
  })
  it('退款插入后版本更新故障完整回滚，父状态不变且随后能正常退款', async () => {
    const owner = crypto.randomUUID(), parent = await write(owner)
    const response = await ledgerRequest(owner, path(parent.entryId), refundInput({ note: 'ledger91-rollback' }))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: { code: 'SAVE_UNKNOWN', message: '保存结果未确认，请沿用原请求重试或刷新查看流水' } })
    expect(await read(owner)).toMatchObject({ total: 1, version: 2 })
    expect(await detail(owner, parent.entryId)).toMatchObject({ entry: { status: 'completed' }, refunds: [], version: 2 })
    await refund(owner, parent.entryId)
    expect(await read(owner)).toMatchObject({ total: 2, version: 3 })
  })
  it('父支出在后页、退款在首页仍按全部退款派生状态，关联读取不依赖当前页', async () => {
    const owner = crypto.randomUUID(), parent = await write(owner)
    await Promise.all(Array.from({ length: 30 }, async () => write(owner, await ordinaryEntry(owner, { occurredAt: '2026-02-01T00:00:00.000Z' }))))
    const child = await refund(owner, parent.entryId, refundInput({ occurredAt: '2026-03-01T00:00:00.000Z' }))
    const first = await read(owner), second = await read(owner, '?page=2')
    expect(first.items.some(item => item.id === parent.entryId)).toBe(false)
    expect(first.items[0].id).toBe(child.entryId)
    expect(second.items.find(item => item.id === parent.entryId)).toMatchObject({ status: 'partial-refund', amountCents: -10000 })
    expect(await detail(owner, child.entryId)).toMatchObject({ parentEntry: { id: parent.entryId, status: 'partial-refund' } })
    expect((await detail(owner, parent.entryId)).refunds.map(item => item.id)).toEqual([child.entryId])
  })
  it('真实 PostgREST 浏览器角色不能直调退款 RPC，服务角色也不能覆盖账户和分类', async () => {
    const owner = crypto.randomUUID(), parent = await write(owner)
    const direct = async (role: string, input: unknown, version: number | null = null) => {
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
      const payload = `${encode({ alg: 'HS256' })}.${encode({ role, exp: Math.floor(Date.now() / 1000) + 300 })}`
      const signature = createHmac('sha256', process.env.LEDGER_LOCAL_JWT_SECRET!).update(payload).digest('base64url')
      return fetch(new URL('/rpc/ledger_refund', ledgerRpc), { method: 'POST', headers: { Authorization: `Bearer ${payload}.${signature}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_owner: owner, p_parent: parent.entryId, p_input: input, p_version: version }) })
    }
    for (const role of ['anon', 'authenticated']) expect([401, 403, 404]).toContain((await direct(role, refundInput())).status)
    const forged = await direct('service_role', refundInput({ accountName: '伪造', categoryCode: 'salary' }))
    expect(forged.ok).toBe(false)
    expect(await forged.json()).toMatchObject({ message: 'INVALID_ENTRY' })
    const input = refundInput()
    const prepared = await direct('service_role', input)
    expect(prepared.status).toBe(200)
    expect((await direct('service_role', input, (await prepared.json() as { version: number }).version)).status).toBe(200)
    expect(await read(owner)).toMatchObject({ total: 2, version: 3 })
  })
})
