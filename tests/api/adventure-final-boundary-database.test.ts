// The runner supplies only the port of its dedicated disposable PG17 database.
// This suite exercises the actual Worker decisions with the final fixed RPCs.
import assert from 'node:assert/strict'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
// @ts-expect-error pg is only used by the isolated Node database harness.
import pg from 'pg'
// @ts-expect-error Existing Node database probe, shared with pre-cutover tests.
import { verifyFirstAccountReads } from '../database/adventure-first-account-read.mjs'
import { planningReceiptSchema, type ActivePlanningCommand } from '../../src/shared/adventure-planning'
import { growthCommit } from '../../worker/adventure/growth'
import { recurringBasisSchema, requireRecurringDecision, recurringCounter, type RecurringAction } from '../../worker/adventure/recurring'
import { taskBasisSchema, requireTaskDecision } from '../../worker/adventure/tasks'

const port = process.env.ADVENTURE_FINAL_DB_PORT
const dbName = 'adventure_boundary_fresh'
type Client = InstanceType<typeof pg.Client>
type Command = Extract<ActivePlanningCommand, {type: 'createGoal' | 'createTask' | 'completeTask' | RecurringAction}>

describe.skipIf(!port)('最终 #259 固定事务与同账户一致事实', () => {
  const clients: Client[] = []
  let admin: Client, writer: Client
  let today: string
  const connect = async (service = true) => {
    assert.match(port!, /^\d{1,5}$/)
    const c = new pg.Client({host:'127.0.0.1', port:Number(port), user:'postgres', database:dbName, password:'', ssl:false})
    await c.connect(); clients.push(c)
    if (service) await c.query('set role service_role')
    return c
  }
  beforeAll(async () => {
    admin = await connect(false); writer = await connect()
    today = (await admin.query("select ((clock_timestamp() at time zone 'Asia/Shanghai')::date)::text d")).rows[0].d
  })
  afterAll(async () => { for (const client of clients) await client.end() })
  const one = async (c: Client, sql: string, params: unknown[] = []): Promise<unknown> => (await c.query(sql,params)).rows[0].r
  const receipt = async (c: Client, sql: string, args: unknown[]) => planningReceiptSchema.parse(await one(c,sql,args))
  const prepare = async (c: Client, owner: string, requestId: string, version: number, command: Command) => {
    const {type,...payload} = command
    const args = [owner,requestId,version,payload]
    if (type === 'createGoal') return (client: Client) => receipt(client,'select public.adventure_create_goal($1,$2,$3,$4) r',args)
    if (type === 'createTask' || type === 'completeTask') {
      const basis = taskBasisSchema.parse(await one(c,'select public.adventure_task_decision_basis($1,$2,null,$3,$4,$5,$6) r',
        [owner,'id' in command ? command.id : null,'destination' in command ? command.destination : null,version,requestId,command]))
      if ('receipt' in basis) return async () => basis.receipt
      requireTaskDecision(basis,type,{plannedOn:'plannedOn' in command?command.plannedOn:undefined,destination:'destination' in command?command.destination:undefined})
      const growth = growthCommit(type,{today:basis.today,growth:basis.growth,rewardAmount:basis.facts.completion?.amount??null})
      return (client: Client) => receipt(client,type==='createTask'?'select public.adventure_create_task($1,$2,$3,$4,$5,$6) r':'select public.adventure_complete_task($1,$2,$3,$4,$5,$6) r',[...args,growth,basis.fingerprint])
    }
    const basis = recurringBasisSchema.parse(await one(c,'select public.adventure_recurring_decision_basis($1,$2,$3,$4,$5,$6,$7,$8) r',
      [owner,'id' in command?command.id:null,'completionId' in command?command.completionId:null,'destination' in command?command.destination??null:null,command.today,version,requestId,command]))
    if ('receipt' in basis) return async () => basis.receipt
    const request = {startOn:'startOn' in command?command.startOn:undefined,periodType:'periodType' in command?command.periodType:undefined,
      requiredCount:'requiredCount' in command?command.requiredCount:undefined,destination:'destination' in command?command.destination:undefined}
    requireRecurringDecision(basis,type,request)
    const counter = recurringCounter(basis,type,request)
    if (type==='recordRecurringCompletion'||type==='cancelRecurringCompletion') {
      const growth = growthCommit(type,{today:basis.today,growth:basis.growth,rewardAmount:basis.facts.completion?.amount??null})
      const sql = type==='recordRecurringCompletion'?'select public.adventure_record_recurring_completion($1,$2,$3,$4,$5,$6,$7) r':'select public.adventure_cancel_recurring_completion($1,$2,$3,$4,$5,$6,$7) r'
      return (client: Client) => receipt(client,sql,[...args,growth,basis.fingerprint,counter])
    }
    const sql = {
      createRecurringTask:'select public.adventure_create_recurring_task($1,$2,$3,$4,$5,$6) r',
      editRecurringTask:'select public.adventure_edit_recurring_task($1,$2,$3,$4,$5,$6) r',
      endRecurringTask:'select public.adventure_end_recurring_task($1,$2,$3,$4,$5,$6) r',
      deleteRecurringTask:'select public.adventure_delete_recurring_task($1,$2,$3,$4,$5,$6) r',
    }[type]
    return (client: Client) => receipt(client,sql,[...args,basis.fingerprint,counter])
  }
  const command = async (c: Client, owner: string, id: string, version: number, value: Command) => (await prepare(c,owner,id,version,value))(c)
  const snapshot = (owner: string) => one(admin,`select jsonb_build_object(
    'account',(select to_jsonb(a) from public.adventure_accounts a where owner_id=$1),
    'goals',(select jsonb_agg(to_jsonb(g) order by id) from public.adventure_goals g where owner_id=$1),
    'parents',(select jsonb_agg(to_jsonb(p) order by id) from public.adventure_recurring_tasks p where owner_id=$1),
    'tasks',(select jsonb_agg(to_jsonb(t) order by id) from public.adventure_tasks t where owner_id=$1),
    'events',(select jsonb_agg(to_jsonb(e) order by applied_revision,id) from public.adventure_events e where owner_id=$1)) r`,[owner])
  const create = (owner: string, requiredCount=1, day=today) => command(writer,owner,crypto.randomUUID(),0,{type:'createRecurringTask',title:'最终周期验证',description:'合成记录',periodType:'week',startOn:day,requiredCount,destination:'',today:day})
  const readParent = (owner: string,id:string,day=today) => one(admin,'select public.adventure_recurring_parent_view($1,$2,$3) r',[owner,id,day])
  const account = (owner: string) => one(admin,"select jsonb_build_object('version',revision,'xp',total_xp) r from public.adventure_accounts where owner_id=$1",[owner])

  it('最终 17 个读取/决策 RPC 首账户 680 次竞争，版本及事实同一提交、不同 owner 不混读', async () => {
    await verifyFirstAccountReads({client:writer,connect,command,today,assert,finalContract:true})
  }, 90_000)

  it('两个基于同一版本的正常完成争用最后配额；原编号重放优先，失败无额外事实', async () => {
    const owner = crypto.randomUUID(), created = await create(owner), id=created.result.entityId
    const value={type:'recordRecurringCompletion' as const,id,today}
    const firstId=crypto.randomUUID(), secondId=crypto.randomUUID()
    const a=await connect(), b=await connect()
    const [first,second]=await Promise.all([prepare(a,owner,firstId,1,value),prepare(b,owner,secondId,1,value)])
    const race=await Promise.allSettled([first(a),second(b)])
    expect(race.filter(r=>r.status==='fulfilled')).toHaveLength(1)
    const failure=race.find(r=>r.status==='rejected')
    expect(failure).toMatchObject({reason:{message:'VERSION_CONFLICT'}})
    const won=race[0].status==='fulfilled'?race[0].value:race[1].status==='fulfilled'?race[1].value:null
    assert.ok(won)
    const before=await snapshot(owner)
    expect(await account(owner)).toEqual({version:2,xp:1})
    expect(await readParent(owner,id)).toMatchObject({completedPeriods:1,effectiveChildren:1})
    await expect(prepare(writer,owner,crypto.randomUUID(),2,value)).rejects.toMatchObject({code:'PERIOD_FULL'})
    expect(await (race[0].status==='fulfilled'?first(b):second(a))).toEqual(won)
    expect(await snapshot(owner)).toEqual(before)
    const another=crypto.randomUUID(), p=await create(another), same={type:'recordRecurringCompletion' as const,id:p.result.entityId,today}
    const requestId=crypto.randomUUID()
    const [commitA,commitB]=await Promise.all([prepare(a,another,requestId,1,same),prepare(b,another,requestId,1,same)])
    const [receiptA,receiptB]=await Promise.all([commitA(a),commitB(b)])
    expect(receiptA).toEqual(receiptB)
    expect(await account(another)).toEqual({version:2,xp:1})
    expect(await readParent(another,p.result.entityId)).toMatchObject({completedPeriods:1,effectiveChildren:1})
  })

  it('锁等待跨业务日拒绝旧意图；相同旧日成功回执优先于当前日期', async () => {
    // Test-only server clock, isolated from the HTTP runner's database.
    const signatures=['adventure_private.begin_write(uuid,text,bigint,jsonb,text,boolean)','adventure_private.read_decision_context(uuid,text,bigint,jsonb,date)']
    const originals:string[]=[]
    const owner=crypto.randomUUID(), day='2024-01-31', next='2024-02-01'
    const blocker=await connect(), waiting=await connect(), waitingRead=await connect()
    let blockedTransaction=false
    try {
      await admin.query(`create table public.adventure_final_test_clock_value(t timestamptz not null);
        insert into public.adventure_final_test_clock_value values('2024-01-31 23:59:59+08');
        grant select on public.adventure_final_test_clock_value to service_role;
        create function public.adventure_final_test_clock() returns timestamptz language sql volatile as 'select t from public.adventure_final_test_clock_value'`)
      for(const signature of signatures) {
        const definition=(await admin.query('select pg_get_functiondef($1::regprocedure) d',[signature])).rows[0].d
        originals.push(definition)
        await admin.query(definition.replaceAll('clock_timestamp()','public.adventure_final_test_clock()'))
      }
      const p=await create(owner,1,day), id=p.result.entityId
      const value={type:'recordRecurringCompletion' as const,id,today:day}
      const earlier=await prepare(writer,owner,crypto.randomUUID(),1,value)
      const before=await snapshot(owner)
      await blocker.query('begin');blockedTransaction=true
      await blocker.query('select owner_id from public.adventure_accounts where owner_id=$1 for update',[owner])
      const result=earlier(waiting).then(v=>({v}),e=>({e}))
      const readResult=prepare(waitingRead,owner,crypto.randomUUID(),1,value).then(v=>({v}),e=>({e}))
      let locked=false
      for(let i=0;i<70;i++) {
        if((await admin.query("select 1 from pg_stat_activity where pid=any($1::int[]) and wait_event_type='Lock'",[[waiting.processID,waitingRead.processID]])).rowCount===2) {locked=true;break}
        await new Promise(r=>setTimeout(r,10))
      }
      expect(locked).toBe(true)
      await admin.query("update public.adventure_final_test_clock_value set t='2024-02-01 00:00:01+08'")
      await blocker.query('commit');blockedTransaction=false
      expect(await result).toMatchObject({e:{message:'PLANNING_DATE_CHANGED'}})
      expect(await readResult).toMatchObject({e:{message:'PLANNING_DATE_CHANGED'}})
      expect(await snapshot(owner)).toEqual(before)
      const commit=await prepare(writer,owner,crypto.randomUUID(),1,{...value,today:next})
      const done=await commit(writer)
      expect(done.result.source).toMatchObject({occurredOn:next,periodStartOn:day})
      await admin.query("update public.adventure_final_test_clock_value set t='2024-02-07 00:00:01+08'")
      expect(await commit(writer)).toEqual(done)
      expect(await readParent(owner,id,'2024-02-07')).toMatchObject({completedPeriods:1,effectiveChildren:1})
      const nextPeriod=await command(writer,owner,crypto.randomUUID(),2,{...value,today:'2024-02-07'})
      expect(nextPeriod.result.source).toMatchObject({periodNumber:2,periodStartOn:'2024-02-07',requiredCount:1})
      expect(await readParent(owner,id,'2024-02-07')).toMatchObject({completedPeriods:2,effectiveChildren:2})
      expect(await commit(writer)).toEqual(done)
      expect(await account(owner)).toEqual({version:3,xp:2})
    } finally {
      if(blockedTransaction) await blocker.query('rollback')
      for(const original of originals) await admin.query(original)
      await admin.query('drop function if exists public.adventure_final_test_clock();drop table if exists public.adventure_final_test_clock_value')
    }
  })

  it('计数最大值、要求调整、撤销和失败原子性；修订/XP 容量不产生部分事件', async () => {
    const unsupportedDateOwner=crypto.randomUUID(), absent=await snapshot(unsupportedDateOwner)
    await expect(command(writer,unsupportedDateOwner,crypto.randomUUID(),0,{type:'createRecurringTask',title:'日期边界',description:'',periodType:'year',startOn:'9999-12-31',requiredCount:1,today,destination:''})).rejects.toMatchObject({code:'CAPACITY_REACHED'})
    expect(await snapshot(unsupportedDateOwner)).toEqual(absent)
    const owner=crypto.randomUUID(), p=await create(owner,Number.MAX_SAFE_INTEGER), id=p.result.entityId
    const record={type:'recordRecurringCompletion' as const,id,today}
    const done=await command(writer,owner,crypto.randomUUID(),1,record)
    expect(await readParent(owner,id)).toMatchObject({completedPeriods:0,effectiveChildren:1})
    await command(writer,owner,crypto.randomUUID(),2,{type:'editRecurringTask',id,title:'调整要求',description:'',requiredCount:1,today})
    expect(await readParent(owner,id)).toMatchObject({completedPeriods:1,effectiveChildren:1})
    const cancelled=await command(writer,owner,crypto.randomUUID(),3,{type:'cancelRecurringCompletion',completionId:done.result.completionId!,today})
    expect(cancelled.result.growthChange?.xpDelta).toBe(-1)
    const historicalGrowth=structuredClone(done.result.growthChange!)
    historicalGrowth.after.achievements.push({id:'synthetic_extra',label:'合成历史项',threshold:2,count:1,remaining:1,unlocked:false})
    const historicalResult={...done.result,growthChange:historicalGrowth}
    expect(await one(admin,"select public.adventure_receipt_safe($1,'result') r",[historicalResult])).toBe(true)
    expect(planningReceiptSchema.parse({...done,result:historicalResult}).result.growthChange?.after.achievements).toHaveLength(8)
    expect(await readParent(owner,id)).toMatchObject({completedPeriods:0,effectiveChildren:0})
    expect(await account(owner)).toEqual({version:4,xp:0})
    const requestId=crypto.randomUUID(), pending=await prepare(writer,owner,requestId,4,record)
    const before=await snapshot(owner)
    // Raise during the event insert, after the child and parent counter writes.
    await admin.query(`create function public.adventure_final_test_fail() returns trigger language plpgsql as $$ begin
      if new.owner_id='${owner}' and new.request_id='${requestId}' then raise exception 'TEST_FINAL_EVENT_FAILURE';end if;return new;end $$;
      create trigger adventure_final_test_fail before insert on public.adventure_events for each row execute function public.adventure_final_test_fail()`)
    try { await expect(pending(writer)).rejects.toThrow('TEST_FINAL_EVENT_FAILURE'); expect(await snapshot(owner)).toEqual(before) }
    finally { await admin.query('drop trigger adventure_final_test_fail on public.adventure_events;drop function public.adventure_final_test_fail()') }
    // Also fail at the final receipt update: the event, child, counter, XP
    // and revision have all changed within the same transaction by this point.
    await admin.query(`create function public.adventure_final_test_late_fail() returns trigger language plpgsql as $$ begin
      if new.owner_id='${owner}' and new.request_id='${requestId}' and new.snapshot?'result' and not(old.snapshot?'result') then
        if not exists(select 1 from public.adventure_accounts where owner_id=new.owner_id and revision=5 and total_xp=1)
          or not exists(select 1 from public.adventure_recurring_tasks where owner_id=new.owner_id and id=new.recurring_parent_id and completed_periods=1)
          then raise exception 'TEST_FINAL_WRONG_PHASE'; end if;
        raise exception 'TEST_FINAL_RECEIPT_FAILURE';
      end if;
      return new;end $$;
      create trigger adventure_final_test_late_fail before update on public.adventure_events for each row execute function public.adventure_final_test_late_fail()`)
    try { await expect(pending(writer)).rejects.toThrow('TEST_FINAL_RECEIPT_FAILURE'); expect(await snapshot(owner)).toEqual(before) }
    finally { await admin.query('drop trigger adventure_final_test_late_fail on public.adventure_events;drop function public.adventure_final_test_late_fail()') }
    // Revision/XP boundary fixtures are synthetic and scoped to this owner.
    await admin.query('begin')
    try {
      await admin.query('update public.adventure_accounts set revision=9007199254740991 where owner_id=$1',[owner])
      await expect(prepare(admin,owner,crypto.randomUUID(),Number.MAX_SAFE_INTEGER,record)).rejects.toThrow('CAPACITY_REACHED')
    } finally { await admin.query('rollback') }
    expect(await snapshot(owner)).toEqual(before)
    // Retry the original failed intent successfully, exactly once.
    const final=await pending(writer)
    expect(final.version).toBe(5)
    expect(await pending(writer)).toEqual(final)
    expect(await readParent(owner,id)).toMatchObject({completedPeriods:1,effectiveChildren:1})
    expect(await account(owner)).toEqual({version:5,xp:1})
    const audit=await one(admin,`select jsonb_build_object('counter',p.completed_periods,'sum',(select sum((snapshot->'recurringCounter'->>'delta')::bigint) from public.adventure_events where owner_id=p.owner_id and recurring_parent_id=p.id)) r from public.adventure_recurring_tasks p where owner_id=$1 and id=$2`,[owner,id])
    expect(audit).toEqual({counter:1,sum:1})

    // Use an existing synthetic frozen once reward at the safe-integer XP
    // ceiling; the Worker must stop before the recurring commit.
    const xpOwner=crypto.randomUUID(), once=await command(writer,xpOwner,crypto.randomUUID(),0,{type:'createTask',title:'历史奖励',description:'',plannedOn:today,destination:''})
    const completed=await command(writer,xpOwner,crypto.randomUUID(),1,{type:'completeTask',id:once.result.entityId})
    await admin.query('update public.adventure_events set amount=9007199254740991 where owner_id=$1 and id=$2',[xpOwner,completed.result.completionId])
    await admin.query('update public.adventure_accounts set total_xp=9007199254740991 where owner_id=$1',[xpOwner])
    const xpParent=await command(writer,xpOwner,crypto.randomUUID(),2,{type:'createRecurringTask',title:'XP容量',description:'',periodType:'week',startOn:today,requiredCount:1,destination:'',today})
    const xpBefore=await snapshot(xpOwner)
    await expect(prepare(writer,xpOwner,crypto.randomUUID(),3,{...record,id:xpParent.result.entityId})).rejects.toMatchObject({code:'CAPACITY_REACHED'})
    expect(await snapshot(xpOwner)).toEqual(xpBefore)
  }, 20_000)
})
