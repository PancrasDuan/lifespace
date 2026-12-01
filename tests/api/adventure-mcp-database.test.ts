import { afterEach, describe, expect, test, vi } from 'vitest'
import { oauthFixture, oauthOther, oauthOwner } from '../support/mcp-oauth'
import { adventureClientVersion, adventureClientVersionHeader } from '../../src/shared/adventure-client-version'
import { planningPageSchema, planningReceiptSchema } from '../../src/shared/adventure-planning'
import { recurringParentDetailSchema, dateTaskListSchema, recurringListSchema } from '../../src/shared/adventure-recurring'
import { Temporal } from '@js-temporal/polyfill'

const rpcUrl = process.env.ADVENTURE_LOCAL_RPC_URL
const scopes = ['adventure:read', 'adventure:planning:write', 'adventure:completion:write']
afterEach(() => vi.unstubAllGlobals())
async function mcpResult(response: Response) {
  expect(response.status).toBe(200)
  const { result } = await response.json() as { result: { isError?: boolean; structuredContent: unknown; content: { text: string }[] } }
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent)
  return result
}

describe.skipIf(!rpcUrl)('真实 OAuth grant / MCP 与 Web REST 共用隔离 Adventure 数据库', () => {
  test('全部 13 tools、两种入口互读、原封套重放、并发、XP/周期及 owner 隔离', async () => {
    const url = new URL(rpcUrl!)
    expect(url.origin.startsWith('http://127.0.0.1:')).toBe(true)
    const f = oauthFixture(rpcUrl)
    const client = await f.client()
    const auth = await f.issue(client.clientId, scopes), other = await f.issue(client.clientId, scopes, oauthOther)
    const old = await f.issue(client.clientId, ['ledger:accounts:read', 'ledger:entries:create', 'ledger:entries:read', 'ledger:refunds:create'])
    const mcp = (name: string, args?: object, token = auth.access_token) => f.mcp(token, name, args)
    const structured = async (name: string, args?: object) => {
      const value = await mcpResult(await mcp(name, args)); expect(value.isError).toBeUndefined(); return value.structuredContent
    }
    const rest = (path: string, body?: object) => f.request('/api/adventure' + path, { method: body ? 'POST' : 'GET', headers: {
      Authorization: `Bearer ${f.browserToken(oauthOwner)}`, 'Content-Type': 'application/json', [adventureClientVersionHeader]: adventureClientVersion,
    }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const read = async (query = '') => { const response = await rest(query); expect(response.status).toBe(200); return planningPageSchema.parse(await response.json()) }
    let version = (await read()).version
    const initial = await read(), today = initial.today, yesterday = Temporal.PlainDate.from(today).subtract({ days: 1 }).toString()
    const envelope = (payload: object) => ({ requestId: crypto.randomUUID(), expectedVersion: version, ...payload })
    const write = async (name: string, payload: object) => {
      const input = envelope(payload), result = planningReceiptSchema.parse(await structured(name, input)); version = result.version; return { input, result }
    }
    const webWrite = async (path: string, payload: object) => {
      const response = await rest(path, envelope(payload)); expect(response.status).toBe(200); const result = planningReceiptSchema.parse(await response.json()); version = result.version; return result
    }
    const fault = async (name: string, input: object, code: string, token?: string) => expect(await mcpResult(await mcp(name, input, token))).toMatchObject({ isError: true, structuredContent: { error: { code } } })
    const basis = () => ({ expectedVersion: version, today })
    for (const name of ['list_adventure_goals', 'create_adventure_goal', 'complete_adventure_task']) expect((await mcp(name, {}, old.access_token)).status).toBe(403)
    const goals = await structured('list_adventure_goals')
    expect(goals).toMatchObject({ version, today, goals: initial.goals, totalGoals: initial.totalGoals })
    expect(await read()).toEqual(initial)
    const created = await write('create_adventure_goal', { title: '合成目标', standards: ['标准'], categoryLabel: '原分类' })
    const goalId = created.result.result.entityId
    expect(await (await rest('/goals/create', created.input)).json()).toEqual(created.result)
    await fault('create_adventure_goal', { ...created.input, title: '不同内容' }, 'REQUEST_ID_REUSED')
    await write('edit_adventure_goal', { id: goalId, title: 'MCP 编辑目标', standards: ['新标准'] })
    expect((await read()).goals.find(goal => goal.id === goalId)).toMatchObject({ categoryLabel: '原分类', title: 'MCP 编辑目标' })
    await webWrite('/goals/edit', { id: goalId, title: 'Web 编辑目标', standards: ['新标准'], categoryLabel: null })
    const detail = await read(`?goalId=${goalId}`)
    expect(await structured('get_adventure_goal', { goalId })).toEqual({ version, today, timeZone: 'Asia/Shanghai', goalDetail: detail.goalDetail, pageSize: 20 })
    expect(detail.goalDetail?.goal.categoryLabel).toBeNull()
    const once = await write('create_adventure_task', { title: 'MCP 一次性', description: '原说明', plannedOn: today, destination: goalId })
    const taskId = once.result.result.entityId
    await write('edit_adventure_task', { id: taskId, title: 'MCP 编辑一次性', description: '新说明', plannedOn: today, destination: '' })
    expect((await read()).tasks.find(task => task.id === taskId)).toMatchObject({ title: 'MCP 编辑一次性', description: '新说明', goalId: null })
    // Loss after DB commit is not a fresh write. The same envelope can recover via either entry.
    const native = globalThis.fetch
    let lose = true
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await native(input, init)
      if (lose && String(input).endsWith('/rpc/adventure_complete_task')) { lose = false; expect(response.ok).toBe(true); return Response.json({ malformed: true }) }
      return response
    })
    const completion = envelope({ id: taskId })
    await fault('complete_adventure_task', completion, 'ADVENTURE_UNAVAILABLE')
    const firstCompletion = planningReceiptSchema.parse(await structured('complete_adventure_task', completion))
    version = firstCompletion.version
    expect(await (await rest('/tasks/complete', completion)).json()).toEqual(firstCompletion)
    expect(firstCompletion.result).toMatchObject({ reward: { amount: 1 }, growthChange: { xpDelta: 1 } })
    expect((await read()).tasks.find(task => task.id === taskId)).toMatchObject({ completedOn: today, completionOrigin: { occurredOn: today } })
    const parentId = (await write('create_adventure_recurring_task', { title: 'MCP 周期', description: '冻结', periodType: 'week', startOn: today, requiredCount: 2, destination: goalId, today })).result.result.entityId
    const list = recurringListSchema.parse(await structured('list_adventure_recurring_tasks', { ...basis(), date: today }))
    expect(list.parents).toContainEqual(expect.objectContaining({ id: parentId, title: 'MCP 周期' }))
    expect(await (await rest('/recurring/list', { ...basis(), date: today })).json()).toEqual(list)
    const stale = envelope({ id: parentId, today: yesterday })
    await fault('record_adventure_recurring_completion', stale, 'PLANNING_DATE_CHANGED')
    expect((await read()).version).toBe(version)
    const recorded = await write('record_adventure_recurring_completion', { id: parentId, today })
    expect(recorded.result.result).toMatchObject({ reward: { amount: 1 }, source: { parentId, title: 'MCP 周期', description: '冻结', occurredOn: today } })
    await write('edit_adventure_recurring_task', { id: parentId, today, title: 'MCP 编辑周期', description: '新说明', requiredCount: 1 })
    expect(await structured('record_adventure_recurring_completion', recorded.input)).toEqual(recorded.result)
    await fault('record_adventure_recurring_completion', { ...recorded.input, id: crypto.randomUUID() }, 'REQUEST_ID_REUSED')
    await fault('record_adventure_recurring_completion', envelope({ id: parentId, today }), 'PERIOD_FULL')
    const p = recurringParentDetailSchema.parse(await structured('get_adventure_recurring_task', { ...basis(), id: parentId }))
    expect(await (await rest('/recurring/detail', { ...basis(), id: parentId })).json()).toEqual(p)
    expect(p.parent).toMatchObject({ title: 'MCP 编辑周期', effectiveChildren: 1, completedPeriods: 1, currentPeriod: { completed: 1, required: 1 } })
    const day = dateTaskListSchema.parse(await structured('list_adventure_date_tasks', { ...basis(), date: today }))
    expect(await (await rest('/date-tasks/list', { ...basis(), date: today })).json()).toEqual(day)
    expect(day.tasks).toContainEqual(expect.objectContaining({ kind: 'recurring_child', parentId, snapshot: expect.objectContaining({ title: 'MCP 周期', description: '冻结' }) }))
    expect(day.tasks).toContainEqual(expect.objectContaining({ kind: 'once', id: taskId, status: 'completed' }))
    const before = await read()
    expect(before.growth).toMatchObject({ totalXp: initial.growth.totalXp + 2, actions: initial.growth.actions + 2 })
    expect(before.goals.find(goal => goal.id === goalId)).toMatchObject({ taskCount: 1 })
    // Owner B cannot read or mutate owner A's objects, even with all Adventure scopes.
    const otherList = await mcpResult(await mcp('list_adventure_goals', {}, other.access_token))
    const otherVersion = (otherList.structuredContent as { version: number }).version
    await fault('get_adventure_goal', { goalId }, 'NOT_FOUND', other.access_token)
    await fault('get_adventure_recurring_task', { expectedVersion: otherVersion, today, id: parentId }, 'NOT_FOUND', other.access_token)
    await fault('edit_adventure_goal', { requestId: crypto.randomUUID(), expectedVersion: otherVersion, id: goalId, title: '跨账户', standards: ['标准'] }, 'NOT_FOUND', other.access_token)
    await fault('complete_adventure_task', { requestId: crypto.randomUUID(), expectedVersion: otherVersion, id: taskId }, 'NOT_FOUND', other.access_token)
    expect(await read()).toEqual(before)
    // Simultaneous Web and MCP edits using one version; only one commits.
    const [m, w] = await Promise.all([mcp('edit_adventure_goal', envelope({ id: goalId, title: '并发 MCP', standards: ['标准'] })), rest('/goals/edit', envelope({ id: goalId, title: '并发 Web', standards: ['标准'] }))])
    const outcome = await mcpResult(m)
    expect(Number(!outcome.isError) + Number(w.status === 200)).toBe(1)
    if (outcome.isError) expect(outcome.structuredContent).toMatchObject({ error: { code: 'VERSION_CONFLICT' } })
    else expect(w.status).toBe(409)
    expect((await read()).version).toBe(version + 1)
    const { grants } = await (await f.browser('/api/oauth/grants')).json() as { grants: { id: string; scopes: string[] }[] }
    const grant = grants.find(g => g.scopes.includes('adventure:completion:write'))!
    expect((await f.browser('/api/oauth/grants/revoke', { id: grant.id })).status).toBe(200)
    expect((await mcp('list_adventure_goals')).status).toBe(401)
  }, 60_000)
})
