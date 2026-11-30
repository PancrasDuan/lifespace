import { z } from 'zod'

// Bump when an older adventure client must no longer submit writes.
export const adventureClientVersionHeader = 'X-Adventure-Client-Version'
export const legacyAdventureClientVersion = 'goal-categories-1'
export const adventureClientVersion = 'adventure-actions-1'
// Every current write uses the coordinated action gate (not the read capability marker).
export const recurringAdventureClientVersion = adventureClientVersion
// This read-only protocol must outlive write-gate upgrades: old pending pages
// parse the probe strictly and compare this exact response header value.
export const adventureReceiptModel = 'goal-categories-1'
export const planningCompatibilitySchema = z.strictObject({
  model: z.literal('goal-categories'), version: z.literal(1), receiptLookup: z.literal(true), legacyRetry: z.literal(false),
})
export const planningCompatibility = planningCompatibilitySchema.parse({
  model: 'goal-categories', version: 1, receiptLookup: true, legacyRetry: false,
})
