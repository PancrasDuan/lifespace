import { z } from 'zod'
import { activePlanningCommands, planningEnvelopeSchema, type ActivePlanningAction, type ActivePlanningCommand } from './adventure-planning'

const metadata = planningEnvelopeSchema.pick({ requestId: true, expectedVersion: true }).shape

function action<S extends z.ZodRawShape & { type: z.ZodType }>(path: string, rpc: string, command: z.ZodObject<S>) {
  const { type: _type, ...payload } = command.shape
  return { path: `/api/adventure/${path}`, rpc: `adventure_${rpc}`, body: z.strictObject({ ...metadata, ...payload }) }
}

// One fixed route and schema per current write. Historical command types are
// deliberately absent; they remain parseable only by the recovery contract.
export const adventureActions = {
  createGoal: action('goals/create', 'create_goal', activePlanningCommands.createGoal),
  editGoal: action('goals/edit', 'edit_goal', activePlanningCommands.editGoal),
  reorderGoals: action('goals/reorder', 'reorder_goals', activePlanningCommands.reorderGoals),
  achieveGoal: action('goals/achieve', 'achieve_goal', activePlanningCommands.achieveGoal),
  endGoal: action('goals/end', 'end_goal', activePlanningCommands.endGoal),
  createTask: action('tasks/create', 'create_task', activePlanningCommands.createTask),
  editTask: action('tasks/edit', 'edit_task', activePlanningCommands.editTask),
  completeTask: action('tasks/complete', 'complete_task', activePlanningCommands.completeTask),
  cancelTaskCompletion: action('tasks/cancel-completion', 'cancel_task_completion', activePlanningCommands.cancelTaskCompletion),
  deleteTask: action('tasks/delete', 'delete_task', activePlanningCommands.deleteTask),
  createRecurringTask: action('recurring/create', 'create_recurring_task', activePlanningCommands.createRecurringTask),
  editRecurringTask: action('recurring/edit', 'edit_recurring_task', activePlanningCommands.editRecurringTask),
  recordRecurringCompletion: action('recurring/record-completion', 'record_recurring_completion', activePlanningCommands.recordRecurringCompletion),
  cancelRecurringCompletion: action('recurring/cancel-completion', 'cancel_recurring_completion', activePlanningCommands.cancelRecurringCompletion),
  endRecurringTask: action('recurring/end', 'end_recurring_task', activePlanningCommands.endRecurringTask),
  deleteRecurringTask: action('recurring/delete', 'delete_recurring_task', activePlanningCommands.deleteRecurringTask),
} satisfies Record<ActivePlanningAction, { path: string; rpc: string; body: z.ZodType }>

export type ActionPayload<K extends ActivePlanningAction> = Omit<Extract<ActivePlanningCommand, { type: K }>, 'type'>
export type ActionBody<K extends ActivePlanningAction> = ActionPayload<K> & { requestId: string; expectedVersion: number }
export type PlanningActions = { [K in ActivePlanningAction]: (payload: ActionPayload<K>, expectedVersion?: number) => Promise<boolean> }
export type ActivePlanningEnvelope = { requestId: string; expectedVersion: number; command: ActivePlanningCommand }
