import { adventureActions } from '../../src/shared/adventure-actions'
import { planningEnvelopeSchema, type ActivePlanningAction } from '../../src/shared/adventure-planning'

const routes = Object.entries(adventureActions)
export const adventureWriteRoute = new RegExp(`(?:${routes.map(([, action]) => action.path).join('|')})$`)
export const isAdventureWrite = (path: string) => routes.some(([, action]) => action.path === path)

// Test inputs retain the historical envelope notation for fact/receipt comparisons.
// This adapter only constructs HTTP requests; no validation or behavior is mocked.
export function actionRequest(value: unknown) {
  const { command, ...metadata } = value as { command: Record<string, unknown> }
  const { type, ...payload } = command
  if (typeof type !== 'string' || !Object.hasOwn(adventureActions, type)) return { path: '/api/adventure/commands', body: value }
  return { path: adventureActions[type as ActivePlanningAction].path, body: { ...metadata, ...payload } }
}

export function actionEnvelope(path: string, fields: Record<string, unknown>) {
  const action = routes.find(([, value]) => value.path === path)
  if (!action) throw new Error(`Not an Adventure write: ${path}`)
  const { requestId, expectedVersion, ...payload } = fields
  return planningEnvelopeSchema.parse({ requestId, expectedVersion, command: { ...payload, type: action[0] } })
}

export function browserActionEnvelope(request: { url: () => string; postDataJSON: () => unknown }) {
  return actionEnvelope(new URL(request.url()).pathname, request.postDataJSON() as Record<string, unknown>)
}
