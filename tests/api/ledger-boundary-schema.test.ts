import { expect, it } from 'vitest'
import { ledgerAccountCreateInputSchema, ledgerAccountCreateSchema, ledgerAccountUpdateSchema, ledgerCreateInputSchema, ledgerCreateSchema, ledgerStoredBalanceSchema } from '../../src/shared/ledger'

it('历史结构按 UTF-8 技术容量校验，新建仍按当前产品词表及长度', () => {
  const requestId = crypto.randomUUID(), accountId = crypto.randomUUID()
  const name = '😀'.repeat(512), categoryCode = '界'.repeat(85) + 'x', note = '😀'.repeat(4096)
  const account = { requestId, name, accountType: 'other', balanceCents: 0 }
  expect(ledgerAccountCreateInputSchema.safeParse(account).success).toBe(true)
  expect(ledgerAccountCreateInputSchema.safeParse({ ...account, name: name + 'x' }).success).toBe(false)
  expect(ledgerAccountCreateSchema.safeParse(account).success).toBe(false)
  const entry = { requestId, accountId, direction: 'expense', amountCents: -1, occurredAt: '2025-01-01T00:00:00Z', categoryCode, note }
  expect(ledgerCreateInputSchema.safeParse(entry).success).toBe(true)
  expect(ledgerCreateInputSchema.safeParse({ ...entry, categoryCode: categoryCode + 'x' }).success).toBe(false)
  expect(ledgerCreateInputSchema.safeParse({ ...entry, note: note + 'x' }).success).toBe(false)
  expect(ledgerCreateSchema.safeParse(entry).success).toBe(false)
})

it('原余额事实容许正负安全整数，但新目标余额仍由产品限额限制', () => {
  const requestId = crypto.randomUUID()
  for (const sign of [-1, 1]) {
    const max = sign * 9_007_199_254_740_991, outside = sign * 9_007_199_254_740_992
    expect(ledgerStoredBalanceSchema.safeParse(max).data).toBe(max)
    expect(ledgerStoredBalanceSchema.safeParse(outside).success).toBe(false)
    expect(ledgerAccountUpdateSchema.safeParse({ requestId, balanceCents: 0, expectedBalanceCents: max }).success).toBe(true)
    expect(ledgerAccountUpdateSchema.safeParse({ requestId, balanceCents: 0, expectedBalanceCents: outside }).success).toBe(false)
    expect(ledgerAccountUpdateSchema.safeParse({ requestId, balanceCents: sign * 99_999_999_999, expectedBalanceCents: max }).success).toBe(true)
    expect(ledgerAccountUpdateSchema.safeParse({ requestId, balanceCents: sign * 100_000_000_000, expectedBalanceCents: max }).success).toBe(false)
  }
})
