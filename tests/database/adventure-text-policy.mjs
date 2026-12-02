// Run only on the disposable local Adventure database. Compare all facts and
// unchanged privileges/relationships, not just successful migration execution.
export async function verifyTextPolicy({ client, migration, command, today, assert, facts, reconnect }) {
  const owner = crypto.randomUUID()
  const goalCommand = {type:'createGoal',title:'历史目标',standards:['历史标准'],categoryLabel:'历史分类'}
  const goal = await command(client, owner, 'text-policy-history', 0, goalCommand)
  const before = await facts(client)
  const preserved = async () => (await client.query(`select jsonb_build_object(
    'schemas',(select jsonb_agg(jsonb_build_array(nspname,nspowner::regrole::text,nspacl::text) order by nspname)
      from pg_namespace where nspname in ('public','adventure_private')),
    'tables',(select jsonb_agg(jsonb_build_array(relname,relacl::text,relrowsecurity) order by relname) from pg_class
      where relnamespace='public'::regnamespace and relkind='r' and relname like 'adventure_%'),
    'functions',(select jsonb_agg(jsonb_build_array(oid::regprocedure::text,proacl::text,prosecdef) order by oid::regprocedure::text)
      from pg_proc where pronamespace='public'::regnamespace and proname like 'adventure_%' or pronamespace='adventure_private'::regnamespace),
    'relations',(select jsonb_agg(jsonb_build_array(conrelid::regclass::text,conname,pg_get_constraintdef(oid)) order by conrelid::regclass::text,conname)
      from pg_constraint where connamespace='public'::regnamespace and contype in ('p','f','u')),
    'indexes',(select jsonb_agg(indexdef order by indexname) from pg_indexes where schemaname='public' and tablename like 'adventure_%')) r`)).rows[0].r
  const original = await preserved()
  // Catalog drift guard: change a supporting (non-unique) index's order
  // in the disposable transaction. A named-but-different index must stop
  // the migration before commit; rollback restores the exact old schema.
  await client.query('begin; drop index public.adventure_recurring_start; create index adventure_recurring_start on public.adventure_recurring_tasks(owner_id,start_on desc)')
  await assert.rejects(client.query(migration), /ADVENTURE_BOUNDARY_INDEXES/)
  await client.query('rollback')
  // The remaining #253 ordinary indexes are subject to the same exact gate.
  await client.query(`begin; drop index public.adventure_goals_owner_order; create index adventure_goals_owner_order on public.adventure_goals(owner_id,kind,status,sort_order desc,id)`)
  await assert.rejects(client.query(migration), /ADVENTURE_BOUNDARY_INDEXES/)
  await client.query('rollback')
  // Verify the explicit schema owner invariant without using the changed
  // privileges. These catalog changes and the rejected migration roll back
  // together, entirely inside the disposable database.
  for (const schema of ['public','adventure_private']) {
    await client.query(`begin; alter schema ${schema} owner to service_role`)
    try { await assert.rejects(client.query(migration), /ADVENTURE_BOUNDARY_UNSAFE_SCHEMA_OWNER/) }
    finally { await client.query('rollback') }
    assert.deepEqual(await preserved(),original)
    assert.deepEqual(await facts(client),before)
  }
  const failure = migration.replace("notify pgrst,'reload schema';", () => "do $$ begin raise exception 'TEST_TEXT_POLICY_ROLLBACK'; end $$;")
  await assert.rejects(client.query(failure), /TEST_TEXT_POLICY_ROLLBACK/)
  await client.query('rollback')
  assert.deepEqual(await facts(client), before)
  assert.deepEqual(await preserved(), original)
  await client.query(migration)
  // PostgreSQL may retain compiled PL/pgSQL composite field plans after
  // varchar -> text even when a catalog definition is current. The cutover
  // requires fresh backend sessions before traffic resumes.
  if (reconnect) client=await reconnect(client)
  assert.deepEqual(await preserved(), original)
  assert.deepEqual(await facts(client), before)
  assert.deepEqual(await command(client, owner, 'text-policy-history', 0, goalCommand), goal)
  assert.deepEqual(await facts(client), before)

  // Simulate a future, broader product policy in the trusted normal action
  // contract using synthetic data; no runtime alternate policy or new public values.
  const title = '长'.repeat(201), description = '描'.repeat(4001), label = '类'.repeat(201)
  const standards = ['标'.repeat(4001), ...Array(50).fill('标准')]
  const wideCommand = {type:'createGoal',title,standards,categoryLabel:label}
  const created = await command(client, owner, 'text-policy-create', 1, wideCommand)
  const task = await command(client, owner, 'text-policy-task', 2, {type:'createTask',title,description,destination:'',plannedOn:today})
  const completed = await command(client, owner, 'text-policy-complete', task.version, {type:'completeTask',id:task.result.entityId})
  const parent = await command(client, owner, 'text-policy-parent', completed.version, {type:'createRecurringTask',title,description,destination:'',periodType:'week',startOn:today,requiredCount:1,today})
  const recorded = await command(client, owner, 'text-policy-record', parent.version, {type:'recordRecurringCompletion',id:parent.result.entityId,today})
  const achieved = await command(client, owner, 'text-policy-achieve', recorded.version, {type:'achieveGoal',id:created.result.entityId,reflection:'想'.repeat(4001),coefficient:1})
  const goalFacts = (await client.query('select title,standards,category_label,attainment_reflection from public.adventure_goals where owner_id=$1 and id=$2',[owner,created.result.entityId])).rows[0]
  assert.deepEqual(goalFacts,{title,standards,category_label:label,attainment_reflection:'想'.repeat(4001)})
  const projection = (await client.query(`select public.adventure_workspace_read($1,1,20,'today',1,'all','',$2,1,true) r`,[owner,created.result.entityId])).rows[0].r
  assert.equal(projection.goalDetail.goal.standards.length,51)
  assert.equal(projection.limits,undefined)
  assert.equal(projection.growth.totalXp,3)
  assert.equal(achieved.version,7)
  await assert.rejects(client.query(migration), /ADVENTURE_TEXT_WRONG_BASELINE/)
  await client.query('rollback')
  console.log('PASS: Adventure text policy migration preserves all old facts/ACL/FKs/indexes and original receipt; wider trusted normal inputs, rollback and repeat rejection')
  return {client,wide:{owner,envelope:{requestId:'text-policy-create',expectedVersion:1,command:wideCommand},receipt:created}}
}
