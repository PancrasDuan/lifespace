// One disposable database, the actual released install chains, then the
// five #251 migrations in their proposed production order. No external URL.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import pg from 'pg'
import { seedLedgerBoundaryHistory } from '../database/ledger-boundary.mjs'

const root = resolve(import.meta.dirname, '../..')
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')))
const bin = name => process.env.POSTGRES_BIN ? join(process.env.POSTGRES_BIN, name) : name
const work = await mkdtemp(join(tmpdir(), 'lifespace-governance-cutover-'))
const listener = createServer().listen(0, '127.0.0.1')
await once(listener, 'listening')
const port = listener.address().port
await new Promise(resolve => listener.close(resolve))
const run = (name, args) => {
  const result = spawnSync(bin(name), args, { env, stdio: ['ignore', 'ignore', 'inherit'], timeout: 30000 })
  assert.equal(result.status, 0, name + ' failed')
}
const connect = async database => {
  const client = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', database, password: '', ssl: false })
  await client.connect()
  return client
}
const baseline = [
  ...['create-ledger.sql', 'list-ledger.sql', 'refunds.sql', 'delete.sql', 'accounts.sql', 'account-entries.sql', 'transfers.sql',
    'migrations/20261105002135_remove_legacy_ledger_account_name_v1.sql', 'migrations/20261106000000_ledger_account_filter.sql'].map(file => 'ledger/' + file),
  ...['20261106031343_agent_access_bindings.sql', '20261114130000_agent_oauth_grants.sql', '20261115151152_retire_legacy_agent_bindings.sql',
    '20261117000000_mcp_ledger_entries_read_scope.sql', '20261201000000_mcp_adventure_scopes.sql'].map(file => 'agent/migrations/' + file),
  ...['create-planning.sql', 'list-tasks.sql', 'migrations/20261115082114_recurring_tasks.sql', 'migrations/20261130090000_adventure_write_actions.sql'].map(file => 'adventure/' + file),
  'token/migrations/20261115152721_token_backend.sql', 'token/migrations/20261115172408_token_registration_inspection.sql',
]
const migrations = [
  'agent/migrations/20261202000000_mcp_scope_structure.sql',
  'ledger/migrations/20261202000100_ledger_parameter_boundary.sql',
  'ledger/migrations/20261202000200_ledger_action_boundary.sql',
  'adventure/migrations/20261202010000_adventure_text_policy.sql',
  'adventure/migrations/20261202020000_adventure_worker_decisions.sql',
]
const tables = [
  'public.ledger_owner_revision', 'public.ledger_entries', 'public.ledger_accounts', 'public.ledger_balance_adjustments',
  'public.agent_oauth_grants', 'public.adventure_accounts', 'public.adventure_goals', 'public.adventure_tasks',
  'public.adventure_events', 'public.adventure_recurring_tasks', 'token_private.devices', 'token_private.registrations',
  'token_private.rate_limits', 'token_private.rollups', 'token_private.models',
]
const inventory = async client => (await client.query(`select
  (select jsonb_agg(n.nspname||'.'||c.relname order by n.nspname,c.relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where c.relkind='r' and (n.nspname='token_private' or (n.nspname='public' and c.relname ~ '^(ledger_|adventure_|agent_oauth_)'))) tables,
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('token_private','adventure_private') or (n.nspname='public' and p.proname ~ '^(ledger_|adventure_|agent_oauth_|token_)')) functions`)).rows[0]
const facts = async (client, selected = tables) => {
  const result = {}
  for (const table of selected) {
    const { rows } = await client.query(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]'::jsonb) facts from ${table} t`)
    result[table] = rows[0].facts
  }
  return result
}
const tokenCatalog = async client => (await client.query(`select jsonb_build_object(
  'tables',(select jsonb_agg(jsonb_build_array(c.relname,c.relrowsecurity,c.relforcerowsecurity,coalesce(c.relacl,acldefault('r',c.relowner))::text,c.relowner::regrole::text) order by c.relname)
    from pg_class c where c.relnamespace='token_private'::regnamespace and c.relkind='r'),
  'columns',(select jsonb_agg(jsonb_build_array(c.relname,a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attacl::text,pg_get_expr(d.adbin,d.adrelid)) order by c.relname,a.attnum)
    from pg_class c join pg_attribute a on a.attrelid=c.oid left join pg_attrdef d on d.adrelid=c.oid and d.adnum=a.attnum
    where c.relnamespace='token_private'::regnamespace and c.relkind='r' and a.attnum>0 and not a.attisdropped),
  'constraints',(select jsonb_agg(jsonb_build_array(c.relname,k.conname,pg_get_constraintdef(k.oid)) order by c.relname,k.conname)
    from pg_constraint k join pg_class c on c.oid=k.conrelid where c.relnamespace='token_private'::regnamespace),
  'indexes',(select jsonb_agg(jsonb_build_array(c.relname,i.relname,pg_get_indexdef(i.oid),x.indisvalid,x.indisready) order by c.relname,i.relname)
    from pg_index x join pg_class c on c.oid=x.indrelid join pg_class i on i.oid=x.indexrelid where c.relnamespace='token_private'::regnamespace),
  'functions',(select jsonb_agg(jsonb_build_array(p.oid::regprocedure::text,pg_get_functiondef(p.oid),coalesce(p.proacl,acldefault('f',p.proowner))::text,p.proowner::regrole::text) order by p.oid::regprocedure::text)
    from pg_proc p where p.pronamespace='token_private'::regnamespace or (p.pronamespace='public'::regnamespace and p.proname like 'token\\_%' escape '\\'))
) catalog`)).rows[0].catalog
const remainingRoutines = async client => (await client.query(`select n.nspname, p.oid::regprocedure::text signature,
  pg_get_functiondef(p.oid) definition, p.proowner::regrole::text owner, p.proacl::text acl
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','adventure_private','token_private') and p.prokind in ('f','p','w')
    and not (n.nspname='public' and p.proname like 'agent_oauth_%')
  order by n.nspname, signature`)).rows
const apply = async (client, path) => client.query(await readFile(join(root, 'db', path), 'utf8'))
let db, restored, running = false
try {
  run('initdb', ['-D', work, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'])
  run('pg_ctl', ['-D', work, '-l', join(work, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -c unix_socket_directories=''`, '-w', 'start'])
  running = true
  db = await connect('postgres')
  assert.match((await db.query('show server_version')).rows[0].server_version, /^17\./)
  await db.query('create role anon; create role authenticated; create role service_role bypassrls; grant usage on schema public to service_role; create schema auth; create table auth.users(id uuid primary key); create schema extensions')
  for (const path of baseline) await apply(db, path)
  await seedLedgerBoundaryHistory(db)
  const owner = crypto.randomUUID(), grant = crypto.randomUUID()
  await db.query('insert into auth.users(id) values($1)', [owner])
  await db.query('select public.agent_oauth_grant_create($1,$2,$3,$4,$5,$6,$7)', [grant, owner, 'synthetic-client', 'Synthetic client', 'https://example.invalid/mcp', ['ledger:accounts:read'], 'a'.repeat(64)])
  const goal = { title: '合成历史目标', standards: ['完成'] }
  await db.query('select public.adventure_create_goal($1,$2,0,$3)', [owner, 'cutover-old-goal', goal])
  await db.query("insert into token_private.rate_limits(key,started_at,count) values('cutover-synthetic',clock_timestamp(),1)")
  const before = await facts(db), tokenBefore = await tokenCatalog(db), beforeInventory = await inventory(db)
  assert.deepEqual([...beforeInventory.tables].sort(), [...tables].sort())
  // One consistent pre-cutover backup, restored into an isolated database
  // with the same synthetic cluster globals; never a production backup.
  const args = ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres']
  const backup = join(work, 'cutover.dump')
  run('pg_dump', [...args, '-Fc', '-f', backup, 'postgres'])
  await db.query('create database cutover_restored')
  run('pg_restore', [...args, '--exit-on-error', '--single-transaction', '-d', 'cutover_restored', backup])
  restored = await connect('cutover_restored')
  for (const database of ['postgres', 'cutover_restored']) {
    let client = database === 'postgres' ? db : restored
    assert.deepEqual(await facts(client), before)
    assert.deepEqual(await tokenCatalog(client), tokenBefore)
    for (const path of migrations) {
      await apply(client, path)
      assert.deepEqual(await facts(client), before, path + ' modified existing business rows')
      assert.deepEqual(await tokenCatalog(client), tokenBefore, path + ' modified Token contract')
      assert.deepEqual([...(await inventory(client)).tables].sort(), [...tables].sort())
      if (path.includes('adventure_text_policy')) {
        // Mirror the required reconnect after the title type changes.
        await client.end()
        client = await connect(database)
        if (database === 'postgres') db = client
        else restored = client
      }
    }
  }
  const finalInventory = await inventory(db)
  assert.deepEqual(await inventory(restored), finalInventory)
  // #263 follows all historical governance checks, preserving every other fact,
  // Auth UUID and device contract in both the original and restored database.
  const { ['public.agent_oauth_grants']: retiredGrants, ...preserved } = before
  assert(retiredGrants.length > 0)
  for (const client of [db, restored]) {
    const users = (await client.query('select jsonb_agg(to_jsonb(u) order by id) value from auth.users u')).rows[0].value
    const routines = await remainingRoutines(client)
    await apply(client, 'agent/migrations/20261206000000_retire_agent_oauth_grants.sql')
    assert.deepEqual(await facts(client, Object.keys(preserved)), preserved)
    assert.deepEqual(await remainingRoutines(client), routines)
    assert.deepEqual(await tokenCatalog(client), tokenBefore)
    assert.deepEqual((await client.query('select jsonb_agg(to_jsonb(u) order by id) value from auth.users u')).rows[0].value, users)
    assert.deepEqual(await inventory(client), { tables: finalInventory.tables.filter(t => t !== 'public.agent_oauth_grants'), functions: finalInventory.functions - 5 })
  }
  console.log('PASS: #263 final schema removed only old OAuth objects; all other facts, Auth UUIDs, RPC definitions/ACLs and Token contract preserved')
  console.log('PASS: all five governance migrations, in order, on one PG17 baseline and its restored backup; 15 tables preserved, Token catalog unchanged')
  console.log('Current repository PG function signatures:', beforeInventory.functions, '->', finalInventory.functions)
} finally {
  await restored?.end()
  await db?.end()
  if (running) run('pg_ctl', ['-D', work, '-m', 'fast', '-w', 'stop'])
  await rm(work, { recursive: true, force: true })
}
