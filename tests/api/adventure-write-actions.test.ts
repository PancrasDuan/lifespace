import { afterEach, expect, it, vi } from 'vitest'
import app from '../../worker/index'
import { adventureClientVersion, adventureClientVersionHeader } from '../../src/shared/adventure-client-version'
import { planningCommandSchema } from '../../src/shared/adventure-planning'
import { syntheticDecisionBasis, fingerprint } from '../support/adventure-decision-fixtures'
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
  const family = path.startsWith('tasks/') ? 'task' : path.startsWith('recurring/') ? 'recurring' : kind !== 'createGoal' ? 'goal' : undefined
  const facts = { totalXp: 5, actions: 5, achievedGoals: 0 }
  const calls: unknown[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.pathname === '/auth/v1/user') return Response.json({ id: owner, email: 'planning@example.invalid', email_confirmed_at: '2026-10-20', is_anonymous: false })
    calls.push({ path: url.pathname, body: JSON.parse(String(init.body)) })
    if (family && url.pathname.endsWith(`adventure_${family}_decision_basis`)) return Response.json(syntheticDecisionBasis(family,{type:kind,...payload},0,today))
    return Response.json(receipt)
  })
  const post = (body: unknown, version: string = adventureClientVersion) => app.request(`/api/adventure/${path}`, {
    method: 'POST', headers: { ...headers, [adventureClientVersionHeader]: version }, body: JSON.stringify(body),
  }, env)
  const { type: _type, ...normalized } = planningCommandSchema.parse({ type: kind, ...payload })
  const result = await post({ ...basis, ...payload })
  expect(result.status).toBe(200)
  expect(await result.json()).toEqual(receipt)
  const metadata = { p_owner: owner, p_request_id: basis.requestId, p_expected_version: 0 }
  if (family) {
    expect(calls[0]).toMatchObject({ path: `/rest/v1/rpc/adventure_${family}_decision_basis`, body: { ...metadata, p_command: { type: kind, ...normalized } } })
    expect(calls[1]).toMatchObject({ path: `/rest/v1/rpc/adventure_${rpc}`, body: { ...metadata,p_payload:normalized,p_fingerprint:fingerprint } })
    const changesGrowth=family==='task'||kind==='achieveGoal'||kind==='recordRecurringCompletion'||kind==='cancelRecurringCompletion'
    if (changesGrowth) {
      const delta=kind==='completeTask'||kind==='recordRecurringCompletion'||kind==='achieveGoal'?1:kind==='cancelTaskCompletion'||kind==='cancelRecurringCompletion'?-1:0
      expect(calls[1]).toMatchObject({body:{p_growth:{today,change:{xpDelta:delta,before:facts,after:{totalXp:facts.totalXp+delta}},message:expect.any(String)}}})
    }
    if (family==='recurring') expect(calls[1]).toMatchObject({body:{p_counter:{completed:expect.any(Number),satisfied:expect.any(Boolean),delta:expect.any(Number)}}})
    if (kind==='achieveGoal') expect(calls[1]).toMatchObject({body:{p_reward:{amount:1,calculation:{actionIds:[],count:0,fallback:true,coefficient:1}}}})
  } else expect(calls).toEqual([{ path: `/rest/v1/rpc/adventure_${rpc}`, body: { ...metadata, p_payload: normalized } }])
  for (const extra of [{ type: kind }, { command: { type: kind } }, { owner }, { xp: 0 }]) {
    expect((await post({ ...basis, ...payload, ...extra })).status).toBe(400)
  }
  expect((await post({ ...basis, ...payload }, 'recurring-1')).status).toBe(503)
  expect(calls).toHaveLength(family ? 2 : 1)
})
