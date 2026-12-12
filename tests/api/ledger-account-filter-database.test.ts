import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ledgerAccountReceiptSchema, ledgerPageSchema, ledgerReceiptSchema, ledgerTransferReceiptSchema } from '../../src/shared/ledger'
import { installLedgerDatabase, ledgerRequest, ledgerRpc, ordinaryEntry } from '../support/ledger-database'

describe.skipIf(!ledgerRpc)('账户筛选：Worker 与隔离数据库', () => {
  let restore: () => void
  beforeEach(() => { restore = installLedgerDatabase() })
  afterEach(() => restore())
  it('按账户和日期在分页前筛选，保留退款及对应转账侧，并隔离所有者', async () => {
    const owner = crypto.randomUUID(), other = crypto.randomUUID()
    const account = async (who: string, name: string) => ledgerAccountReceiptSchema.parse(await (await ledgerRequest(who, '/api/ledger/accounts', { requestId: crypto.randomUUID(), name, accountType: 'other', balanceCents: 0 })).json()).accountId
    const a = await account(owner, '银行卡'), b = await account(owner, '饭卡'), foreign = await account(other, '其他')
    const parent = ledgerReceiptSchema.parse(await (await ledgerRequest(owner, '/api/ledger/entries', await ordinaryEntry(owner, { accountId: a, amountCents: -10000 }))).json())
    const refund = ledgerReceiptSchema.parse(await (await ledgerRequest(owner, `/api/ledger/entries/${parent.entryId}/refunds`, { requestId: crypto.randomUUID(), amountCents: 1000, occurredAt: '2026-01-02T03:04:05Z', note: '' })).json())
    const transfer = ledgerTransferReceiptSchema.parse(await (await ledgerRequest(owner, '/api/ledger/transfers', { requestId: crypto.randomUUID(), fromAccountId: a, toAccountId: b, amountCents: 1000, occurredAt: '2026-01-02T03:04:05Z', note: '' })).json())
    for (let i = 0; i < 31; i++) expect((await ledgerRequest(owner, '/api/ledger/entries', await ordinaryEntry(owner, { accountId: b, note: `饭卡${i}` }))).status).toBe(200)
    await ledgerRequest(owner, '/api/ledger/entries', await ordinaryEntry(owner, { accountId: a, occurredAt: '2025-01-02T03:04:05Z' }))
    const read = async (query: string) => {
      const response = await ledgerRequest(owner, `/api/ledger/entries?${query}`)
      expect(response.status).toBe(200)
      return ledgerPageSchema.parse(await response.json())
    }
    const date = 'startDate=2026-01-02&endDate=2026-01-02'
    const first = await read(`accountId=${a}&${date}`)
    expect(first.total).toBe(3)
    expect(first.items.map(item => item.id).sort()).toEqual([parent.entryId, refund.entryId, transfer.outEntryId].sort())
    const page1 = await read(`accountId=${b}&${date}`)
    const page2 = await read(`accountId=${b}&${date}&page=2&version=${page1.version}`)
    expect([page1.total, page1.items.length, page2.items.length]).toEqual([32, 30, 2])
    expect([...page1.items, ...page2.items].map(item => item.id)).toContain(transfer.inEntryId)
    expect(new Set([...page1.items, ...page2.items].map(item => item.id)).size).toBe(32)
    expect((await read(`accountId=${foreign}`)).total).toBe(0)
    expect((await read(date)).total).toBe(35)
    for (const query of ['accountId=', 'accountId=bad', `accountId=${a}&accountId=${b}`]) expect((await ledgerRequest(owner, `/api/ledger/entries?${query}`)).status).toBe(400)
    await ledgerRequest(owner, '/api/ledger/entries', await ordinaryEntry(owner, { accountId: a }))
    expect((await ledgerRequest(owner, `/api/ledger/entries?accountId=${b}&version=${page1.version}`)).status).toBe(409)
  })
  it('项目跟随父流水，调整归属不动余额，旧创建请求不能覆盖新项目', async () => {
    const owner = crypto.randomUUID(), other = crypto.randomUUID()
    const path = '/api/ledger/entries'
    const input = await ordinaryEntry(owner, { project: '  出行  ', amountCents: -10000 })
    const parent = ledgerReceiptSchema.parse(await (await ledgerRequest(owner, path, input)).json())
    const child = ledgerReceiptSchema.parse(await (await ledgerRequest(owner, path + '/' + parent.entryId + '/refunds',
      { requestId: crypto.randomUUID(), amountCents: 3000, occurredAt: '2026-02-01T00:00:00Z', note: '' })).json())
    const patch = (id: string, project: string, version: number, who = owner) =>
      ledgerRequest(who, path + '/' + id + '/project', { project, version }, 'PATCH')
    const names = async (who = owner) => (await ledgerRequest(who, '/api/ledger/projects')).json()
    const accounts = async () => (await ledgerRequest(owner, '/api/ledger/accounts')).json()
    const before = await accounts()
    expect(await names()).toEqual({ projects: ['出行'], version: child.version })
    expect(await names(other)).toMatchObject({ projects: [] })
    expect((await patch(parent.entryId, '越权', 0, other)).ok).toBe(false)
    expect((await patch(child.entryId, '退款', child.version)).ok).toBe(false)
    const changed = ledgerReceiptSchema.parse(await (await patch(parent.entryId, '  春游  ', child.version)).json())
    expect(changed.version).toBe(child.version + 1)
    expect((await patch(parent.entryId, '过期', child.version)).status).toBe(409)
    expect(await accounts()).toMatchObject({ version: changed.version, accounts: (before as { accounts: unknown[] }).accounts })
    expect((await ledgerRequest(owner, path, input)).status).toBe(200)
    expect((await ledgerRequest(owner, path, { ...input, project: '春游' })).status).toBe(409)
    expect(await names()).toEqual({ projects: ['春游'], version: changed.version })
    const filter = path + '?project=' + encodeURIComponent('春游')
    expect(await (await ledgerRequest(owner, filter)).json()).toMatchObject({
      total: 2, netCents: 7000, items: [{ project: '春游' }, { project: '春游' }],
    })
    expect(await (await ledgerRequest(other, filter)).json()).toMatchObject({ total: 0, netCents: 0 })
    expect(await (await ledgerRequest(owner, filter + '&startDate=2026-02-01&endDate=2026-02-01')).json())
      .toMatchObject({ total: 1, netCents: -3000 })
    expect((await patch(parent.entryId, '  ', changed.version)).status).toBe(200)
    expect(await names()).toMatchObject({ projects: [] })
    expect(await (await ledgerRequest(owner, filter)).json()).toMatchObject({ total: 0, netCents: 0 })
  })
  it('项目净支出覆盖全部页，支持组合筛选、收入抵扣及删除最后一笔', async () => {
    const owner = crypto.randomUUID(), path = '/api/ledger/entries', project = '夏天 & 山野+'
    const first = await ordinaryEntry(owner, { project, amountCents: -101 })
    for (let i = 0; i < 31; i++) {
      expect((await ledgerRequest(owner, path, { ...first, requestId: crypto.randomUUID() })).status).toBe(200)
    }
    const second = ledgerAccountReceiptSchema.parse(await (await ledgerRequest(owner, '/api/ledger/accounts',
      { name: '钱包', requestId: crypto.randomUUID(), accountType: 'other', balanceCents: 0 })).json())
    await ledgerRequest(owner, path, await ordinaryEntry(owner, { accountId: second.accountId, direction: 'income', amountCents: 500, project }))
    const filter = path + '?project=' + encodeURIComponent(project)
    expect(await (await ledgerRequest(owner, filter)).json()).toMatchObject({ total: 32, netCents: 2631 })
    const page = ledgerPageSchema.parse(await (await ledgerRequest(owner, filter + '&page=2&accountId=' + first.accountId)).json())
    expect(page).toMatchObject({ total: 31, netCents: 3131 })
    expect(page.items).toHaveLength(1)
    const unique = ledgerReceiptSchema.parse(await (await ledgerRequest(owner, path, await ordinaryEntry(owner, { project: '独立' }))).json())
    const entry = path + '/' + unique.entryId
    const { scope } = await (await ledgerRequest(owner, entry + '/delete-preview')).json() as { scope: string }
    expect((await ledgerRequest(owner, entry + '/delete', { scope })).status).toBe(200)
    expect(await (await ledgerRequest(owner, '/api/ledger/projects')).json()).toMatchObject({ projects: [project] })
  })
})
