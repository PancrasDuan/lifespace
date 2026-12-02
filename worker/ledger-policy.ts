import { z } from 'zod'
import { ledgerEntrySchema, ledgerLimits, ledgerStoredBalanceSchema } from '../src/shared/ledger'
import type { ledgerAccountUpdateInputSchema, ledgerCreateInputSchema, ledgerRefundInputSchema, ledgerTransferInputSchema } from '../src/shared/ledger'

// Facts are read only from a trusted owner-locked RPC, never from the caller.
const version = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const balanceCents = ledgerStoredBalanceSchema.nullable()
export const accountCreateFactsSchema = z.strictObject({ version, nameTaken: z.boolean() })
export const accountUpdateFactsSchema = z.strictObject({ version, balanceCents, nameTaken: z.boolean() })
export const entryFactsSchema = z.strictObject({ version, balanceCents })
export const refundFactsSchema = z.strictObject({ version, parent: ledgerEntrySchema.nullable(), balanceCents, refundedCents: version })
export const transferFactsSchema = z.strictObject({ version, fromBalanceCents: balanceCents, toBalanceCents: balanceCents })
export const deleteFactsSchema = z.strictObject({
  version, scope: z.string().regex(/^[a-f0-9]{64}$/),
  balances: z.array(z.strictObject({ balanceCents: ledgerStoredBalanceSchema, deltaCents: ledgerStoredBalanceSchema })).min(1),
})

type PolicyFailure = 'ACCOUNT_NAME_TAKEN' | 'ACCOUNT_NOT_FOUND' | 'BALANCE_CHANGED' | 'BALANCE_LIMIT'
  | 'NOT_FOUND' | 'REFUND_PARENT_INVALID' | 'REFUND_LIMIT' | 'REFUND_TIME' | 'DELETE_SCOPE_CHANGED'

// Both facts and deltas are safe JSON integers; their sum need not be. Use exact
// integer arithmetic for the decision, including a future wider product limit.
function withinBalance(balance: number, delta: number) {
  const result = BigInt(balance) + BigInt(delta)
  const limit = BigInt(ledgerLimits.amountCents)
  return result >= -limit && result <= limit
}
export function accountCreateDecision(facts: z.infer<typeof accountCreateFactsSchema>): PolicyFailure | undefined {
  if (facts.nameTaken) return 'ACCOUNT_NAME_TAKEN'
}
export function accountUpdateDecision(input: z.infer<typeof ledgerAccountUpdateInputSchema>, facts: z.infer<typeof accountUpdateFactsSchema>): PolicyFailure | undefined {
  if (facts.balanceCents === null) return 'ACCOUNT_NOT_FOUND'
  if (input.expectedBalanceCents !== undefined && input.expectedBalanceCents !== facts.balanceCents) return 'BALANCE_CHANGED'
  if (facts.nameTaken) return 'ACCOUNT_NAME_TAKEN'
}
export function entryDecision(input: z.infer<typeof ledgerCreateInputSchema>, facts: z.infer<typeof entryFactsSchema>): PolicyFailure | undefined {
  if (facts.balanceCents === null) return 'ACCOUNT_NOT_FOUND'
  if (!withinBalance(facts.balanceCents, input.amountCents)) return 'BALANCE_LIMIT'
}
export function refundDecision(input: z.infer<typeof ledgerRefundInputSchema>, facts: z.infer<typeof refundFactsSchema>): PolicyFailure | undefined {
  const { parent, balanceCents, refundedCents } = facts
  if (!parent || balanceCents === null) return 'NOT_FOUND'
  if (parent.direction !== 'expense' || parent.parentEntryId !== null || parent.transferId !== null) return 'REFUND_PARENT_INVALID'
  if (Date.parse(input.occurredAt) < Date.parse(parent.occurredAt)) return 'REFUND_TIME'
  if (BigInt(input.amountCents) > -BigInt(parent.amountCents) - BigInt(refundedCents)) return 'REFUND_LIMIT'
  if (!withinBalance(balanceCents, input.amountCents)) return 'BALANCE_LIMIT'
}
export function transferDecision(input: z.infer<typeof ledgerTransferInputSchema>, facts: z.infer<typeof transferFactsSchema>): PolicyFailure | undefined {
  if (facts.fromBalanceCents === null || facts.toBalanceCents === null) return 'ACCOUNT_NOT_FOUND'
  if (!withinBalance(facts.fromBalanceCents, -input.amountCents) || !withinBalance(facts.toBalanceCents, input.amountCents)) return 'BALANCE_LIMIT'
}
export function deleteDecision(scope: string, facts: z.infer<typeof deleteFactsSchema>): PolicyFailure | undefined {
  if (scope !== facts.scope) return 'DELETE_SCOPE_CHANGED'
  if (facts.balances.some(({ balanceCents, deltaCents }) => !withinBalance(balanceCents, deltaCents))) return 'BALANCE_LIMIT'
}
