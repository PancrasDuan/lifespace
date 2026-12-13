import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import app from '../../worker'
import { authEnv, testAccessHeaders, testJwks, isTestJwks } from '../support/auth-kv'
const origin = process.env.TASKS_LOCAL_RPC
if (origin && !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error('仅限隔离数据库')
const owner = crypto.randomUUID(),
  other = crypto.randomUUID()
const service = 'https://tasks.example.invalid'
const env = authEnv({ SUPABASE_URL: service, SUPABASE_SECRET_KEY: 'local' }, [owner, other])
const send = async (action = '', body?: object, id: string = owner) =>
  app.request(
    '/api/tasks' + (action ? '/' + action : ''),
    {
      method: body ? 'POST' : 'GET',
      headers: testAccessHeaders(id),
      body: JSON.stringify(body),
    },
    env,
  )
const read = async (id?: string) =>
  (await (await send('', undefined, id)).json()) as ReturnType<typeof import('../../worker/task-space/model').project>
const envelope = ({ version, planningDate }: Awaited<ReturnType<typeof read>>, input: object) => ({
  requestId: crypto.randomUUID(),
  expectedVersion: version,
  planningDate,
  input,
})
describe.skipIf(!origin)('Tasks Worker → PostgREST → PG17', () => {
  beforeEach(() => {
    const original = fetch
    vi.stubGlobal('fetch', (url: RequestInfo | URL, init?: RequestInit) => {
      if (isTestJwks(url)) return Promise.resolve(testJwks())
      const target = new URL(String(url))
      if (target.origin !== service) throw Error()
      return original(origin + target.pathname.replace('/rest/v1', ''), init)
    })
  })
  afterEach(() => vi.unstubAllGlobals())
  it('无日期创建、同请求并发、完成、历史与指定撤销', async () => {
    const initial = await read()
    const create = envelope(initial, { title: '取书' })
    const results = await Promise.all([send('create', create), send('create', create)])
    expect(results.map((r) => r.status)).toEqual([200, 200])
    expect(await results[0].json()).toEqual(await results[1].json())
    const s = await read()
    expect(s.items).toHaveLength(1)
    const { id: taskId, planId, anchor, date } = s.items[0]
    expect(date).toBe('')
    expect((await read(other)).items).toHaveLength(0)
    const input = { taskId, planId, anchor, occurredOn: s.planningDate }
    expect((await send('record', envelope(await read(other), input), other)).status).toBe(404)
    const record = envelope(s, input)
    expect((await send('record', { ...record, planningDate: '2000-01-01' })).status).toBe(409)
    const race = await Promise.all([send('record', record), send('record', envelope(s, input))])
    expect(race.map((r) => r.status).sort()).toEqual([200, 409])
    const after = await read()
    expect(after.history).toHaveLength(1)
    expect(after.history[0].completed).toBe(s.planningDate)
    expect((await send('create', create)).status).toBe(200)
    expect((await send('create', { ...create, input: { title: '其他' } })).status).toBe(409)
    const activityId = after.history[0].records[0].id
    expect((await send('revoke', envelope(after, { taskId, activityId }))).status).toBe(200)
    expect((await read()).history).toHaveLength(0)
    expect((await read()).items[0].records).toHaveLength(0)
  })
  async function write(action: string, input: object, status = 200) {
    const response = await send(action, envelope(await read(), input))
    expect(response.status, action + ' ' + (await response.clone().text())).toBe(status)
    return (await response.json()) as { taskId: string; activityId: string }
  }
  const find = async (id: string) => (await read()).items.find((i) => i.id === id)!
  const target = async (taskId: string) => {
    const { planId, anchor } = await find(taskId)
    return { taskId, planId, anchor }
  }
  it('组织规范化、改期再清空、账户边界与逻辑删除', async () => {
    const today = (await read()).planningDate
    const { taskId } = await write('create', {
      title: '整理',
      group: '家',
      tags: [' Deep Work ', 'deep work', '练习'],
      date: today,
    })
    const before = await find(taskId)
    expect(before.tags.sort()).toEqual(['Deep Work', '练习'])
    await write('edit', { title: '整理书架', taskId, group: '家', tags: before.tags, date: '' })
    const moved = await find(taskId)
    expect(moved.date).toBe('')
    expect(moved.original).toBe(today)
    await write('reschedule', { ...(await target(taskId)), date: today, time: '12:00' })
    expect((await find(taskId)).occurrenceId).toBe(moved.occurrenceId)
    const { groups, tags } = await read()
    await write('tag', { operation: 'save', id: tags[0].id, name: '读书', color: '1' })
    expect((await find(taskId)).tags).toContain('读书')
    await write('group', { operation: 'delete', id: groups[0].id })
    await write('tag', { operation: 'delete', id: tags[0].id })
    expect((await find(taskId)).group).toBe('')
    await write('abandon', { taskId })
    await write('record', { ...(await target(taskId)), occurredOn: today }, 400)
    await write('restore', { taskId })
    await write('record', { ...(await target(taskId)), occurredOn: today })
    await write('delete', { taskId })
    expect(await find(taskId)).toBeUndefined()
    expect((await read()).history.some((i) => i.id === taskId)).toBe(false)
    await write('create', { title: '无效', owner_id: other }, 400)
  })
  it('每周多次，本期要求不变，修改待生效版并补记旧期', async () => {
    const { planningDate: today } = await read()
    const f = { title: '运动', kind: 2, mode: '累计次数', goal: '3', period: '周', date: '2025-01-01' }
    const { taskId } = await write('create', f)
    const input = { ...(await target(taskId)), occurredOn: today }
    await write('record', input)
    await write('record', input)
    for (const goal of ['4', '5']) await write('edit', { ...f, taskId, goal })
    const item = await find(taskId)
    expect([item.total, item.goal, item.pending?.goal, item.periods.length]).toEqual(['2', '3', '5', 2])
    const { forDay } = await import('../../src/tasks/data')
    expect(forDay(item, item.end!)?.goal).toBe('5')
    expect(forDay(item, item.end!)?.total).toBe('0')
    const previous = forDay(item, '2025-03-02')!
    await write('record', { taskId, planId: previous.planId, anchor: previous.anchor, occurredOn: '2025-03-02' })
    expect((await find(taskId)).total).toBe('2')
    await write('archive', { taskId })
    await write('restore', { taskId })
  })
  it('累计、精度校验、超额与撤销，季度补记', async () => {
    const { planningDate: today } = await read()
    const { taskId } = await write('create', {
      title: '阅读',
      kind: 2,
      mode: '累计数量',
      goal: '30',
      unit: '分钟',
      period: '季度',
      date: '2025-01-01',
    })
    const input = { ...(await target(taskId)), occurredOn: today, unit: '分钟' }
    await write('record', { ...input, amount: '1.001' }, 400)
    await write('record', { ...input, amount: '2', unit: '小时' }, 400)
    for (const amount of ['10', '15']) await write('record', { ...input, amount })
    const { activityId } = await write('record', { ...input, amount: '20' })
    expect((await find(taskId)).total).toBe('45')
    expect((await read()).history.filter((i) => i.id === taskId)).toHaveLength(1)
    await write('revoke', { taskId, activityId })
    await write('record', { ...input, anchor: '2025-04-01', occurredOn: '2025-06-30', amount: '30.25' })
    expect((await find(taskId)).total).toBe('25')
    expect((await read()).history.find((i) => i.id === taskId)?.total).toBe('30.25')
  })
  it('改期沿原锚点推进，规则切换和后继纠错保护', async () => {
    const f = { title: '周报', kind: 1, scheduled: true, date: '2026-12-11', period: '周' }
    const { taskId } = await write('create', f)
    const today = (await read()).planningDate
    await write('reschedule', { ...(await target(taskId)), date: '2026-12-12', time: '' })
    await write('skip', await target(taskId))
    expect((await find(taskId)).anchor).toBe('2026-12-18')
    await write('edit', { ...f, taskId, interval: 2 })
    const input = { ...(await target(taskId)), occurredOn: today }
    const first = await write('record', input)
    expect((await find(taskId)).anchor).toBe('2027-01-01')
    await write('revoke', { taskId, activityId: first.activityId })
    expect((await find(taskId)).pending?.interval).toBe(2)
    const { activityId } = await write('record', input)
    await write('record', { ...(await target(taskId)), occurredOn: today })
    await write('revoke', { taskId, activityId }, 409)
    await write('stop', { taskId })
    await write('skip', await target(taskId))
    expect((await find(taskId)).ended).toBe(true)
  })
  it('未知年份生日无执行资格，近期连续跨日投影', async () => {
    const { addDays } = await import('../../src/shared/task-calendar')
    const today = (await read()).planningDate
    const { taskId } = await write('create', { title: '生日', kind: 3, use: '生日', date: '--' + addDays(today, 1).slice(5) })
    expect((await read()).upcoming.some((i) => i.id === taskId)).toBe(true)
    await write('record', { ...(await target(taskId)), occurredOn: today }, 400)
    await write('create', { title: '无效', kind: 3, use: '生日', date: '--02-30' }, 400)
    const daily = await write('create', { title: '每天', kind: 1, scheduled: true, date: today })
    expect((await read()).upcoming.filter((i) => i.id === daily.taskId)).toHaveLength(7)
  })
  it('临时改时不污染下期，待生效版可预览，历史继续累计且保护后继', async () => {
    const { planningDate: today } = await read()
    const f = { title: '训练', kind: 1, scheduled: true, date: today, time: '09:00', mode: '累计次数', goal: '2' }
    const { taskId } = await write('create', f)
    const input = { ...(await target(taskId)), occurredOn: today }
    await write('reschedule', { ...(await target(taskId)), date: today, time: '18:00' })
    const moved = await find(taskId)
    expect([moved.originalTime, moved.time]).toEqual(['09:00', '18:00'])
    await write('edit', { ...f, taskId, title: '训练计划' })
    expect((await find(taskId)).pending).toBeUndefined()
    await write('edit', { ...f, taskId, interval: 2 })
    expect((await read()).upcoming.filter((i) => i.id === taskId)).toHaveLength(3)
    await write('record', input)
    await write('record', input)
    expect((await find(taskId)).time).toBe('09:00')
    await write('record', input)
    expect((await read()).history.find((i) => i.id === taskId)?.total).toBe('3')
  })
  it('一次性任务已有行动后不能改写目标或单位，包括撤销后', async () => {
    const f = { title: '读完一本书', mode: '累计数量', goal: '100', unit: '页' }
    const { taskId } = await write('create', f)
    const { activityId } = await write('record', {
      ...(await target(taskId)),
      amount: '100',
      unit: '页',
      occurredOn: (await read()).planningDate,
    })
    await write('edit', { ...f, taskId, goal: '200' }, 400)
    await write('revoke', { taskId, activityId })
    await write('edit', { ...f, taskId, unit: '章' }, 400)
  })
  it.skipIf(!process.env.TASKS_BROWSER)(
    '构建产物通过真实写入链路验收桌面及手机',
    async () => {
      const { verifyTasksBrowser } = await import('../support/tasks-browser')
      await verifyTasksBrowser(owner, send, read)
    },
    120000,
  )
})
