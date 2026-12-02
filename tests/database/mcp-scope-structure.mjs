import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import pg from 'pg'

// Only called on a disposable local PostgreSQL database, after the historical
// four- and seven-scope migrations and their original regression tests.
const snapshot = async client => (await client.query(`select jsonb_build_object(
  'grants',(select coalesce(jsonb_agg(to_jsonb(g) order by id),'[]') from public.agent_oauth_grants g),
  'constraints',(select jsonb_agg(jsonb_build_array(conname,pg_get_constraintdef(oid),convalidated) order by conname)
    from pg_constraint where conrelid='public.agent_oauth_grants'::regclass),
  'acl',(select jsonb_build_array(pg_get_userbyid(relowner),coalesce(relacl,acldefault('r',relowner))::text,relrowsecurity,relforcerowsecurity)
    from pg_class where oid='public.agent_oauth_grants'::regclass),
  'columns',(select jsonb_agg(jsonb_build_array(attname,atttypid::regtype::text,attnotnull,attacl::text,
      pg_get_expr(d.adbin,d.adrelid)) order by attnum)
    from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
    where attrelid='public.agent_oauth_grants'::regclass and attnum>0 and not attisdropped),
  'policies',(select coalesce(jsonb_agg(to_jsonb(p) order by policyname),'[]') from pg_policies p
    where schemaname='public' and tablename='agent_oauth_grants'),
  'functions',(select jsonb_agg(jsonb_build_array(p.oid::regprocedure::text,pg_get_userbyid(proowner),pg_get_functiondef(p.oid),proacl::text)
    order by proname) from pg_proc p where pronamespace='public'::regnamespace and proname like 'agent_oauth_%'),
  'indexes',(select jsonb_agg(indexdef order by indexname) from pg_indexes
    where schemaname='public' and tablename='agent_oauth_grants')
) value`)).rows[0].value
const withoutScopeCheck = value => ({ ...value, constraints: value.constraints.filter(([name]) => name !== 'agent_oauth_grants_scopes_check') })

export async function verifyMcpScopeStructure(client, migration) {
  const owner = crypto.randomUUID()
  const resource = 'https://synthetic.example.invalid/api/agent/mcp'
  await client.query('insert into auth.users(id) values ($1)', [owner])
  const create = async (scopes) => {
    const id = crypto.randomUUID()
    const hash = createHash('sha256').update(id).digest('hex')
    return (await client.query('select public.agent_oauth_grant_create($1,$2,$3,$4,$5,$6::text[],$7) r',
      [id, owner, 'synthetic-client', 'Synthetic', resource, scopes, hash])).rows[0].r
  }
  const check = (id, p, consume) => client.query('select public.agent_oauth_grant_check($1,$2,$3,$4,$5,$6) r',
    [id, owner, 'synthetic-client', resource, p, consume]).then(result => result.rows[0].r)
  const revoke = id => client.query('select public.agent_oauth_grant_revoke($1,$2) r', [id, owner]).then(result => result.rows[0].r)
  const old = await create(['ledger:accounts:read', 'adventure:read'])
  const revoked = await create(['ledger:refunds:create'])
  assert.ok(await check(old.id, 'synthetic-provider', true))
  assert.ok(await revoke(revoked.id))
  const duplicate = await create(['adventure:read', 'adventure:read'])
  const abnormal = await snapshot(client)
  await assert.rejects(client.query(migration), /AGENT_OAUTH_SCOPE_HISTORY_INVALID/)
  await client.query('rollback')
  assert.deepEqual(await snapshot(client), abnormal)
  // Remove only the deliberately constructed fixture, before the actual upgrade.
  await client.query('delete from public.agent_oauth_grants where id=$1', [duplicate.id])
  const nonstandard = await create('[0:0]={adventure:read}')
  const malformed = await snapshot(client)
  await assert.rejects(client.query(migration), { code: '23514' })
  await client.query('rollback')
  assert.deepEqual(await snapshot(client), malformed)
  await client.query('delete from public.agent_oauth_grants where id=$1', [nonstandard.id])

  const before = await snapshot(client)
  const rejectDrift = async (change, restore) => {
    await client.query(change)
    const drift = await snapshot(client)
    await assert.rejects(client.query(migration), /AGENT_OAUTH_BASELINE_DRIFT/)
    await client.query('rollback')
    assert.deepEqual(await snapshot(client), drift)
    await client.query(restore)
    assert.deepEqual(await snapshot(client), before)
  }
  await rejectDrift('alter table public.agent_oauth_grants add constraint unrelated_scope_structure_test check (client_name is not null)',
    'alter table public.agent_oauth_grants drop constraint unrelated_scope_structure_test')
  await rejectDrift('alter table public.agent_oauth_grants drop constraint agent_oauth_grants_client_name_check; alter table public.agent_oauth_grants add constraint agent_oauth_grants_client_name_check check (char_length(client_name) <= 199)',
    'alter table public.agent_oauth_grants drop constraint agent_oauth_grants_client_name_check; alter table public.agent_oauth_grants add constraint agent_oauth_grants_client_name_check check (char_length(client_name) <= 200)')
  await rejectDrift("alter table public.agent_oauth_grants alter column expires_at set default (now() + interval '31 days')",
    "alter table public.agent_oauth_grants alter column expires_at set default (now() + interval '30 days')")
  const helper = (await client.query("select pg_get_functiondef('public.agent_oauth_grant_json(public.agent_oauth_grants)'::regprocedure) source")).rows[0].source
  await rejectDrift(helper.replace('select jsonb_build_object', 'select /* isolated drift fixture */ jsonb_build_object'), helper)
  await client.query('create role synthetic_scope_drift')
  try {
    await rejectDrift('alter function public.agent_oauth_grant_json(public.agent_oauth_grants) owner to synthetic_scope_drift',
      'alter function public.agent_oauth_grant_json(public.agent_oauth_grants) owner to postgres')
    await rejectDrift('grant execute on function public.agent_oauth_grant_json(public.agent_oauth_grants) to synthetic_scope_drift',
      'revoke execute on function public.agent_oauth_grant_json(public.agent_oauth_grants) from synthetic_scope_drift')
    await rejectDrift('alter table public.agent_oauth_grants owner to synthetic_scope_drift',
      'alter table public.agent_oauth_grants owner to postgres')
  } finally { await client.query('drop role synthetic_scope_drift') }
  // Competing local work must be drained; a locked migration times out and
  // leaves both the original constraint and history unchanged.
  assert.equal(client.host, '127.0.0.1')
  const locker = new pg.Client({ host: '127.0.0.1', port: client.port, user: 'postgres',
    database: client.database, password: '', ssl: false })
  await locker.connect()
  try {
    await locker.query('begin; lock table public.agent_oauth_grants in access share mode')
    await assert.rejects(client.query(migration), { code: '55P03' })
    await client.query('rollback')
    assert.deepEqual(await snapshot(client), before)
  } finally { await locker.query('rollback'); await locker.end() }
  const injected = migration.replace("notify pgrst, 'reload schema';", () => "do $$ begin raise exception 'TEST_SCOPE_STRUCTURE_ROLLBACK'; end $$;")
  await assert.rejects(client.query(injected), /TEST_SCOPE_STRUCTURE_ROLLBACK/)
  await client.query('rollback')
  assert.deepEqual(await snapshot(client), before)
  await rejectDrift('alter table public.agent_oauth_grants disable row level security',
    'alter table public.agent_oauth_grants enable row level security')
  await rejectDrift('grant select(scopes) on public.agent_oauth_grants to anon',
    'revoke select(scopes) on public.agent_oauth_grants from anon')
  // A change injected only after replacing the CHECK must also abort before
  // commit, without changing the old definition or unrelated objects.
  const postDrift = migration.replace('    end if;\n  end loop;', "      alter table public.agent_oauth_grants alter column expires_at set default now();\n    end if;\n  end loop;")
  assert.notEqual(postDrift, migration)
  await assert.rejects(client.query(postDrift), /AGENT_OAUTH_BASELINE_DRIFT/)
  await client.query('rollback')
  assert.deepEqual(await snapshot(client), before)

  await client.query(migration)
  const after = await snapshot(client)
  assert.deepEqual(withoutScopeCheck(after), withoutScopeCheck(before))
  assert.notDeepEqual(before.constraints, after.constraints)
  await assert.rejects(client.query(migration), /AGENT_OAUTH_SCOPE_CHECK_UNEXPECTED/)
  await client.query('rollback')
  assert.deepEqual(await snapshot(client), after)
  for (const invalid of [[], [null], [''], ['Uppercase'], ['a b'], ['a,b'], ['a\n'], ['字'], ['a'.repeat(65)],
    Array(33).fill('synthetic'), '{{synthetic},{structure}}', '[0:0]={synthetic}']) {
    await assert.rejects(create(invalid), { code: '23514' })
  }
  // A structurally valid test-only identifier is not a published permission.
  // Demonstrate capacity without introducing a new application scope or RPC.
  const max = Array.from({ length: 32 }, (_, i) => 's' + String(i).padStart(2, '0') + 'x'.repeat(61))
  assert.deepEqual((await create(max)).scopes, max)
  assert.deepEqual((await create(['synthetic:scope'])).scopes, ['synthetic:scope'])
  assert.deepEqual((await create(['synthetic:scope', 'synthetic:scope'])).scopes, ['synthetic:scope', 'synthetic:scope'])
  assert.equal(await check(old.id, 'synthetic-provider', true), null)
  assert.ok(await check(old.id, 'synthetic-provider', false))
  assert.equal(await check(revoked.id, 'synthetic-provider', false), null)
  assert.equal((await revoke(revoked.id)).revokedAt, (await revoke(revoked.id)).revokedAt)
  await client.query('delete from auth.users where id=$1', [owner])
  console.log('PASS: scope structure migration, exact catalog baseline/recheck, drift refusal, immutable history, transaction rollback, structural capacity and retained code/revoke semantics')
}
