import { z } from 'zod'
import { accountTypeSchema, balanceRule, type AccountType, ledgerEntrySchema, ledgerLimits, ledgerStoredBalanceSchema } from '../src/shared/ledger'
import type { ledgerAccountCreateInputSchema, ledgerAccountUpdateInputSchema, ledgerCreateInputSchema, ledgerRefundInputSchema, ledgerTransferInputSchema } from '../src/shared/ledger'

// Facts are read only from a trusted owner-locked RPC, never from the caller.
const version = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const accountType = accountTypeSchema.nullable()
const balanceCents = ledgerStoredBalanceSchema.nullable()
export const accountCreateFactsSchema = z.strictObject({ version, nameTaken: z.boolean() })
export const accountUpdateFactsSchema = z.strictObject({ version, accountType, balanceCents, nameTaken: z.boolean() })
export const projectFactsSchema = z.strictObject({ version, entry: z.strictObject({ parentEntryId: z.uuid().nullable(), transferId: z.uuid().nullable() }).nullable() })
export const entryFactsSchema = z.strictObject({ version, accountType, balanceCents })
export const refundFactsSchema = z.strictObject({ version, parent: ledgerEntrySchema.nullable(), accountType, balanceCents, refundedCents: version })
export const transferFactsSchema = z.strictObject({ version, fromAccountType: accountType, toAccountType: accountType, fromBalanceCents: balanceCents, toBalanceCents: balanceCents })
export const deleteFactsSchema = z.strictObject({
  version, scope: z.string().regex(/^[a-f0-9]{64}$/),
  balances: z.array(z.strictObject({ accountType: accountTypeSchema, balanceCents: ledgerStoredBalanceSchema, deltaCents: ledgerStoredBalanceSchema })).min(1),
})

type PolicyFailure = 'OVERPAYMENT' | 'POSITIVE_BALANCE' | 'NEGATIVE_BALANCE' | 'ACCOUNT_NAME_TAKEN' | 'ACCOUNT_NOT_FOUND' | 'BALANCE_CHANGED' | 'BALANCE_LIMIT'
  | 'NOT_FOUND' | 'REFUND_PARENT_INVALID' | 'REFUND_LIMIT' | 'REFUND_TIME' | 'DELETE_SCOPE_CHANGED'

// Both facts and deltas are safe JSON integers; their sum need not be. Use exact
// integer arithmetic for the decision, including a future wider product limit.
function balanceFailure(type: AccountType | null, balance: number, delta: number): PolicyFailure | undefined {
  if (!type) return 'ACCOUNT_NOT_FOUND'
  const result = BigInt(balance) + BigInt(delta)
  const limit = BigInt(ledgerLimits.amountCents)
  if (result < -limit || result > limit) return 'BALANCE_LIMIT'
  const rule = balanceRule(type)
  if (rule === 'nonnegative' && result < 0) return 'NEGATIVE_BALANCE'
  if (rule === 'nonpositive' && result > 0) return 'POSITIVE_BALANCE'
}
export function accountCreateDecision(input: z.infer<typeof ledgerAccountCreateInputSchema>, facts: z.infer<typeof accountCreateFactsSchema>): PolicyFailure | undefined {
  if (facts.nameTaken) return 'ACCOUNT_NAME_TAKEN'
  return balanceFailure(input.accountType ?? null, input.balanceCents, 0)
}
export function accountUpdateDecision(input: z.infer<typeof ledgerAccountUpdateInputSchema>, facts: z.infer<typeof accountUpdateFactsSchema>): PolicyFailure | undefined {
  if (facts.balanceCents === null) return 'ACCOUNT_NOT_FOUND'
  if (input.expectedBalanceCents !== undefined && input.expectedBalanceCents !== facts.balanceCents) return 'BALANCE_CHANGED'
  if (facts.nameTaken) return 'ACCOUNT_NAME_TAKEN'
  if (input.accountType !== undefined || input.balanceCents !== undefined)
    return balanceFailure(input.accountType ?? facts.accountType, input.balanceCents ?? facts.balanceCents, 0)
}
export function entryDecision(input: z.infer<typeof ledgerCreateInputSchema>, facts: z.infer<typeof entryFactsSchema>): PolicyFailure | undefined {
  if (facts.balanceCents === null) return 'ACCOUNT_NOT_FOUND'
  return balanceFailure(facts.accountType, facts.balanceCents, input.amountCents)
}
export function refundDecision(input: z.infer<typeof ledgerRefundInputSchema>, facts: z.infer<typeof refundFactsSchema>): PolicyFailure | undefined {
  const { parent, balanceCents, refundedCents } = facts
  if (!parent || balanceCents === null) return 'NOT_FOUND'
  if (parent.direction !== 'expense' || parent.parentEntryId !== null || parent.transferId !== null) return 'REFUND_PARENT_INVALID'
  if (Date.parse(input.occurredAt) < Date.parse(parent.occurredAt)) return 'REFUND_TIME'
  if (BigInt(input.amountCents) > -BigInt(parent.amountCents) - BigInt(refundedCents)) return 'REFUND_LIMIT'
  return balanceFailure(facts.accountType, balanceCents, input.amountCents)
}
export function transferDecision(input: z.infer<typeof ledgerTransferInputSchema>, facts: z.infer<typeof transferFactsSchema>): PolicyFailure | undefined {
  if (facts.fromBalanceCents === null || facts.toBalanceCents === null) return 'ACCOUNT_NOT_FOUND'
  const failure = balanceFailure(facts.fromAccountType, facts.fromBalanceCents, -input.amountCents)
    ?? balanceFailure(facts.toAccountType, facts.toBalanceCents, input.amountCents)
  if (failure) return failure
  if (facts.toAccountType === 'credit_card' && input.amountCents > -facts.toBalanceCents &&
      input.confirmedBalanceCents !== facts.toBalanceCents) return 'OVERPAYMENT'
}
export function deleteDecision(scope: string, facts: z.infer<typeof deleteFactsSchema>): PolicyFailure | undefined {
  if (scope !== facts.scope) return 'DELETE_SCOPE_CHANGED'
  for (const item of facts.balances) {
    const failure = balanceFailure(item.accountType, item.balanceCents, item.deltaCents)
    if (failure) return failure
  }
}
