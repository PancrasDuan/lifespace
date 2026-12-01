import { z } from 'zod'
import { activePlanningCommands, historicalName, historicalStandards, historicalPlanningCommandSchema, planningEnvelopeSchema, type ActivePlanningAction } from './adventure-planning'
import type { ActivePlanningEnvelope } from './adventure-actions'

// Five-table envelopes remain valid only for read-only historical receipt lookup.
const legacyDestination = z.union([z.literal(''), z.literal('independent'), z.uuid()])
const legacyGoalEnvelope = z.strictObject({
  requestId: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/), expectedVersion: z.number().int().nonnegative().safe(),
  command: z.union([
    z.strictObject({ type: z.literal('createGoal'), destination: legacyDestination, title: historicalName, standards: historicalStandards }),
    z.strictObject({ type: z.literal('editGoal'), id: z.uuid(), destination: legacyDestination, title: historicalName, standards: historicalStandards }),
    z.strictObject({ type: z.literal('reorderGoals'), mainlineId: z.uuid(), id: z.uuid(), direction: z.enum(['up', 'down']), targetId: z.uuid().optional() }),
  ]),
})
export const storedPlanningEnvelopeSchema = z.union([planningEnvelopeSchema.extend({ command: historicalPlanningCommandSchema }), legacyGoalEnvelope])
export type StoredPlanningEnvelope = z.infer<typeof storedPlanningEnvelopeSchema>

export function canRetryPlanningEnvelope(envelope: StoredPlanningEnvelope): envelope is ActivePlanningEnvelope {
  if (!planningEnvelopeSchema.safeParse(envelope).success || !Object.hasOwn(activePlanningCommands, envelope.command.type)) return false
  // Historical editTask shapes without all four fields remain lookup-only.
  return activePlanningCommands[envelope.command.type as ActivePlanningAction].safeParse(envelope.command).success
}
