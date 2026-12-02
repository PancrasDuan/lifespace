// This disposable database is at the previous migration. Keep the old receipt
// literally intact across the function-contract cutover.
export async function verifyGrowthBoundary({client, migration, command, today, assert, facts}) {
  const owner = crypto.randomUUID()
  const create = {type:'createTask',title:'升级前行动',description:'',destination:'',plannedOn:today}
  const task = await command(client,owner,'growth-boundary-create',0,create)
  const complete = {type:'completeTask',id:task.result.entityId}
  const receipt = await command(client,owner,'growth-boundary-complete',1,complete)
  const pendingOwner=crypto.randomUUID()
  const pending=await command(client,pendingOwner,'decision-pending-create',0,create)
  const parent=await command(client,owner,'decision-parent-create',2,{type:'createRecurringTask',title:'切换前周期',description:'',periodType:'week',startOn:today,requiredCount:1,destination:'',today})
  const record={type:'recordRecurringCompletion',id:parent.result.entityId,today}
  const recurringReceipt=await command(client,owner,'decision-parent-record',parent.version,record)
  const storage=async()=> (await client.query(`select jsonb_build_object(
    'schemas',(select jsonb_agg(jsonb_build_array(nspname,nspowner::regrole::text,nspacl::text) order by nspname)
      from pg_namespace where nspname in ('public','adventure_private')),
    'constraints',(select jsonb_agg(jsonb_build_array(conrelid::regclass::text,conname,pg_get_constraintdef(oid)) order by conrelid::regclass::text,conname) from pg_constraint where connamespace='public'::regnamespace),
    'indexes',(select jsonb_agg(indexdef order by indexname) from pg_indexes where schemaname='public' and tablename like 'adventure_%'),
    'tables',(select jsonb_agg(jsonb_build_array(relname,relacl::text,relrowsecurity,relforcerowsecurity) order by relname) from pg_class where relnamespace='public'::regnamespace and relkind='r' and relname like 'adventure_%'),
    'triggers',(select jsonb_agg(jsonb_build_array(pg_get_triggerdef(oid),tgenabled) order by tgname) from pg_trigger where not tgisinternal),
    'historyDecoder',pg_get_functiondef('public.adventure_recurring_integrity()'::regprocedure)) r`)).rows[0].r
  const structural=await storage()
  const before = await facts(client)
  const oldGrowth = (await client.query('select public.adventure_growth($1) r',[owner])).rows[0].r
  assert.equal(oldGrowth.totalXp,2)
  // Catalog drift guard: change a supporting (non-unique) index's order
  // in the disposable transaction. A named-but-different index must stop
  // the migration before commit; rollback restores the exact old schema.
  await client.query('begin; drop index public.adventure_recurring_start; create index adventure_recurring_start on public.adventure_recurring_tasks(owner_id,start_on desc)')
  await assert.rejects(client.query(migration), /ADVENTURE_BOUNDARY_INDEXES/)
  await client.query('rollback')
  // The remaining #253 ordinary indexes are subject to the same exact gate.
  await client.query(`begin; drop index public.adventure_reward_journal; create index adventure_reward_journal on public.adventure_events(owner_id,applied_revision,id desc) where kind in ('task_completed','goal_achieved') and invalidated_at is null`)
  await assert.rejects(client.query(migration), /ADVENTURE_BOUNDARY_INDEXES/)
  await client.query('rollback')
  // Verify the explicit schema owner invariant without using the changed
  // privileges. These catalog changes and the rejected migration roll back
  // together, entirely inside the disposable database.
  for (const schema of ['public','adventure_private']) {
    await client.query(`begin; alter schema ${schema} owner to service_role`)
    try { await assert.rejects(client.query(migration), /ADVENTURE_BOUNDARY_UNSAFE_SCHEMA_OWNER/) }
    finally { await client.query('rollback') }
    assert.deepEqual(await storage(),structural)
    assert.deepEqual(await facts(client),before)
  }
  const failure = migration.replace("notify pgrst,'reload schema';", () => "do $$ begin raise exception 'TEST_GROWTH_ROLLBACK'; end $$;")
  await assert.rejects(client.query(failure), /TEST_GROWTH_ROLLBACK/)
  await client.query('rollback')
  assert.deepEqual(await facts(client),before)
  assert.deepEqual((await client.query('select public.adventure_growth($1) r',[owner])).rows[0].r,oldGrowth)
  await client.query(migration)
  assert.deepEqual(await facts(client),before)
  assert.deepEqual(await storage(),structural)
  const basis = (await client.query('select public.adventure_task_decision_basis($1,$5,null,null,$3,$2,$4) r',[owner,'growth-boundary-complete',1,complete,task.result.entityId])).rows[0].r
  assert.deepEqual(basis,{receipt})
  // A retry that arrives after a concurrent success returns the original
  // receipt in the fixed commit RPC before it consumes newly derived metadata.
  assert.deepEqual((await client.query('select public.adventure_complete_task($1,$2,$3,$4,null,null) r',
    [owner,'growth-boundary-complete',1,{id:task.result.entityId}])).rows[0].r,receipt)
  const recurringBasis=(await client.query('select public.adventure_recurring_decision_basis($1,$2,null,null,$3,$4,$5,$6) r',
    [owner,parent.result.entityId,today,parent.version,'decision-parent-record',record])).rows[0].r
  assert.deepEqual(recurringBasis,{receipt:recurringReceipt})
  assert.deepEqual(await facts(client),before)
  // Same valid action crossing the observed planning day must not commit.
  // This uses the genuine pre-cutover 0->1 receipt calculation as a fixed
  // semantic oracle, not a separate test formula.
  const pendingCommand={type:'completeTask',id:pending.result.entityId}
  const qq='select public.adventure_task_decision_basis($1,$2,null,null,1,$3,$4) r'
  const prepared=(await client.query(qq,[pendingOwner,pending.result.entityId,'decision-date-check',pendingCommand])).rows[0].r
  const yesterday=(await client.query('select ($1::date-1)::text d',[today])).rows[0].d
  const commit='select public.adventure_complete_task($1,$2,1,$3,$4,$5) r'
  const pGrowth={today:yesterday,change:receipt.result.growthChange,message:receipt.result.message}
  await assert.rejects(client.query(commit,[pendingOwner,'decision-date-check',{id:pending.result.entityId},pGrowth,prepared.fingerprint]),/PLANNING_DATE_CHANGED/)
  assert.deepEqual(await facts(client),before)
  pGrowth.today=today
  const committed=(await client.query(commit,[pendingOwner,'decision-date-check',{id:pending.result.entityId},pGrowth,prepared.fingerprint])).rows[0].r
  assert.deepEqual(committed.result.growthChange,receipt.result.growthChange)
  assert.equal(committed.version,2)
  const raw = (await client.query('select public.adventure_growth_facts($1) r',[owner])).rows[0].r
  assert.deepEqual(raw,{totalXp:oldGrowth.totalXp,actions:oldGrowth.actions,achievedGoals:oldGrowth.achievedGoals})
  assert.equal((await client.query("select to_regprocedure('public.adventure_growth(uuid,bigint,integer)') r")).rows[0].r,null)
  console.log('PASS: decision cutover preserves facts, full constraints/indexes/ACL and history decoder, once/recurring receipts, rollback, fixed action retry and date precondition')
}
