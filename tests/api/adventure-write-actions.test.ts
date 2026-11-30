import { afterEach, expect, it, vi } from 'vitest'
import app from '../../worker/index'
import { adventureClientVersion, adventureClientVersionHeader } from '../../src/shared/adventure-client-version'
import { planningCommandSchema } from '../../src/shared/adventure-planning'
import { authEnv } from '../support/auth-kv'

const owner = '00000000-0000-4000-8000-000000000054'
const id = '00000000-0000-4000-8000-000000000055'
const today = '2026-11-30'
const env = authEnv('planning@example.invalid', { SUPABASE_URL: 'https://planning-test.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_planning-test-only', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_planning-test-only' })
const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const headers = { Authorization: `Bearer ${encode({ alg: 'HS256' })}.${encode({ sub: owner, session_id: owner, exp: 4102444800 })}.signature`, 'Content-Type': 'application/json', [adventureClientVersionHeader]: adventureClientVersion }
const receipt = { version: 1, result: { entityId: id, message: '已保存' } }
const basis = { requestId: 'action-contract-01', expectedVersion: 0 }
const once = { title: ' 行动 ', description: '说明', plannedOn: today, destination: '' }
const goal = { title: ' 阅读 ', standards: ['读完', ' '], categoryLabel: null }
const parent = { title: '周期', description: '', periodType: 'week', startOn: today, requiredCount: 3, destination: '', today }
const cases = [
  ['goals/create', 'create_goal', 'createGoal', goal],
  ['goals/edit', 'edit_goal', 'editGoal', { ...goal, id }],
  ['goals/reorder', 'reorder_goals', 'reorderGoals', { id, direction: 'up' }],
  ['goals/achieve', 'achieve_goal', 'achieveGoal', { id }],
  ['goals/end', 'end_goal', 'endGoal', { id }],
  ['tasks/create', 'create_task', 'createTask', once],
  ['tasks/edit', 'edit_task', 'editTask', { ...once, id }],
  ['tasks/complete', 'complete_task', 'completeTask', { id }],
  ['tasks/cancel-completion', 'cancel_task_completion', 'cancelTaskCompletion', { completionId: id }],
  ['tasks/delete', 'delete_task', 'deleteTask', { id }],
  ['recurring/create', 'create_recurring_task', 'createRecurringTask', parent],
  ['recurring/edit', 'edit_recurring_task', 'editRecurringTask', { id, title: '周期', description: '', requiredCount: 4, today }],
  ['recurring/record-completion', 'record_recurring_completion', 'recordRecurringCompletion', { id, today }],
  ['recurring/cancel-completion', 'cancel_recurring_completion', 'cancelRecurringCompletion', { completionId: id, today }],
  ['recurring/end', 'end_recurring_task', 'endRecurringTask', { id, today }],
  ['recurring/delete', 'delete_recurring_task', 'deleteRecurringTask', { id, today }],
] as const

afterEach(() => vi.unstubAllGlobals())

it.each(cases)('%s is a fixed single-action RPC with the original normalized payload', async (path, rpc, kind, payload) => {
  const calls: unknown[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.pathname === '/auth/v1/user') return Response.json({ id: owner, email: 'planning@example.invalid', email_confirmed_at: '2026-10-20', is_anonymous: false })
    calls.push({ path: url.pathname, body: JSON.parse(String(init.body)) })
    return Response.json(receipt)
  })
  const post = (body: unknown, version: string = adventureClientVersion) => app.request(`/api/adventure/${path}`, {
    method: 'POST', headers: { ...headers, [adventureClientVersionHeader]: version }, body: JSON.stringify(body),
  }, env)
  const { type: _type, ...normalized } = planningCommandSchema.parse({ type: kind, ...payload })
  const result = await post({ ...basis, ...payload })
  expect(result.status).toBe(200)
  expect(await result.json()).toEqual(receipt)
  expect(calls).toEqual([{ path: `/rest/v1/rpc/adventure_${rpc}`, body: { p_owner: owner, p_request_id: basis.requestId, p_expected_version: 0, p_payload: normalized } }])
  for (const extra of [{ type: kind }, { command: { type: kind } }, { owner }, { xp: 0 }]) {
    expect((await post({ ...basis, ...payload, ...extra })).status).toBe(400)
  }
  expect((await post({ ...basis, ...payload }, 'recurring-1')).status).toBe(503)
  expect(calls).toHaveLength(1)
})
