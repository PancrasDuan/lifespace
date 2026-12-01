import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const oldScopes = ['ledger:accounts:read', 'ledger:entries:read', 'ledger:entries:create', 'ledger:refunds:create']
const scopes = [...oldScopes, 'adventure:read', 'adventure:planning:write', 'adventure:completion:write']
const snapshot = async client => (await client.query(`select jsonb_build_object(
  'grants',(select coalesce(jsonb_agg(to_jsonb(g) order by id),'[]') from public.agent_oauth_grants g),
  'constraints',(select jsonb_agg(jsonb_build_array(conname,pg_get_constraintdef(oid),convalidated) order by conname)
    from pg_constraint where conrelid='public.agent_oauth_grants'::regclass),
  'acl',(select jsonb_build_array(coalesce(relacl,acldefault('r',relowner))::text,relrowsecurity,relforcerowsecurity) from pg_class where oid='public.agent_oauth_grants'::regclass),
  'columns',(select jsonb_agg(jsonb_build_array(attname,atttypid::regtype::text,attnotnull,attacl::text) order by attnum) from pg_attribute where attrelid='public.agent_oauth_grants'::regclass and attnum>0 and not attisdropped),
  'policies',(select coalesce(jsonb_agg(to_jsonb(p) order by policyname),'[]') from pg_policies p where schemaname='public' and tablename='agent_oauth_grants'),
  'functions',(select jsonb_agg(jsonb_build_array(p.oid::regprocedure::text,pg_get_functiondef(p.oid),proacl::text) order by proname) from pg_proc p where pronamespace='public'::regnamespace and proname like 'agent_oauth_%'),
  'indexes',(select jsonb_agg(indexdef order by indexname) from pg_indexes where schemaname='public' and tablename='agent_oauth_grants')
) value`)).rows[0].value
const withoutScopeCheck = value => ({ ...value, constraints: value.constraints.filter(([name]) => name !== 'agent_oauth_grants_scopes_check') })

export async function verifyAdventureMcpScopes(client, migration, backup) {
  const owner = crypto.randomUUID(), resource = 'https://synthetic.example.invalid/api/agent/mcp'
  await client.query('insert into auth.users(id) values ($1)', [owner])
  const create = (desired, db = client) => db.query('select public.agent_oauth_grant_create($1,$2,$3,$4,$5,$6,$7) result',
    [crypto.randomUUID(), owner, 'synthetic-client', 'Synthetic', resource, desired, createHash('sha256').update(crypto.randomUUID()).digest('hex')])
  await create(oldScopes)
  await assert.rejects(create(['adventure:read']), { code: '23514' })
  await client.query(`alter table public.agent_oauth_grants add constraint unrelated_scope_example
    check(scopes is not null and 'ledger:accounts:read'::text <> '')`)
  const before = await snapshot(client)
  const injected = migration.replace("notify pgrst, 'reload schema';", () => "do $$ begin raise exception 'TEST_SCOPE_MIGRATION_FAILURE'; end $$;")
  await assert.rejects(client.query(injected), /TEST_SCOPE_MIGRATION_FAILURE/)
  await client.query('rollback')
  assert.deepEqual(await snapshot(client), before)
  await client.query('alter table public.agent_oauth_grants disable row level security')
  const drift = await snapshot(client)
  await assert.rejects(client.query(migration), /AGENT_OAUTH_TABLE_SECURITY_INVALID/)
  await client.query('rollback')
  assert.deepEqual(await snapshot(client), drift)
  await client.query('alter table public.agent_oauth_grants enable row level security')
  assert.deepEqual(await snapshot(client), before)
  if (backup) {
    const { admin, connect, bin, run, work, port, database } = backup
    const path = join(work, 'agent-before-scopes.dump')
    run(bin('pg_dump'), ['-h','127.0.0.1','-p',String(port),'-U','postgres','-Fc','-f',path,database])
    await admin.query('create database adventure_scope_restore')
    run(bin('pg_restore'), ['-h','127.0.0.1','-p',String(port),'-U','postgres','--exit-on-error','-d','adventure_scope_restore',path])
    const restored = await connect('adventure_scope_restore')
    assert.deepEqual(withoutScopeCheck(await snapshot(restored)), withoutScopeCheck(before))
    // The exact migration guard below verifies the logically equivalent restored CHECK.
    await restored.query(migration)
    assert.deepEqual(withoutScopeCheck(await snapshot(restored)), withoutScopeCheck(before))
    await create(scopes, restored)
    console.log('PASS: isolated pg_dump/pg_restore of pre-upgrade scope, rows, definitions, ACL/RLS and restored upgrade')
  }
  await client.query(migration)
  const after = await snapshot(client)
  assert.deepEqual(withoutScopeCheck(after), withoutScopeCheck(before))
  assert.notDeepEqual(after.constraints, before.constraints)
  await assert.rejects(client.query(migration), /AGENT_OAUTH_SCOPE_CHECK_UNEXPECTED/)
  await client.query('rollback')
  assert.deepEqual(await snapshot(client), after)
  const all = (await create(scopes)).rows[0].result
  assert.deepEqual(all.scopes, scopes)
  for (const scope of scopes) assert.deepEqual((await create([scope])).rows[0].result.scopes, [scope])
  for (const invalid of [[], [...scopes, scopes[0]], ['admin']]) await assert.rejects(create(invalid), { code: '23514' })
  const beforeDelete = await snapshot(client)
  assert.equal(beforeDelete.grants.filter(g => g.ownerId === owner || g.owner_id === owner).length, 9)
  await client.query('delete from auth.users where id=$1', [owner])
  await client.query('alter table public.agent_oauth_grants drop constraint unrelated_scope_example')
  console.log('PASS: old grant preserved, exact scope migration, all seven scopes, failure rollback, repeated migration rejected without effects')
}
