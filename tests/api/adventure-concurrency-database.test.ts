import { afterEach, describe, expect, test, vi } from 'vitest'
import { accessFixture, accessOther, accessOwner } from '../support/mcp-access'
import { adventureClientVersion, adventureClientVersionHeader } from '../../src/shared/adventure-client-version'
import { planningPageSchema, planningReceiptSchema } from '../../src/shared/adventure-planning'
import { recurringParentDetailSchema, dateTaskListSchema, recurringListSchema } from '../../src/shared/adventure-recurring'
import { Temporal } from '@js-temporal/polyfill'

const rpcUrl = process.env.ADVENTURE_LOCAL_RPC_URL
afterEach(() => vi.unstubAllGlobals())
describe.skipIf(!rpcUrl)('真实 Worker Access 与隔离 Adventure 数据库', () => {
  test('REST 封套重放、并发、XP/周期及 owner 隔离', async () => {
    expect(new URL(rpcUrl!).hostname).toBe('127.0.0.1')
    const f = accessFixture(rpcUrl)
    const rest = (path: string, body?: object, owner = accessOwner) => f.request('/api/adventure' + path, { method: body ? 'POST' : 'GET', headers: {
      ...f.headers(owner), 'Content-Type': 'application/json', [adventureClientVersionHeader]: adventureClientVersion,
    }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const success = async (path: string, input?: object, owner = accessOwner) => {
      const response = await rest(path, input, owner)
      expect(response.status).toBe(200)
      return response.json()
    }
    const fault = async (path: string, input: object | undefined, code: string, owner = accessOwner) => {
      const response = await rest(path, input, owner)
      expect(response.ok).toBe(false)
      expect(await response.json()).toMatchObject({ error: { code } })
    }
    const read = async (query = '') => planningPageSchema.parse(await success(query))
    const initial = await read()
    let version = initial.version
    const today = initial.today, yesterday = Temporal.PlainDate.from(today).subtract({ days: 1 }).toString()
    const envelope = (payload: object) => ({ requestId: crypto.randomUUID(), expectedVersion: version, ...payload })
    const write = async (path: string, payload: object) => {
      const input = envelope(payload)
      const result = planningReceiptSchema.parse(await success(path, input))
      version = result.version
      return { input, result }
    }
    const basis = () => ({ expectedVersion: version, today })

    const created = await write('/goals/create', { title: '合成目标', standards: Array.from({ length: 5 }, () => 'a'.repeat(4000)), categoryLabel: '原分类' })
    const goalId = created.result.result.entityId
    expect(await (await rest('/goals/create', created.input)).json()).toEqual(created.result)
    await fault('/goals/create', { ...created.input, title: '不同内容' }, 'REQUEST_ID_REUSED')
    await write('/goals/edit', { id: goalId, title: '另一端编辑目标', standards: ['新标准'] })
    expect((await read()).goals.find(goal => goal.id === goalId)).toMatchObject({ categoryLabel: '原分类', title: '另一端编辑目标' })
    await write('/goals/edit', { id: goalId, title: 'Web 编辑目标', standards: ['新标准'], categoryLabel: null })
    const detail = await read(`?goalId=${goalId}`)
    expect(detail.goalDetail?.goal.categoryLabel).toBeNull()
    const once = await write('/tasks/create', { title: '另一端一次性', description: '原说明', plannedOn: today, destination: goalId })
    const taskId = once.result.result.entityId
    await write('/tasks/edit', { id: taskId, title: '另一端编辑一次性', description: '新说明', plannedOn: today, destination: '' })
    expect((await read()).tasks.find(task => task.id === taskId)).toMatchObject({ title: '另一端编辑一次性', description: '新说明', goalId: null })
    // Loss after DB commit is not a fresh write. The same envelope can recover via REST.
    const native = globalThis.fetch
    let lose = true
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await native(input, init)
      if (lose && String(input).endsWith('/rpc/adventure_complete_task')) { lose = false; expect(response.ok).toBe(true); return Response.json({ malformed: true }) }
      return response
    })
    const completion = envelope({ id: taskId })
    await fault('/tasks/complete', completion, 'ADVENTURE_UNAVAILABLE')
    const firstCompletion = planningReceiptSchema.parse(await success('/tasks/complete', completion))
    version = firstCompletion.version
    expect(await (await rest('/tasks/complete', completion)).json()).toEqual(firstCompletion)
    expect(firstCompletion.result).toMatchObject({ reward: { amount: 1 }, growthChange: { xpDelta: 1 } })
    expect((await read()).tasks.find(task => task.id === taskId)).toMatchObject({ completedOn: today, completionOrigin: { occurredOn: today } })
    const parentId = (await write('/recurring/create', { title: '另一端周期', description: '冻结', periodType: 'week', startOn: today, requiredCount: 2, destination: goalId, today })).result.result.entityId
    const list = recurringListSchema.parse(await success('/recurring/list', { ...basis(), date: today }))
    expect(list.parents).toContainEqual(expect.objectContaining({ id: parentId, title: '另一端周期' }))
    const stale = envelope({ id: parentId, today: yesterday })
    await fault('/recurring/record-completion', stale, 'PLANNING_DATE_CHANGED')
    expect((await read()).version).toBe(version)
    const recorded = await write('/recurring/record-completion', { id: parentId, today })
    expect(recorded.result.result).toMatchObject({ reward: { amount: 1 }, source: { parentId, title: '另一端周期', description: '冻结', occurredOn: today } })
    await write('/recurring/edit', { id: parentId, today, title: '另一端编辑周期', description: '新说明', requiredCount: 1 })
    expect(await success('/recurring/record-completion', recorded.input)).toEqual(recorded.result)
    await fault('/recurring/record-completion', { ...recorded.input, id: crypto.randomUUID() }, 'REQUEST_ID_REUSED')
    await fault('/recurring/record-completion', envelope({ id: parentId, today }), 'PERIOD_FULL')
    const parentDetail = recurringParentDetailSchema.parse(await success('/recurring/detail', { ...basis(), id: parentId }))
    expect(parentDetail.parent).toMatchObject({ title: '另一端编辑周期', effectiveChildren: 1, completedPeriods: 1, currentPeriod: { completed: 1, required: 1 } })
    const day = dateTaskListSchema.parse(await success('/date-tasks/list', { ...basis(), date: today }))
    expect(day.tasks).toContainEqual(expect.objectContaining({ kind: 'recurring_child', parentId, snapshot: expect.objectContaining({ title: '另一端周期', description: '冻结' }) }))
    expect(day.tasks).toContainEqual(expect.objectContaining({ kind: 'once', id: taskId, status: 'completed' }))
    const before = await read()
    expect(before.growth).toMatchObject({ totalXp: initial.growth.totalXp + 2, actions: initial.growth.actions + 2 })
    expect(before.goals.find(goal => goal.id === goalId)).toMatchObject({ taskCount: 1 })
    const otherVersion = planningPageSchema.parse(await success('', undefined, accessOther)).version
    await fault(`?goalId=${goalId}`, undefined, 'NOT_FOUND', accessOther)
    await fault('/recurring/detail', { expectedVersion: otherVersion, today, id: parentId }, 'NOT_FOUND', accessOther)
    await fault('/goals/edit', { requestId: crypto.randomUUID(), expectedVersion: otherVersion, id: goalId, title: '跨账户', standards: ['标准'] }, 'NOT_FOUND', accessOther)
    await fault('/tasks/complete', { requestId: crypto.randomUUID(), expectedVersion: otherVersion, id: taskId }, 'NOT_FOUND', accessOther)
    expect(await read()).toEqual(before)
    const edits = await Promise.all(['并发甲', '并发乙'].map(title => rest('/goals/edit', envelope({ id: goalId, title, standards: ['标准'] }))))
    expect(edits.map(response => response.status).sort()).toEqual([200, 409])
    expect(await edits.find(response => response.status === 409)!.json()).toMatchObject({ error: { code: 'VERSION_CONFLICT' } })
    expect((await read()).version).toBe(version + 1)
  }, 60_000)
})
