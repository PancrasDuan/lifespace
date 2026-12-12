import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const action = async (client, name, ...args) => (await client.query(
  `select public.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')}) result`, args,
)).rows[0].result
const input = (fields = {}) => ({ requestId: crypto.randomUUID(), ...fields })
const writeRpcPrivileges = async client => (await client.query(`select p.proname,pg_get_userbyid(p.proowner) owner,p.proacl::text acl
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
  and p.proname in ('ledger_account_create','ledger_account_update','ledger_create','ledger_refund','ledger_transfer','ledger_delete') order by p.proname`)).rows
const snapshot = async (client, owner) => (await client.query(`select jsonb_build_object(
  'revision',(select to_jsonb(r) from public.ledger_owner_revision r where owner_id=$1),
  'accounts',(select jsonb_agg(to_jsonb(a) order by id) from public.ledger_accounts a where owner_id=$1),
  'entries',(select jsonb_agg(to_jsonb(e) order by id) from public.ledger_entries e where owner_id=$1),
  'adjustments',(select jsonb_agg(to_jsonb(a) order by id) from public.ledger_balance_adjustments a where owner_id=$1)) facts`, [owner])).rows[0].facts

// Real old-signature receipts, including no-op bookkeeping and a deleted group.
// Only called by the fresh isolated runner; these rows survive the two migrations.
export async function seedLedgerBoundaryHistory(client) {
  const owner = crypto.randomUUID(), replay = []
  const settled = async (name, ...args) => {
    const result = await action(client, name, owner, ...args)
    replay.push({ name, args, result })
    return result
  }
  const a = await settled('ledger_account_create', input({ name: '  旧钱包  ', balanceCents: 5000 }))
  const b = await settled('ledger_account_create', input({ name: '旧银行卡', balanceCents: 10000 }))
  const parent = await settled('ledger_create', input({ direction: 'expense', amountCents: -1000, occurredAt: '2025-01-01T00:00:00Z', accountId: a.accountId, categoryCode: 'dining', note: '  旧原支出  ' }))
  const child = await settled('ledger_refund', parent.entryId, input({ amountCents: 300, occurredAt: '2025-01-01T00:00:00.000Z', note: '旧退款' }))
  const transfer = await settled('ledger_transfer', input({ fromAccountId: a.accountId, toAccountId: b.accountId, amountCents: 500, occurredAt: '2025-01-02T00:00:00Z' }))
  await settled('ledger_account_update', a.accountId, input({ name: '旧钱包改名', balanceCents: 4000, expectedBalanceCents: 3800 }))
  await settled('ledger_account_update', a.accountId, input({ name: '旧钱包改名' })) // no-op request record
  for (const id of [child.entryId, transfer.inEntryId]) {
    const preview = await action(client, 'ledger_delete_preview', owner, id)
    await settled('ledger_delete', id, preview.scope)
  }
  return { owner, replay, before: await snapshot(client, owner), rpcPrivileges: await writeRpcPrivileges(client) }
}

// #255 alone: test-only ordinary label needs no DB or RPC word-list change.
// A refund inherits the persisted label; no real product category is added.
export async function verifyLedgerParameterBoundary(client) {
  const owner = crypto.randomUUID()
  const a = await action(client, 'ledger_account_create', owner, input({ name: '😀'.repeat(50), balanceCents: 0 }))
  const entry = await action(client, 'ledger_create', owner, input({ direction: 'expense', amountCents: -99, occurredAt: '2025-01-01T00:00:00Z', accountId: a.accountId, categoryCode: 'synthetic_future_category', note: '😀'.repeat(500) }))
  const refund = await action(client, 'ledger_refund', owner, entry.entryId, input({ amountCents: 1, occurredAt: '2025-01-01T00:00:00Z', note: '' }))
  const detail = await action(client, 'ledger_detail', owner, refund.entryId, 1, null)
  assert.equal(detail.entry.categoryCode, 'synthetic_future_category')
  assert.equal(detail.parentEntry.categoryCode, 'synthetic_future_category')
  assert.equal(detail.parentEntry.note, '😀'.repeat(500))
  assert.equal(detail.entry.accountName, '😀'.repeat(50))
  // Test-only alternative product values within the documented technical
  // capacity; no actual option/limit changes are made to the Worker.
  const wider = await action(client, 'ledger_account_create', owner, input({ name: '😀'.repeat(51), balanceCents: -99_999_999_999 }))
  const hypothetical = await action(client, 'ledger_create', owner, input({
    direction: 'income', amountCents: 100_000_000_000, occurredAt: '2099-01-01T00:00:00Z',
    accountId: wider.accountId, categoryCode: 'synthetic_future_category', note: '😀'.repeat(501),
  }))
  const future = await action(client, 'ledger_detail', owner, hypothetical.entryId, 1, null)
  assert.equal(future.entry.occurredAt, '2099-01-01T00:00:00.000Z')
  assert.equal(future.entry.amountCents, 100_000_000_000)
  assert.equal(future.entry.note, '😀'.repeat(501))
  // The technical limits are bytes, not product codepoint policy. Exercise
  // exact multi-byte values in the isolated trusted-side fixture.
  const byteOwner = crypto.randomUUID()
  const name = '😀'.repeat(512), categoryCode = '界'.repeat(85) + 'x', note = '😀'.repeat(4096)
  const account = await action(client, 'ledger_account_create', byteOwner, input({ name, balanceCents: 0 }))
  const entryValue = { direction: 'expense', amountCents: -1, occurredAt: '2025-01-01T00:00:00Z', accountId: account.accountId, categoryCode, note }
  const boundary = await action(client, 'ledger_create', byteOwner, input(entryValue))
  const read = await action(client, 'ledger_detail', byteOwner, boundary.entryId, 1, null)
  assert.equal(read.entry.accountName, name)
  assert.equal(read.entry.categoryCode, categoryCode)
  assert.equal(read.entry.note, note)
  const byteBefore = await snapshot(client, byteOwner)
  await assert.rejects(action(client, 'ledger_account_create', byteOwner, input({ name: name + 'x', balanceCents: 0 })), /INVALID_ACCOUNT/)
  await assert.rejects(action(client, 'ledger_create', byteOwner, input({ ...entryValue, categoryCode: categoryCode + 'x' })), /INVALID_ENTRY/)
  await assert.rejects(action(client, 'ledger_create', byteOwner, input({ ...entryValue, note: note + 'x' })), /INVALID_ENTRY/)
  assert.deepEqual(await snapshot(client, byteOwner), byteBefore, '技术容量超限不得留下流水或账户、余额或版本变化')

  // Refuse an execution role different from the established approved RPC
  // owner, before any signature is removed. This uses only the disposable DB.
  const privilegesBefore = await writeRpcPrivileges(client)
  const migration = await readFile(new URL('../../db/ledger/migrations/20261202000200_ledger_action_boundary.sql', import.meta.url), 'utf8')
  await client.query('begin; set local role service_role')
  try {
    await assert.rejects(client.query(migration), /LEDGER_RPC_OWNER/)
  } finally {
    await client.query('rollback')
  }
  assert.deepEqual(await writeRpcPrivileges(client), privilegesBefore, '错误迁移执行身份不得变更原 RPC owner/ACL')
  // Also rehearse drift when the migration executor is privileged enough to
  // replace an RPC it does not own; the guard must refuse rather than reassign.
  await client.query('begin; create role ledger_owner_probe nologin; alter function public.ledger_account_create(uuid,jsonb) owner to ledger_owner_probe')
  try {
    await assert.rejects(client.query(migration), /LEDGER_RPC_OWNER/)
  } finally {
    await client.query('rollback')
  }
  assert.deepEqual(await writeRpcPrivileges(client), privilegesBefore, '原 owner 漂移时事务不得覆盖其他函数或 ACL')
  await client.query('begin; grant execute on function public.ledger_account_create(uuid,jsonb) to service_role with grant option')
  try {
    await assert.rejects(client.query(migration), /LEDGER_RPC_ACL/)
  } finally {
    await client.query('rollback')
  }
  assert.deepEqual(await writeRpcPrivileges(client), privilegesBefore, '异常 RPC ACL 漂移时事务必须回滚')
  console.log('通过：#255 合成新分类、未来产品值、Unicode 及 256/2048/16384 字节边界，错误执行身份、原 owner/ACL 漂移原样回滚')
}

async function verifyHistory(client, fixture) {
  const { owner, replay, before, rpcPrivileges } = fixture
  assert.deepEqual(await writeRpcPrivileges(client), rpcPrivileges, '迁移前后六个写 RPC 的批准 owner/ACL 必须相同')
  assert.deepEqual(await snapshot(client, owner), before, '原位迁移改写了旧流水、余额、版本或回执')
  for (const { name, args, result } of replay) {
    const prepared = await action(client, name, owner, ...args, null)
    const expected = { ...result, version: Number(before.revision.revision) }
    if (name === 'ledger_refund' || name === 'ledger_transfer') expected.deleted = true
    assert.deepEqual(prepared, expected, name + ' 旧回执不匹配')
    assert.deepEqual(await action(client, name, owner, ...args, 0), expected, '旧回执必须优先于版本冲突')
  }
  assert.deepEqual(await snapshot(client, owner), before, '旧回执重试写入了事实')
}

export async function verifyLedgerAccountTypes(client, fixture, migration) {
  for (const [drift, error] of [
    ['set local role service_role', /LEDGER_RPC_OWNER/],
    ['alter table public.ledger_accounts disable row level security', /LEDGER_RLS/],
    ['grant select on public.ledger_accounts to anon', /LEDGER_TABLE_ACL/],
    ['grant execute on function public.ledger_transfer(uuid,jsonb,bigint) to anon', /LEDGER_RPC_ACL/],
    ['grant execute on function public.ledger_account_json(public.ledger_accounts) to service_role', /LEDGER_HELPER_ACL/],
  ]) {
    await client.query('begin; ' + drift)
    try {
      await assert.rejects(client.query(migration), error)
    } finally {
      await client.query('rollback')
    }
  }
  await client.query(migration)
  const before = { ...fixture.before, accounts: fixture.before.accounts.map(row => ({ ...row, account_type: 'other' })) }
  await verifyHistory(client, { ...fixture, before })
  assert.equal((await client.query("select count(*) from public.ledger_accounts where account_type is distinct from 'other'")).rows[0].count, '0')
}

export async function verifyLedgerActionBoundary(client, fixture) {
  await verifyHistory(client, fixture)
  const { owner, before } = fixture
  // The new contracts must keep the original immutable fact triggers.
  const historicEntry = before.entries[0], historicAccount = before.accounts[0], historicAdjustment = before.adjustments[0]
  await assert.rejects(client.query('update public.ledger_entries set note=$1 where id=$2', ['合成改写', historicEntry.id]), /LEDGER_IMMUTABLE/)
  await assert.rejects(client.query('delete from public.ledger_accounts where id=$1', [historicAccount.id]), /LEDGER_IMMUTABLE/)
  await assert.rejects(client.query('delete from public.ledger_balance_adjustments where id=$1', [historicAdjustment.id]), /LEDGER_IMMUTABLE/)
  assert.deepEqual(await snapshot(client, owner), before, '历史保护失败后事实变化')

  const fresh = crypto.randomUUID()
  const open = input({ name: '合成开户', balanceCents: 10000 })
  const empty = await snapshot(client, fresh)
  const first = await action(client, 'ledger_account_create', fresh, open, null)
  assert.deepEqual(first, { version: 0, nameTaken: false })
  assert.deepEqual(await snapshot(client, fresh), empty, '首次 prepare 创建了 owner')
  const account = await action(client, 'ledger_account_create', fresh, open, first.version)
  const secondInput = input({ name: '第二账户', balanceCents: 0 })
  const secondFacts = await action(client, 'ledger_account_create', fresh, secondInput, null)
  const second = await action(client, 'ledger_account_create', fresh, secondInput, secondFacts.version)
  const entryInput = input({ direction: 'expense', amountCents: -1000, occurredAt: '2025-01-01T00:00:00Z', accountId: account.accountId, categoryCode: 'dining', note: '' })
  const prior = await snapshot(client, fresh)
  const facts = await action(client, 'ledger_create', fresh, entryInput, null)
  assert.deepEqual(await snapshot(client, fresh), prior, '普通流水 prepare 不得写入')
  assert.equal(facts.balanceCents, 10000)
  const noop = input({ name: '合成开户' })
  const noopFacts = await action(client, 'ledger_account_update', fresh, account.accountId, noop, null)
  assert.deepEqual(await snapshot(client, fresh), prior)
  const noopReceipt = await action(client, 'ledger_account_update', fresh, account.accountId, noop, noopFacts.version)
  assert.equal(noopReceipt.version, facts.version)
  assert.deepEqual(await action(client, 'ledger_account_update', fresh, account.accountId, noop, 0), noopReceipt)
  const receipt = await action(client, 'ledger_create', fresh, entryInput, facts.version)
  assert.deepEqual(await action(client, 'ledger_create', fresh, entryInput, facts.version), receipt)
  const refundInput = input({ amountCents: 100, occurredAt: '2025-01-02T00:00:00Z', note: '' })
  const beforeTransferPrepare = await snapshot(client, fresh)
  const refundFacts = await action(client, 'ledger_refund', fresh, receipt.entryId, refundInput, null)
  assert.equal(refundFacts.refundedCents, 0)
  assert.equal(refundFacts.balanceCents, 9000)
  const transferInput = input({ fromAccountId: account.accountId, toAccountId: second.accountId, amountCents: 200, occurredAt: '2025-01-02T00:00:00Z' })
  const transferFacts = await action(client, 'ledger_transfer', fresh, transferInput, null)
  assert.deepEqual(await snapshot(client, fresh), beforeTransferPrepare)
  const moved = await action(client, 'ledger_transfer', fresh, transferInput, transferFacts.version)
  const afterTransfer = await snapshot(client, fresh)
  // A standalone deletion of a normal synthetic transfer side is refused by
  // the retained deferred pair invariant, not by the Worker-side policy.
  await assert.rejects(client.query('update public.ledger_entries set deleted_at=now() where id=$1', [moved.outEntryId]), /TRANSFER_PAIR_INVALID/)
  assert.deepEqual(await snapshot(client, fresh), afterTransfer)
  await assert.rejects(action(client, 'ledger_refund', fresh, receipt.entryId, refundInput, refundFacts.version), /LEDGER_VERSION_CHANGED/)
  assert.deepEqual(await snapshot(client, fresh), afterTransfer, '过期退款写入了事实')
  const refreshed = await action(client, 'ledger_refund', fresh, receipt.entryId, refundInput, null)
  const refunded = await action(client, 'ledger_refund', fresh, receipt.entryId, refundInput, refreshed.version)
  const preview = await action(client, 'ledger_delete_preview', fresh, moved.outEntryId)
  const beforeDelete = await snapshot(client, fresh)
  const deletion = await action(client, 'ledger_delete', fresh, moved.outEntryId, preview.scope, null)
  assert.equal(deletion.balances.length, 2)
  assert.deepEqual(await snapshot(client, fresh), beforeDelete)
  const deleted = await action(client, 'ledger_delete', fresh, moved.outEntryId, preview.scope, deletion.version)
  assert.equal(deleted.deleted, true)
  const state = await snapshot(client, fresh)
  assert.equal(state.entries.filter(e => e.transfer_id === moved.transferId && e.deleted_at).length, 2)
  assert.equal(state.accounts.find(a => a.id === account.accountId).balance_cents, 9100)
  assert.equal(state.accounts.find(a => a.id === second.accountId).balance_cents, 0)
  assert.equal(state.entries.find(e => e.id === refunded.entryId).category_code, 'dining')
  // Technical safe integers are accepted exactly; values outside them and
  // arithmetic that would leave the representable range roll back entirely.
  // All values are synthetic fixtures, not expanded product policy.
  const amountOwner = crypto.randomUUID(), max = 9_007_199_254_740_991
  const commit = async (name, ...args) => {
    const prepared = await action(client, name, amountOwner, ...args, null)
    return action(client, name, amountOwner, ...args, prepared.version)
  }
  for (const [direction, sign] of [['income', 1], ['expense', -1]]) {
    const a = await commit('ledger_account_create', input({ name: direction, balanceCents: 0 }))
    const value = { direction, occurredAt: '2025-01-01T00:00:00Z', accountId: a.accountId, categoryCode: 'synthetic_future_category', note: '' }
    const e = await commit('ledger_create', input({ ...value, amountCents: sign * max }))
    const d = await action(client, 'ledger_detail', amountOwner, e.entryId, 1, null)
    assert.equal(d.entry.amountCents, sign * max)
    const amountBefore = await snapshot(client, amountOwner)
    assert.equal(amountBefore.accounts.find(row => row.id === a.accountId).balance_cents, sign * max)
    await assert.rejects(commit('ledger_account_create', input({ name: direction + '边界外', balanceCents: sign * (max + 1) })), /INVALID_ACCOUNT/)
    await assert.rejects(commit('ledger_create', input({ ...value, amountCents: sign * (max + 1) })), /INVALID_ENTRY/)
    await assert.rejects(commit('ledger_create', input({ ...value, amountCents: sign })), /BALANCE_LIMIT/)
    assert.deepEqual(await snapshot(client, amountOwner), amountBefore, '技术整数及余额越界不得写入事实')
    const corrected = await commit('ledger_account_update', a.accountId, input({ balanceCents: 0, expectedBalanceCents: sign * max }))
    const correctedState = await snapshot(client, amountOwner)
    assert.equal(correctedState.accounts.find(row => row.id === a.accountId).balance_cents, 0)
    assert.ok(correctedState.adjustments.some(row => row.account_id === a.accountId && row.before_cents === sign * max && row.after_cents === 0))
    assert.equal(corrected.version, correctedState.revision.revision)
  }
  console.log('通过：#258 原 owner/ACL、旧回执、prepare/no-op/CAS、成对删除、正负安全整数及原子超限回滚')
}
