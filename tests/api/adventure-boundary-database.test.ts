import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localPlanningRpc, planningDatabase } from '../support/planning-database'

describe.skipIf(!localPlanningRpc)('Adventure Worker 普通文本参数权威', () => {
  const api = planningDatabase('boundary@example.invalid')
  beforeEach(() => api.install())
  afterEach(() => api.restore())

  it('新写输入仍遵守原产品限制，失败不改变 version；正常边界与回执完整保持', async () => {
    const owner = crypto.randomUUID()
    const first = await api.read(owner)
    expect(first.limits).toEqual({ name: 200, standard: 4000, standards: 50 })
    const goal = { type: 'createGoal' as const, title: '读', standards: ['标准'], categoryLabel: '分类' }
    const task = { type: 'createTask' as const, title: '读', description: '', plannedOn: first.today, destination: '' }
    const recurring = { type: 'createRecurringTask' as const, title: '读', description: '', today: first.today, startOn: first.today, periodType: 'week', requiredCount: 1, destination: '' }
    for (const command of [
      { ...goal, title: '字'.repeat(201) }, { ...goal, categoryLabel: '😀'.repeat(201) },
      { ...goal, standards: Array(51).fill('标准') }, { ...goal, standards: ['长'.repeat(4001)] },
      { ...task, description: '长'.repeat(4001) }, { ...recurring, description: '长'.repeat(4001) },
    ]) {
      const response = await api.write(owner, { requestId: crypto.randomUUID(), expectedVersion: 0, command })
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: { code: 'INVALID_COMMAND' } })
    }
    expect(await api.read(owner)).toEqual(first)
    const valid = { requestId: crypto.randomUUID(), expectedVersion: 0,
      command: { ...goal, title: '字'.repeat(200), standards: ['长'.repeat(4000)], categoryLabel: '😀'.repeat(200) } }
    const result = await api.write(owner, valid)
    expect(result.status).toBe(200)
    const receipt = await result.json()
    const current = await api.read(owner)
    expect(current.goals[0]).toMatchObject({ title: valid.command.title, standards: valid.command.standards, categoryLabel: valid.command.categoryLabel })
    const reflection = await api.write(owner, { requestId: crypto.randomUUID(), expectedVersion: 1, command: { type: 'achieveGoal', id: current.goals[0].id, reflection: '长'.repeat(4001) } })
    expect(reflection.status).toBe(400)
    expect(await api.read(owner)).toEqual(current)
    expect(await (await api.write(owner, valid)).json()).toEqual(receipt)
    expect(await api.read(owner)).toEqual(current)
  })
  it('规范化命令容量在预览与提交一致；预览无写入', async () => {
    const owner=crypto.randomUUID(), first=await api.read(owner)
    const make=(type:'createGoal'|'editGoal',id?:string,bytes=32720) => {
      const command={type,title:'容量',standards:[...Array<string>(8).fill('x'.repeat(4000)),...Array<string>(42).fill('标准')],...(id?{id}:{})}
      const size=new TextEncoder().encode(JSON.stringify(command)).byteLength
      command.standards[8]+='x'.repeat(bytes-size)
      return command
    }
    const run=async(command:ReturnType<typeof make>,version:number,expected:number) => {
      const input={expectedVersion:version,command}
      const requestId='capacity-check-01'
      const {type,...fields}=command
      expect(new TextEncoder().encode(JSON.stringify(input)).byteLength).toBeLessThanOrEqual(32768)
      expect(new TextEncoder().encode(JSON.stringify({requestId,expectedVersion:version,...fields})).byteLength).toBeLessThanOrEqual(32768)
      const preview=await api.request(owner,'/api/adventure/preview',input)
      expect(preview.status).toBe(expected)
      const before=await api.read(owner)
      expect(before.version).toBe(version)
      const write=await api.write(owner,{...input,requestId})
      expect(write.status).toBe(expected)
      if(expected===400) {
        expect(await preview.json()).toMatchObject({error:{code:'COMMAND_TOO_LARGE'}})
        expect(await write.json()).toMatchObject({error:{code:'COMMAND_TOO_LARGE'}})
        expect(await api.read(owner)).toEqual(before)
      }
    }
    await run(make('createGoal'),0,400)
    expect(await api.read(owner)).toEqual(first)
    const created=await api.command(owner,{type:'createGoal',title:'正常目标',standards:['标准']})
    await run(make('editGoal',created.result.entityId),1,400)
    await run(make('editGoal',created.result.entityId,32680),1,200)
  })

})
