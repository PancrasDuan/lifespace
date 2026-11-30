// Disposable database only. A function-only rollback must preserve facts
// written after P1; restoring an earlier data backup is not the strategy.
export async function verifyWriteRollback({ client, actions, previousFunctions, command, today, assert, facts }) {
  const owner = crypto.randomUUID()
  const create = { type: 'createTask', title: 'P1 回退对账', description: '', destination: '', plannedOn: today }
  const created = await command(client, owner, 'p1-rollback-create', 0, create)
  const complete = { type: 'completeTask', id: created.result.entityId }
  const completed = await command(client, owner, 'p1-rollback-complete', 1, complete)
  const parent = await command(client, owner, 'p1-rollback-parent', completed.version, { type: 'createRecurringTask', title: 'P1 周期回退对账', description: '', periodType: 'week', startOn: today, requiredCount: 1, destination: '', today })
  const record = { type: 'recordRecurringCompletion', id: parent.result.entityId, today }
  const recorded = await command(client, owner, 'p1-rollback-record', parent.version, record)
  const recurringFacts = async () => (await client.query(`select a.total_xp::integer as xp,p.completed_periods::integer as periods
    from public.adventure_accounts a join public.adventure_recurring_tasks p using(owner_id) where a.owner_id=$1 and p.id=$2`, [owner, parent.result.entityId])).rows[0]
  assert.deepEqual(await recurringFacts(), { xp: 2, periods: 1 })
  const before = await facts(client)
  // Exact new functions from this reviewed migration, no CASCADE or table changes.
  const newNames = [...actions.matchAll(/create function public\.(adventure_[a-z_]+)\(/g)].map(match => match[1])
  assert.equal(newNames.length, 16)
  const helpers = (await client.query("select oid::regprocedure::text name from pg_proc where pronamespace='adventure_private'::regnamespace")).rows
  await client.query('begin')
  try {
    for (const name of newNames) await client.query(`drop function public.${name}(uuid,text,bigint,jsonb)`)
    for (const { name } of helpers) await client.query(`drop function ${name}`)
    await client.query('drop type adventure_private.recurring_basis; drop type adventure_private.write_context; drop schema adventure_private')
    for (const { definition, signature } of previousFunctions) {
      await client.query(definition)
      await client.query(`revoke execute on function ${signature} from public,anon,authenticated; grant execute on function ${signature} to service_role`)
    }
    await client.query('commit')
  } catch (error) { await client.query('rollback'); throw error }
  assert.deepEqual(await facts(client), before)
  const oldWrite = async (id, version, value) => (await client.query('select public.adventure_planning_command($1,$2,$3,$4) r', [owner,id,version,value])).rows[0].r
  assert.deepEqual(await oldWrite('p1-rollback-complete', 0, complete), completed)
  assert.deepEqual(await oldWrite('p1-rollback-record', 0, record), recorded)
  assert.deepEqual(await facts(client), before)
  const cancel = { type: 'cancelTaskCompletion', completionId: completed.result.completionId }
  const cancelled = await oldWrite('p1-rollback-cancel', recorded.version, cancel)
  const cancelRecurring = { type: 'cancelRecurringCompletion', completionId: recorded.result.completionId, today }
  const cancelledRecurring = await oldWrite('p1-rollback-cancel-recurring', cancelled.version, cancelRecurring)
  assert.deepEqual(await recurringFacts(), { xp: 0, periods: 0 })
  const after = await facts(client)
  await client.query(actions)
  assert.deepEqual(await facts(client), after)
  assert.deepEqual(await command(client, owner, 'p1-rollback-cancel', 0, cancel), cancelled)
  assert.deepEqual(await command(client, owner, 'p1-rollback-cancel-recurring', 0, cancelRecurring), cancelledRecurring)
  assert.deepEqual(await facts(client), after)
  console.log('PASS: function-only rollback and re-upgrade retain new facts and bidirectional original receipts')
}
