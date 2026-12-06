import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import pg from 'pg'

// Run after the old OAuth migration/regression chain, against the disposable DB.
export async function verifyAgentOAuthRetirement(client, migration) {
  await client.query("set time zone 'UTC'; set search_path=pg_catalog,public")
  const owner = crypto.randomUUID()
  const grant = crypto.randomUUID()
  await client.query('insert into auth.users(id) values ($1)', [owner])
  await client.query('select public.agent_oauth_grant_create($1,$2,$3,$4,$5,$6,$7)',
    [grant, owner, 'synthetic-retirement', 'Synthetic', 'https://example.invalid/mcp', ['ledger:accounts:read'], createHash('sha256').update(grant).digest('hex')])
  const snapshot = async () => (await client.query(`select jsonb_build_object(
    'grants',(select jsonb_agg(to_jsonb(g) order by id) from public.agent_oauth_grants g),
    'functions',(select jsonb_agg(jsonb_build_array(pg_get_functiondef(p.oid),proacl::text) order by proname)
      from pg_proc p where pronamespace='public'::regnamespace and proname like 'agent_oauth_%'),
    'constraints',(select jsonb_agg(pg_get_constraintdef(oid) order by conname) from pg_constraint where conrelid='public.agent_oauth_grants'::regclass),
    'users',(select jsonb_agg(to_jsonb(u) order by id) from auth.users u)) value`)).rows[0].value
  const before = await snapshot()
  const digest = (await client.query(`select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(g) order by id),'[]'::jsonb)::text,'UTF8')),'hex') digest
    from public.agent_oauth_grants g`)).rows[0].digest
  // Compute the same canonical catalog snapshot used by the production guard.
  const catalogQuery = migration.split('-- archived catalog snapshot (also used by the isolated regression)')[1]
    .split('-- end archived catalog snapshot')[0]
  const catalogDigest = (await client.query(`select encode(sha256(convert_to(catalog::text,'UTF8')),'hex') digest from (${catalogQuery}) s`)).rows[0].digest
  const guarded = (value, catalog = catalogDigest) => migration.replace('begin;', `begin;\nset local lifespace.retired_oauth_backup_sha256 = '${value}';\nset local lifespace.retired_oauth_catalog_sha256 = '${catalog}';`)
  const reject = async (sql, expected) => {
    await assert.rejects(client.query(sql), expected)
    await client.query('rollback')
    assert.deepEqual(await snapshot(), before, 'failed retirement must preserve grants, functions and users')
  }
  await reject(guarded('0'.repeat(64)), /RETIRED_OAUTH_BACKUP_DRIFT/)
  await reject(guarded(digest, '0'.repeat(64)), /RETIRED_OAUTH_CATALOG_DRIFT/)
  await client.query("comment on function public.agent_oauth_grants_list(uuid,timestamptz,uuid) is 'synthetic catalog drift'")
  await reject(guarded(digest), /RETIRED_OAUTH_CATALOG_DRIFT/)
  await client.query('comment on function public.agent_oauth_grants_list(uuid,timestamptz,uuid) is null')
  // Only the local runner is allowed to call this helper. A competing reader
  // prevents the exclusive lock and the entire migration must roll back.
  assert(client.host === '127.0.0.1' || client.host.startsWith('/tmp/'))
  const locker = new pg.Client({ host: client.host, port: client.port, user: 'postgres', database: client.database, password: '', ssl: false })
  await locker.connect()
  try {
    await locker.query('begin; lock table public.agent_oauth_grants in access share mode')
    await reject(guarded(digest), { code: '55P03' })
  } finally { await locker.query('rollback'); await locker.end() }
  await client.query('create table public.retirement_fk_probe(id uuid references public.agent_oauth_grants(id))')
  await reject(guarded(digest), /RETIRED_OAUTH_UNEXPECTED_TABLE/)
  assert.equal((await client.query('select count(*)::int n from public.retirement_fk_probe')).rows[0].n, 0)
  await client.query('drop table public.retirement_fk_probe')
  await client.query('create sequence public.retirement_owned_probe owned by public.agent_oauth_grants.id')
  await reject(guarded(digest), /RETIRED_OAUTH_UNEXPECTED_OWNED_OBJECTS/)
  assert((await client.query("select to_regclass('public.retirement_owned_probe') relation")).rows[0].relation)
  await client.query('drop sequence public.retirement_owned_probe')
  await client.query('create function public.retirement_probe() returns bigint language sql as $$ select count(*) from public.AGENT_OAUTH_GRANTS $$')
  await reject(guarded(digest), /RETIRED_OAUTH_STILL_REFERENCED/)
  await client.query('drop function public.retirement_probe()')
  await client.query('create view public.retirement_probe as select id from public.agent_oauth_grants')
  await reject(guarded(digest), { code: '2BP01' })
  assert((await client.query('select count(*)::int n from public.retirement_probe')).rows[0].n > 0)
  await client.query('drop view public.retirement_probe')
  await client.query('grant execute on function public.agent_oauth_grants_list(uuid,timestamptz,uuid) to anon')
  await assert.rejects(client.query(guarded(digest)), /RETIRED_OAUTH_UNEXPECTED_FUNCTION_PERMISSIONS/)
  await client.query('rollback')
  await client.query('revoke execute on function public.agent_oauth_grants_list(uuid,timestamptz,uuid) from anon')
  assert.deepEqual(await snapshot(), before)
  // Passing the replacement as a string would interpret $$ in JS replacement.
  await reject(guarded(digest).replace("notify pgrst, 'reload schema';", () => "do $$ begin raise exception 'TEST_RETIREMENT_ROLLBACK'; end $$;"), /TEST_RETIREMENT_ROLLBACK/)
  await client.query(guarded(digest))
  assert.deepEqual(await client.query("select to_regclass('public.agent_oauth_grants') table_name, (select count(*)::int from pg_proc where pronamespace='public'::regnamespace and proname like 'agent_oauth_%') functions").then(r => r.rows[0]), { table_name: null, functions: 0 })
  assert.deepEqual((await client.query('select jsonb_agg(to_jsonb(u) order by id) users from auth.users u')).rows[0].users, before.users)
  console.log('PASS: retired OAuth grants/functions; digest, lock, dependency, permission and rollback guards; Auth users preserved')
}
