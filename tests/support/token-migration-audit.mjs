import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import pg from 'pg'

// Retirement migration + complete database backup/restore in this run's cluster.
// The existing-app fixture uses actual ledger and OAuth DDL, never a remote URL.
export async function auditTokenMigrations(admin, url, files, work, bin) {
  const command = async (name, args) => {
    const child = spawn(bin(name), args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''; child.stdout.on('data', c => output += c); child.stderr.on('data', c => output += c)
    const [code] = await once(child, 'exit')
    if (code !== 0) throw Error(`${name} failed (${code}): ${output.slice(-500)}`)
  }
  const connection = name => { const u = new URL(url); u.pathname = '/' + name; return u.href }
  const auditACL = async db => {
    const rls = (await db.query("select c.relname,c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='token_private' and c.relkind='r' order by c.relname")).rows
    assert.deepEqual(rls.map(r => r.relname), ['tokscale_daily_activity', 'tokscale_daily_clients', 'tokscale_devices'])
    assert.equal((await db.query("select * from pg_proc where pronamespace='token_private'::regnamespace")).rowCount, 0)
    assert(rls.every(r => r.relrowsecurity))
    const functions = (await db.query("select p.proname,p.prosecdef,p.proconfig,has_function_privilege('anon',p.oid,'execute') anon,has_function_privilege('authenticated',p.oid,'execute') authenticated,has_function_privilege('service_role',p.oid,'execute') service from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (p.proname like 'token_%' or p.proname like 'tokscale_%') order by p.proname")).rows
    assert.deepEqual(functions.filter(f => f.anon).map(f => f.proname), [])
    assert(functions.every(f => !f.authenticated && f.proconfig?.includes('search_path=""')))

    assert.deepEqual(functions.map(f => f.proname), ['tokscale_dashboard_read', 'tokscale_submit_upsert'])
    assert(functions.every(f => f.service && f.prosecdef && !f.anon && !f.authenticated))
    const grants = await db.query(`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
      cross join lateral aclexplode(c.relacl) a
      where n.nspname='token_private' and c.relname like 'tokscale_%'
      and a.grantee in (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)`)
    assert.equal(grants.rowCount, 0)
    const permissions = (await db.query("select has_schema_privilege(role,'token_private','usage') allowed from unnest(array['anon','authenticated','service_role']) role")).rows
    assert(permissions.every(p => !p.allowed))
    return { rls, functions, permissions }
  }
  await admin.query('create database token_compat'); await admin.query('create database token_restore')
  const db = new pg.Client({ connectionString: connection('token_compat') }); await db.connect()
  const restored = new pg.Client({ connectionString: connection('token_restore') }); await restored.connect()
  try {
    await db.query('create schema auth; create table auth.users(id uuid primary key); create schema extensions;')
    for (const file of ['db/ledger/create-ledger.sql', 'db/agent/migrations/20261106031343_agent_access_bindings.sql', 'db/agent/migrations/20261114130000_agent_oauth_grants.sql', 'db/agent/migrations/20261117000000_mcp_ledger_entries_read_scope.sql', 'db/agent/migrations/20261115151152_retire_legacy_agent_bindings.sql']) await db.query(await readFile(file, 'utf8'))
    await db.query("insert into auth.users values('00000000-0000-4000-8000-000000000219'); insert into public.ledger_owner_revision(owner_id,revision) values('00000000-0000-4000-8000-000000000219',7)")
    const before = (await db.query('select row_to_json(t) v from public.ledger_owner_revision t')).rows
    const facts = async client => {
      const tables = []
      for (const table of ['devices', 'daily_clients', 'daily_activity']) {
        tables.push((await client.query('select * from token_private.tokscale_' + table)).rows)
      }
      return tables
    }
    let baseline
    for (const file of files) {
      if (file.endsWith('_tokscale_dashboard.sql')) {
        await db.query(`select public.tokscale_submit_upsert('test',null,null,null,
          '[{"date":"2026-01-01","client":"a","models":[{"modelId":"test"}]}]',
          '[{"date":"2026-01-01","active_time_ms":71}]')`)
        baseline = await facts(db)
      }
      await db.query(await readFile(join('db/token/migrations', file), 'utf8'))
    }
    assert.deepEqual(await facts(db), baseline)
    assert.deepEqual((await db.query('select row_to_json(t) v from public.ledger_owner_revision t')).rows, before)
    assert.equal((await db.query("select to_regclass('public.agent_identity_bindings') old,to_regclass('public.agent_oauth_grants') oauth")).rows[0].old, null)
    const acl = await auditACL(db)
    // The dump includes schema, functions, constraints, RLS, ACLs and data. No
    // --no-acl/--no-owner shortcut; harness roles are present in both databases.
    const backup = join(work, 'compat.dump')
    await command('pg_dump', ['--format=custom', '--file', backup, connection('token_compat')])
    await command('pg_restore', ['--exit-on-error', '--dbname', connection('token_restore'), backup])
    assert.deepEqual(await auditACL(restored), acl)
    assert.deepEqual((await restored.query('select row_to_json(t) v from public.ledger_owner_revision t')).rows, before)
    assert.deepEqual(await facts(restored), baseline)
    assert((await restored.query("select to_regprocedure('public.agent_oauth_grants_list(uuid,timestamp with time zone,uuid)') fn")).rows[0].fn)
    assert.equal((await restored.query("select count(*)::int n from pg_constraint where conrelid='public.agent_oauth_grants'::regclass and contype='c' and pg_get_constraintdef(oid) like '%ledger:entries:read%'")).rows[0].n, 1)
    console.log('Token migration audit: empty baseline + compatible ledger/OAuth/retired-bindings state; existing facts preserved; full database dump restored with data, functions, RLS and ACLs (existing harness roles).')
  } finally { await db.end(); await restored.end() }
}
