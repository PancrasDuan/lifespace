import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { rawGoal,rawTask,rawParent,rawChild,syntheticDecisionBasis } from '../support/adventure-decision-fixtures'
import { oauthFixture, oauthOther, oauthOwner } from '../support/mcp-oauth'
import { mcpScopes } from '../../src/shared/mcp-oauth'
import { adventureClientVersion, adventureClientVersionHeader } from '../../src/shared/adventure-client-version'
import { workspace, parent, children, uuid, today } from '../browser/adventure-recurring-fixture'

const meta = { requestId: 'test-mcp-249', expectedVersion: workspace.version }
const goal = workspace.goals[0], task = workspace.tasks[0]
const rawWorkspace={...workspace,goals:workspace.goals.map((g,i)=>rawGoal(g,i,workspace.goals.length)),tasks:workspace.tasks.map(t=>rawTask(t,today))}
const goalResult = { ...rawWorkspace, goalDetail: { goal:rawGoal(goal,0,workspace.goals.length), tasks: [rawTask(task,today)], taskPage: 1, totalTasks: 1, relatedTasks: [], totalRelatedTasks: 0 } }
// The fixture describes one pending task in the first goal and empty remaining goals.
const allowed = { allowed: true }
const expectedGoals = workspace.goals.map((g, index) => ({
  ...g, capabilities: {
    createTask: allowed, edit: allowed, reorder: allowed,
    moveUp: { allowed: index > 0 }, moveDown: { allowed: index < 2 },
    achieve: index === 0 ? { allowed: false, reason: '请先处理未完成任务' } : allowed,
    end: index === 0 ? { allowed: false, reason: '请先删除未完成任务，或在编辑任务中移到其他进行中目标／独立任务' } : allowed,
  },
}))
const expectedGoalDetail = {
  ...goalResult.goalDetail, goal: expectedGoals[0],
  tasks: [{ ...task, capabilities: {
    edit: allowed, complete: allowed, delete: allowed,
    cancel: { allowed: false, reason: '任务尚未完成' },
    reschedule: { allowed: false, reason: '请在编辑任务中修改日期' },
    migrate: { allowed: false, reason: '请在编辑任务中修改归属' },
    end: { allowed: false, reason: '请在编辑任务中删除未完成任务' },
  } }],
}
const basis = { today, expectedVersion: workspace.version }
const dates = { ...basis, date: today }
const dateResult = { ...dates, version: workspace.version, timeZone: 'Asia/Shanghai', scope: 'all', search: '', page: 1, pageSize: 10, total: 2,
  tasks: [{ ...rawTask(task,today), kind: 'once' }, rawChild(children[0],parent)], progress: { completed: 1, total: 2, ratio: .5 } }
const recurringResult = { ...dateResult, tasks: undefined, progress: undefined, parents: [rawParent(parent)], total: 1 }
const detailResult = { version: workspace.version, today, timeZone: 'Asia/Shanghai', parent:rawParent(parent) }
const receipt = { version: 21, result: { entityId: uuid(100), message: '已保存' } }
const cases = [
  ['list_adventure_goals', 'adventure:read', 'adventure_workspace_read', {}, '/api/adventure', []],
  ['get_adventure_goal', 'adventure:read', 'adventure_workspace_read', { goalId: goal.id }, `/api/adventure?goalId=${goal.id}`, ['goalId']],
  ['list_adventure_date_tasks', 'adventure:read', 'adventure_date_task_list', dates, '/api/adventure/date-tasks/list', ['expectedVersion', 'today', 'date']],
  ['list_adventure_recurring_tasks', 'adventure:read', 'adventure_recurring_list', dates, '/api/adventure/recurring/list', ['expectedVersion', 'today', 'date']],
  ['get_adventure_recurring_task', 'adventure:read', 'adventure_recurring_detail', { ...basis, id: parent.id }, '/api/adventure/recurring/detail', ['expectedVersion', 'today', 'id']],
  ['create_adventure_goal', 'adventure:planning:write', 'adventure_create_goal', { ...meta, title: ' 新目标 ', standards: [' 完成标准 ', ' '] }, '/api/adventure/goals/create', ['requestId', 'expectedVersion', 'title', 'standards']],
  ['edit_adventure_goal', 'adventure:planning:write', 'adventure_edit_goal', { ...meta, id: goal.id, title: '编辑目标', standards: goal.standards, categoryLabel: null }, '/api/adventure/goals/edit', ['requestId', 'expectedVersion', 'id', 'title', 'standards']],
  ['create_adventure_task', 'adventure:planning:write', 'adventure_create_task', { ...meta, title: '新行动', description: '', plannedOn: today, destination: '' }, '/api/adventure/tasks/create', ['requestId', 'expectedVersion', 'title', 'description', 'plannedOn', 'destination']],
  ['edit_adventure_task', 'adventure:planning:write', 'adventure_edit_task', { ...meta, id: task.id, title: task.title, description: task.description, plannedOn: today, destination: goal.id }, '/api/adventure/tasks/edit', ['requestId', 'expectedVersion', 'id', 'title', 'description', 'plannedOn', 'destination']],
  ['complete_adventure_task', 'adventure:completion:write', 'adventure_complete_task', { ...meta, id: task.id }, '/api/adventure/tasks/complete', ['requestId', 'expectedVersion', 'id']],
  ['create_adventure_recurring_task', 'adventure:planning:write', 'adventure_create_recurring_task', { ...meta, today, title: '周期', description: '', periodType: 'week', startOn: today, requiredCount: 3, destination: goal.id }, '/api/adventure/recurring/create', ['requestId', 'expectedVersion', 'today', 'title', 'description', 'periodType', 'startOn', 'requiredCount', 'destination']],
  ['edit_adventure_recurring_task', 'adventure:planning:write', 'adventure_edit_recurring_task', { ...meta, today, id: parent.id, title: '编辑周期', description: '', requiredCount: 4 }, '/api/adventure/recurring/edit', ['requestId', 'expectedVersion', 'today', 'id', 'title', 'description', 'requiredCount']],
  ['record_adventure_recurring_completion', 'adventure:completion:write', 'adventure_record_recurring_completion', { ...meta, today, id: parent.id }, '/api/adventure/recurring/record-completion', ['requestId', 'expectedVersion', 'today', 'id']],
] as const
let fixture: ReturnType<typeof oauthFixture>, token: string
let calls: { name: string; input: Record<string, unknown> }[]
let upstreamFault: (() => Response) | undefined
beforeEach(async () => {
  fixture = oauthFixture()
  token = (await fixture.issue((await fixture.client()).clientId)).access_token
  const original = globalThis.fetch
  calls = []; upstreamFault = undefined
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const match = String(input).match(/\/rpc\/(adventure_\w+)$/)
    if (!match) return original(input, init)
    const name = match[1], parameters = JSON.parse(String(init?.body))
    calls.push({ name, input: parameters })
    if (upstreamFault) return upstreamFault()
    switch (name) {
      case 'adventure_goal_decision_basis':return Response.json(syntheticDecisionBasis('goal',parameters.p_command,parameters.p_expected_version,today))
      case 'adventure_task_decision_basis':return Response.json(syntheticDecisionBasis('task',parameters.p_command,parameters.p_expected_version,today))
      case 'adventure_recurring_decision_basis':return Response.json(syntheticDecisionBasis('recurring',parameters.p_command,parameters.p_expected_version,today))
      case 'adventure_workspace_read': return Response.json(parameters.p_goal_id ? goalResult : rawWorkspace)
      case 'adventure_date_task_list': return Response.json(dateResult)
      case 'adventure_recurring_list': return Response.json(recurringResult)
      case 'adventure_recurring_detail': return Response.json(detailResult)
      default: return Response.json(receipt)
    }
  }))
})
afterEach(() => vi.unstubAllGlobals())
async function result(response: Response) {
  expect(response.status).toBe(200)
  const data = await response.json() as { result: { isError?: boolean; structuredContent: unknown; content: { text: string }[] } }
  expect(JSON.parse(data.result.content[0].text)).toEqual(data.result.structuredContent)
  return data.result
}

test('工具发现精确 13 个 Adventure 与原 5 个账单，输入 schema 固定、未知动作不可调用', async () => {
  const body = await (await fixture.mcp(token)).json() as { result: { tools: { name: string; description: string; inputSchema: { required?: string[]; additionalProperties: boolean }; annotations: { readOnlyHint: boolean; idempotentHint?: boolean } }[] } }
  expect(body.result.tools).toHaveLength(18)
  const tools = body.result.tools.slice(5)
  expect(tools.map(tool => tool.name)).toEqual(cases.map(([name]) => name))
  for (const [name, scope, , , , required] of cases) {
    const tool = tools.find(tool => tool.name === name)!
    expect(tool.inputSchema.additionalProperties).toBe(false)
    expect([...(tool.inputSchema.required ?? [])].sort()).toEqual([...required].sort())
    expect(tool.annotations.readOnlyHint).toBe(scope === 'adventure:read')
    if (scope !== 'adventure:read') for (const instruction of ['明确确认', '同一授权账户', '原 requestId', '不得换号']) expect(tool.description).toContain(instruction)
  }
  expect(tools.find(tool => tool.name === 'complete_adventure_task')!.description).toContain('跨日后结果未知')
  expect(tools.find(tool => tool.name === 'complete_adventure_task')!.annotations.idempotentHint).toBe(false)
  expect(tools.find(tool => tool.name === 'record_adventure_recurring_completion')!.annotations.idempotentHint).toBe(true)
  expect(tools.find(tool => tool.name === 'edit_adventure_goal')!.description).toContain('省略保留原分类')
  for (const name of ['adventure_commands', 'delete_adventure_task', 'achieve_adventure_goal', 'end_adventure_goal', 'cancel_adventure_completion', 'list_adventure_growth', 'adventure_receipt_lookup', 'toString']) {
    expect(await (await fixture.mcp(token, name)).json()).toMatchObject({ error: { code: -32602 } })
  }
  expect(calls).toHaveLength(0)
})

test.each(cases)('%s：同 REST 的固定 RPC、规范化内容和 owner', async (name, scope, rpc, args, path) => {
  const mcp = await result(await fixture.mcp(token, name, args))
  expect(mcp.isError).toBeUndefined()
  const response = await fixture.request(path, { method: path.includes('/api/adventure/') ? 'POST' : 'GET', headers: {
    Authorization: `Bearer ${fixture.browserToken()}`, 'Content-Type': 'application/json', [adventureClientVersionHeader]: adventureClientVersion,
  }, ...(path.includes('/api/adventure/') ? { body: JSON.stringify(args) } : {}) })
  expect(response.status).toBe(200)
  const rest = await response.json()
  const growthWrite = scope!=='adventure:read'&&rpc!=='adventure_create_goal'
  const count = growthWrite ? 2 : 1
  expect(calls).toHaveLength(count * 2)
  expect(calls.slice(0, count)).toEqual(calls.slice(count))
  expect(calls[count - 1]).toMatchObject({ name: rpc, input: { p_owner: oauthOwner } })
  if (growthWrite) expect(calls[0]).toMatchObject({ name: rpc.includes('recurring') ? 'adventure_recurring_decision_basis' : rpc==='adventure_edit_goal'?'adventure_goal_decision_basis':'adventure_task_decision_basis', input: { p_owner: oauthOwner, p_expected_version: meta.expectedVersion } })
  if (name === 'list_adventure_goals') {
    expect(rest).toMatchObject({ goals: expectedGoals })
    expect(mcp.structuredContent).toEqual({ version: workspace.version, today, timeZone: 'Asia/Shanghai', page: 1, pageSize: 20, includeTerminal: false, totalGoals: workspace.totalGoals, goals: expectedGoals })
  } else if (name === 'get_adventure_goal') {
    expect(rest).toMatchObject({ goalDetail: expectedGoalDetail })
    expect(mcp.structuredContent).toEqual({ version: workspace.version, today, timeZone: 'Asia/Shanghai', pageSize: 20, goalDetail: expectedGoalDetail })
  }
  else expect(mcp.structuredContent).toEqual(rest)
  if (scope !== 'adventure:read') expect(calls[count - 1].input).toMatchObject({ p_request_id: meta.requestId, p_expected_version: meta.expectedVersion })
})

test.each(cases)('%s：逐工具严格校验，不能选择 owner、RPC、type 或其他动作', async (name, _scope, _rpc, args, _path, required) => {
  for (const key of ['owner', 'p_owner', 'rpc', 'type', 'xp', 'unknown']) {
    expect((await result(await fixture.mcp(token, name, { ...args, [key]: 'forbidden' }))).isError).toBe(true)
  }
  for (const field of required) {
    const missing: Record<string, unknown> = { ...args }; delete missing[field]
    expect((await result(await fixture.mcp(token, name, missing))).isError).toBe(true)
  }
  expect(calls).toHaveLength(0)
})

test('三个新增权限独立；旧四项授权及新 scope 不隐式互相增权', async () => {
  const client = await fixture.client()
  for (const allowed of [mcpScopes.slice(0, 4), ['adventure:read'], ['adventure:planning:write'], ['adventure:completion:write']] as const) {
    const access = (await fixture.issue(client.clientId, allowed)).access_token
    for (const [name, required, , args] of cases) {
      const res = await fixture.mcp(access, name, args)
      if ((allowed as readonly string[]).includes(required)) expect((await result(res)).isError).toBeUndefined()
      else {
        expect(res.status).toBe(403)
        expect(res.headers.get('WWW-Authenticate')).toContain(`error="insufficient_scope", scope="${required}"`)
      }
    }
  }
  const other = await fixture.issue(client.clientId, ['adventure:read'], oauthOther)
  await fixture.mcp(other.access_token, 'list_adventure_goals')
  expect(calls.at(-1)?.input.p_owner).toBe(oauthOther)
  expect((await fixture.request('/api/adventure', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401)
})

test('保留错误体/业务 code；写未知结果提示不得换号', async () => {
  upstreamFault = () => Response.json({ message: 'VERSION_CONFLICT' }, { status: 400 })
  for (const [name, , , args] of cases) expect(await result(await fixture.mcp(token, name, args))).toMatchObject({ isError: true, structuredContent: { error: { code: 'VERSION_CONFLICT', message: '数据已更新，请重新读取后确认操作' } } })
  upstreamFault = () => Response.json({ result: 'invalid' })
  expect(await result(await fixture.mcp(token, 'complete_adventure_task', { ...meta, id: task.id }))).toMatchObject({ isError: true, structuredContent: { error: { code: 'ADVENTURE_UNAVAILABLE', message: expect.stringContaining('不得更换编号') } } })
})

test('完整 MCP 封套 16 KiB 上限，不改变 32 KiB REST 写限制', async () => {
  const input = { ...meta, title: '大目标', standards: Array.from({ length: 5 }, () => 'a'.repeat(4000)) }
  expect((await fixture.mcp(token, 'create_adventure_goal', input)).status).toBe(400)
  expect(calls).toHaveLength(0)
  const response = await fixture.request('/api/adventure/goals/create', { method: 'POST', headers: { Authorization: `Bearer ${fixture.browserToken()}`, 'Content-Type': 'application/json', [adventureClientVersionHeader]: adventureClientVersion }, body: JSON.stringify(input) })
  expect(response.status).toBe(200)
  expect(calls).toHaveLength(1)
  expect((await fixture.mcp(token, 'create_adventure_goal', { ...input, standards: ['界'.repeat(4000)] })).status).toBe(200)
  expect(calls).toHaveLength(2)
})

test('目标读不做 REST query 字符串强制转换，写版本、日期、计数与完整编辑字段同 Zod 约束', async () => {
  for (const [name, args] of [
    ['list_adventure_goals', { page: '1' }],
    ['list_adventure_goals', { includeTerminal: 'true' }],
    ['get_adventure_goal', { goalId: 'invalid' }],
    ['list_adventure_date_tasks', { ...dates, date: '2026-02-30' }],
    ['list_adventure_recurring_tasks', { ...dates, scope: 'all-time' }],
    ['create_adventure_goal', { ...meta, title: '目标', standards: ['  '] }],
    ['edit_adventure_goal', { ...meta, id: goal.id, title: '', standards: ['完成'] }],
    ['complete_adventure_task', { ...meta, expectedVersion: -1, id: task.id }],
    ['create_adventure_recurring_task', { ...meta, today, title: '周期', description: '', periodType: 'week', startOn: today, requiredCount: 0, destination: '' }],
    ['edit_adventure_recurring_task', { ...meta, today, id: parent.id, title: '周期', description: '', requiredCount: 0 }],
  ] as const) expect((await result(await fixture.mcp(token, name, args))).isError).toBe(true)
  expect(calls).toHaveLength(0)
  const discovery = await (await fixture.mcp(token)).json() as { result: { tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[] } }
  for (const name of ['create_adventure_recurring_task', 'edit_adventure_recurring_task']) expect(discovery.result.tools.find(tool => tool.name === name)?.inputSchema.properties.requiredCount).toMatchObject({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
})

test('MCP 请求封套精确字节边界：16384 接收，16385 拒绝且不调用 RPC', async () => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 'limit', method: 'tools/call', params: { name: 'create_adventure_goal', arguments: { ...meta, title: '目标', standards: ['界'.repeat(4000)] } } })
  const padded = body + ' '.repeat(16384 - new TextEncoder().encode(body).length)
  const send = (raw: string) => fixture.request('/api/agent/mcp', { method: 'POST', body: raw, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' } })
  expect((await result(await send(padded))).isError).toBeUndefined()
  expect((await send(padded + ' ')).status).toBe(400)
  expect(calls).toHaveLength(1)
})
