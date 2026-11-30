// Disposable database only. A function-only rollback must preserve facts
// written after P1; restoring an earlier data backup is not the strategy.
export async function verifyWriteRollback({ client, actions, previousFunctions, command, today, assert, facts }) {
  const owner = crypto.randomUUID()
  const create = { type: 'createTask', title: 'P1 回退对账', description: '', destination: '', plannedOn: today }
  const created = await command(client, owner, 'p1-rollback-create', 0, create)
  const complete = { type: 'completeTask', id: created.result.entityId }
  const completed = await command(client, owner, 'p1-rollback-complete', 1, complete)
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
  assert.deepEqual(await facts(client), before)
  const cancel = { type: 'cancelTaskCompletion', completionId: completed.result.completionId }
  const cancelled = await oldWrite('p1-rollback-cancel', completed.version, cancel)
  const after = await facts(client)
  await client.query(actions)
  assert.deepEqual(await facts(client), after)
  assert.deepEqual(await command(client, owner, 'p1-rollback-cancel', 0, cancel), cancelled)
  assert.deepEqual(await facts(client), after)
  console.log('PASS: function-only rollback and re-upgrade retain new facts and bidirectional original receipts')
}
