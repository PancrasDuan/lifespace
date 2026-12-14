import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:net'
import assert from 'node:assert/strict'
import pg from 'pg'
import { buildRecurringInstall } from '../../scripts/build-adventure-recurring-install.mjs'

const args = process.argv.slice(2)
const browser = args.includes('--browser')
const browserArgs = browser ? args.slice(args.indexOf('--browser') + 1) : []
if (args.some(arg => arg !== '--browser' && !/^--workers=\d+$/.test(arg)) || (!browser && args.length) || (browser && args[0] !== '--browser')) {
  throw new Error('周期专项只接受 --browser [--workers=N]；完整 Adventure 验收使用 npm run test:database')
}
const root = resolve(import.meta.dirname, '../..')
const bin = name => process.env.POSTGRES_BIN ? join(process.env.POSTGRES_BIN, name) : name
const work = await mkdtemp(join(tmpdir(), 'lifespace-recurring-'))
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG') && !/SUPABASE|ADVENTURE_/.test(k)))
const freePort = async () => {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}
const run = (name, args, options = {}) => {
  const r = spawnSync(name, args, { cwd: root, env, encoding: 'utf8', ...options })
  if (r.error || r.status !== 0) throw new Error(`${name} failed (${r.status}): ${r.error?.message || r.stderr}`)
  return r.stdout
}
const port = await freePort()
const config = { host: '127.0.0.1', port, user: 'postgres', database: 'postgres', password: '', ssl: false }
const clients = []
let rest, started = false
const connect = async database => {
  const c = new pg.Client({ ...config, database }); await c.connect(); clients.push(c); return c
}
try {
  await mkdir(join(root, '.cache'), { recursive: true })
  run(bin('initdb'), ['-D', work, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'])
  run(bin('pg_ctl'), ['-D', work, '-l', join(work, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -c unix_socket_directories=''`, '-w', 'start'])
  started = true
  const admin = await connect('postgres')
  const version = (await admin.query('show server_version')).rows[0].server_version
  assert.match(version, /^17\./)
  console.log(`PostgreSQL ${version}; isolated loopback cluster`)
  await admin.query('create role anon;create role authenticated;create role service_role bypassrls;')
  await admin.query('create database recurring_fresh')
  await admin.query('create database recurring_upgrade')
  const fresh = await connect('recurring_fresh')
  let upgrade = await connect('recurring_upgrade')
  const migration = await readFile(join(root, 'db/adventure/migrations/20261115082114_recurring_tasks.sql'), 'utf8')
  for (const c of [upgrade]) {
    await c.query('grant usage on schema public to service_role')
    for (const path of ['db/adventure/create-planning.sql', 'db/adventure/list-tasks.sql']) await c.query(await readFile(join(root, path), 'utf8'))
  }
  const owner = crypto.randomUUID()
  let command = async (c, owner, id, version, value) => (await c.query('select public.adventure_planning_command($1,$2,$3,$4) r', [owner,id,version,value])).rows[0].r
  const today = (await upgrade.query("select to_char(clock_timestamp() at time zone 'Asia/Shanghai','YYYY-MM-DD') d")).rows[0].d
  const oldEnvelope = { type: 'createTask', title: '保留一次性事实', description: '升级前', destination: '', plannedOn: today }
  const oldCreate = await command(upgrade,owner,'old-create-task',0,oldEnvelope)
  const oldComplete = await command(upgrade,owner,'old-complete-task',1,{type:'completeTask',id:oldCreate.result.entityId})
  // Preserve a frozen historical reward larger than today's fixed +1 rule.
  await upgrade.query(`update public.adventure_events set amount=7,calculation=jsonb_set(calculation,'{coefficient}','7'),
    snapshot=jsonb_set(snapshot,'{result}',jsonb_set(jsonb_set(jsonb_set(jsonb_set(snapshot->'result','{reward,amount}','7'),'{reward,calculation,coefficient}','7'),'{growthChange,xpDelta}','7'),'{growthChange,after}',public.adventure_growth($1,6,0))) where id=$2`,[owner,oldComplete.result.completionId])
  await upgrade.query('update public.adventure_accounts set total_xp=7 where owner_id=$1',[owner])
  const historicalReceipt=(await upgrade.query('select public.adventure_receipt_lookup($1,$2,$3) r',[owner,'old-complete-task',{type:'completeTask',id:oldCreate.result.entityId}])).rows[0].r
  const oldFixture={owner,envelope:{requestId:'old-complete-task',expectedVersion:1,command:{type:'completeTask',id:oldCreate.result.entityId}},receipt:historicalReceipt}
  // Produce a genuine retired-command receipt using the repository's legacy
  // fixture, migrate it to the current four-table model, and import only rows.
  await admin.query('create database recurring_legacy_receipt')
  const legacy=await connect('recurring_legacy_receipt')
  await legacy.query('grant usage on schema public to service_role')
  for(const path of ['tests/database/legacy-goal-migration/create-planning.sql','tests/database/legacy-goal-migration/list-tasks.sql']) await legacy.query(await readFile(join(root,path),'utf8'))
  const retiredOwner=crypto.randomUUID()
  const main=(await command(legacy,retiredOwner,'retired-main-create',0,{type:'createMainline',name:'历史方向'})).result.entityId
  const goal=(await command(legacy,retiredOwner,'retired-goal-create',1,{type:'createGoal',destination:main,title:'保留旧目标',standards:['标准']})).result.entityId
  const retiredCommand={type:'focusGoal',id:goal,focused:true}
  await command(legacy,retiredOwner,'retired-focus-command',2,retiredCommand)
  await legacy.query(await readFile(join(root,'db/adventure/migrations/20261111000000_goal_categories.sql'),'utf8'))
  const retiredReceipt=(await legacy.query('select public.adventure_receipt_lookup($1,$2,$3) r',[retiredOwner,'retired-focus-command',retiredCommand])).rows[0].r
  for(const table of ['adventure_accounts','adventure_goals','adventure_tasks','adventure_events']) {
    for(const row of (await legacy.query(`select to_jsonb(t) j from public.${table} t where owner_id=$1`,[retiredOwner])).rows)
      await upgrade.query(`insert into public.${table} select (jsonb_populate_record(null::public.${table},$1::jsonb)).*`,[row.j])
  }
  oldFixture.retired={owner:retiredOwner,envelope:{requestId:'retired-focus-command',expectedVersion:2,command:retiredCommand},receipt:retiredReceipt}
  const data = async c => (await c.query(`select jsonb_build_object('accounts',(select jsonb_agg(to_jsonb(t) order by owner_id) from public.adventure_accounts t),'goals',(select jsonb_agg(to_jsonb(t) order by id) from public.adventure_goals t),'tasks',(select jsonb_agg(to_jsonb(t)-'recurring_parent_id' order by id) from public.adventure_tasks t),'events',(select jsonb_agg(to_jsonb(t)-'recurring_parent_id' order by id) from public.adventure_events t)) r`)).rows[0].r
  const before = await data(upgrade)
  const failing = migration.replace("notify pgrst,'reload schema';", () => "do $$ begin raise exception 'TEST_UPGRADE_FAILURE'; end $$;")
  await assert.rejects(upgrade.query(failing), /TEST_UPGRADE_FAILURE/)
  await upgrade.query('rollback')
  assert.equal((await upgrade.query("select to_regclass('public.adventure_recurring_tasks') r")).rows[0].r,null)
  assert.deepEqual(await data(upgrade),before)
  await fresh.query('grant usage on schema public to service_role')
  const install=await buildRecurringInstall({ includeWriteActions: false })
  await assert.rejects(fresh.query(install.replace(/\ncommit;\n$/, () => "\ndo $$ begin raise exception 'TEST_INSTALL_FAILURE'; end $$;\ncommit;\n")),/TEST_INSTALL_FAILURE/)
  await fresh.query('rollback')
  assert.equal((await fresh.query("select to_regclass('public.adventure_accounts') r")).rows[0].r,null)
  await fresh.query(install)
  assert.equal((await fresh.query("select count(*)::integer r from pg_proc where pronamespace='public'::regnamespace and proname like 'adventure_test_%'")).rows[0].r,0)
  await upgrade.query(migration)
  assert.deepEqual(await data(upgrade),before)
  await assert.rejects(upgrade.query(migration),/RECURRING_ALREADY_INSTALLED/);await upgrade.query('rollback')
  assert.deepEqual(await data(upgrade),before)
  const schema = async c => (await c.query(`select jsonb_build_object(
    'functions',(select jsonb_agg(pg_get_functiondef(p.oid) order by p.proname,p.oid::regprocedure::text) from pg_proc p where (pronamespace='public'::regnamespace and proname like 'adventure_%') or pronamespace=to_regnamespace('adventure_private')),
    'constraints',(select jsonb_agg(jsonb_build_array(c.relname,k.conname,pg_get_constraintdef(k.oid)) order by c.relname,k.conname) from pg_constraint k join pg_class c on c.oid=k.conrelid where c.relnamespace='public'::regnamespace),
    'indexes',(select jsonb_agg(indexdef order by indexname) from pg_indexes where schemaname='public'),
    'permissions',(select jsonb_agg(jsonb_build_array(relname,relrowsecurity,relacl::text) order by relname) from pg_class where relnamespace='public'::regnamespace and relkind='r')) r`)).rows[0].r
  assert.deepEqual(await schema(fresh),await schema(upgrade))
  assert.deepEqual((await upgrade.query('select public.adventure_receipt_lookup($1,$2,$3) r',[owner,'old-create-task',oldEnvelope])).rows[0].r,oldCreate)
  console.log('PASS: empty install/nonempty upgrade equivalence, full old-row/receipt reconciliation, injected failure rollback, repeat rejected without effects')
  await (await import('./recurring-backup-restore.mjs')).verifyRecurringRestore({ admin, client: upgrade, connect, command, today, bin, run, work, port, migration })
  // Exercise P1 against both the previous schema and existing persisted facts.
  const actions = await readFile(join(root, 'db/adventure/migrations/20261130090000_adventure_write_actions.sql'), 'utf8')
  const currentFacts = async c => (await c.query(`select jsonb_build_object(
    'accounts',(select jsonb_agg(to_jsonb(t) order by owner_id) from public.adventure_accounts t),
    'goals',(select jsonb_agg(to_jsonb(t) order by id) from public.adventure_goals t),
    'tasks',(select jsonb_agg(to_jsonb(t) order by id) from public.adventure_tasks t),
    'events',(select jsonb_agg(to_jsonb(t) order by id) from public.adventure_events t),
    'parents',(select jsonb_agg(to_jsonb(t) order by id) from public.adventure_recurring_tasks t)) r`)).rows[0].r
  const recurringOwner = crypto.randomUUID()
  const oldParent = await command(upgrade, recurringOwner, 'old-recurring-create', 0, { type: 'createRecurringTask', title: '切换前周期', description: '', periodType: 'week', startOn: today, requiredCount: 1, destination: '', today })
  const oldRecurringCommand = { type: 'recordRecurringCompletion', id: oldParent.result.entityId, today }
  const oldRecurringReceipt = await command(upgrade, recurringOwner, 'old-recurring-complete', oldParent.version, oldRecurringCommand)
  const beforeActions = await currentFacts(upgrade)
  const previousFunctions = (await fresh.query(`select pg_get_functiondef(oid) definition,oid::regprocedure::text signature from pg_proc
    where pronamespace='public'::regnamespace and proname in ('adventure_planning_command','adventure_task_apply','adventure_goal_apply','adventure_lifecycle_apply','adventure_recurring_apply')`)).rows
  assert.equal(previousFunctions.length, 5)
  await assert.rejects(upgrade.query(actions.replace("notify pgrst,'reload schema';", () => "do $$ begin raise exception 'TEST_WRITE_UPGRADE_FAILURE'; end $$;")), /TEST_WRITE_UPGRADE_FAILURE/)
  await upgrade.query('rollback')
  assert.deepEqual(await currentFacts(upgrade), beforeActions)
  assert.ok((await upgrade.query("select to_regprocedure('public.adventure_planning_command(uuid,text,bigint,jsonb)') r")).rows[0].r)
  await upgrade.query(actions)
  await fresh.query(actions)
  assert.deepEqual(await currentFacts(upgrade), beforeActions)
  assert.deepEqual(await schema(fresh),await schema(upgrade))
  command = async (c, owner, id, version, value) => {
    const { type, ...payload } = value
    if (!/^[a-z]+(?:[A-Z][a-z]+)*$/.test(type)) throw new Error('Invalid test action')
    const rpc = 'adventure_' + type.replace(/[A-Z]/g, char => '_' + char.toLowerCase())
    return (await c.query(`select public.${rpc}($1,$2,$3,$4) r`, [owner,id,version,payload])).rows[0].r
  }
  assert.deepEqual(await command(upgrade, owner, 'old-complete-task', 0, oldFixture.envelope.command), historicalReceipt)
  assert.deepEqual(await command(upgrade, recurringOwner, 'old-recurring-complete', 0, oldRecurringCommand), oldRecurringReceipt)
  assert.deepEqual((await upgrade.query('select public.adventure_receipt_lookup($1,$2,$3) r', [recurringOwner, 'old-recurring-complete', oldRecurringCommand])).rows[0].r, oldRecurringReceipt)
  assert.deepEqual(await currentFacts(upgrade), beforeActions)
  await assert.rejects(upgrade.query(actions), /already exists/)
  await upgrade.query('rollback')
  assert.deepEqual(await currentFacts(upgrade), beforeActions)
  console.log('PASS: P1 function migration, no fact mutation, rollback/repeat and prior successful receipt')
  await (await import('../database/adventure-write-actions.mjs')).verifyWriteRollback({ client: fresh, actions, previousFunctions, command, today, assert, facts: currentFacts })
  await admin.query('create database adventure_actions_fresh')
  const actionsFresh=await connect('adventure_actions_fresh')
  await actionsFresh.query('grant usage on schema public to service_role')
  await actionsFresh.query(await buildRecurringInstall({ includeBoundary: false }))
  assert.deepEqual(await schema(actionsFresh), await schema(fresh))
  console.log('PASS: empty database install includes all P1 write actions')
  await (await import('../database/adventure-first-account-read.mjs')).verifyFirstAccountReads({client:upgrade,connect:()=>connect('recurring_upgrade'),command,today,assert})
  await (await import('../database/adventure-recurring.mjs')).verifyRecurring({client:upgrade,connect:()=>connect('recurring_upgrade'),command,today,assert,root})
  const textPolicy = await readFile(join(root,'db/adventure/migrations/20261202010000_adventure_text_policy.sql'),'utf8')
  const textResult=await (await import('../database/adventure-text-policy.mjs')).verifyTextPolicy({ client:upgrade,migration:textPolicy,command,today,assert,facts:currentFacts,
    reconnect:async previous=>{await previous.end();return connect('recurring_upgrade')} })
  upgrade=textResult.client
  oldFixture.wide=textResult.wide
  await actionsFresh.query(textPolicy)
  assert.deepEqual(await schema(actionsFresh), await schema(upgrade))
  const decisionPolicy=await readFile(join(root,'db/adventure/migrations/20261202020000_adventure_worker_decisions.sql'),'utf8')
  await (await import('../database/adventure-growth-boundary.mjs')).verifyGrowthBoundary({client:upgrade,migration:decisionPolicy,command,today,assert,facts:currentFacts})
  await actionsFresh.query(decisionPolicy)
  assert.deepEqual(await schema(actionsFresh),await schema(upgrade))
  // The default install builder is also replayed as one actual transaction.
  await admin.query('create database adventure_boundary_fresh')
  const boundaryFresh=await connect('adventure_boundary_fresh')
  await boundaryFresh.query('grant usage on schema public to service_role')
  await boundaryFresh.query(await buildRecurringInstall())
  assert.deepEqual(await schema(boundaryFresh),await schema(upgrade))
  console.log('PASS: current empty install and in-place #256/#259 schemas agree')
  // Final fixed transaction tests use the separate, fully migrated fresh DB.
  // They can control its synthetic server clock without touching HTTP fixtures.
  const finalReport=join(root,'.cache/recurring-final-boundary-report.json')
  await rm(finalReport, { force: true })
  run(process.execPath,['node_modules/vitest/vitest.mjs','run','tests/api/adventure-final-boundary-database.test.ts','--maxWorkers=1','--reporter=json',`--outputFile=${finalReport}`],{
    env:{...env,ADVENTURE_FINAL_DB_PORT:String(port)},stdio:'inherit',
  })
  const finalResult=JSON.parse(await readFile(finalReport,'utf8'))
  assert.equal(finalResult.numPassedTests,4);assert.equal(finalResult.numFailedTests,0);assert.equal(finalResult.numPendingTests,0)
  console.log('PASS: final RPC + actual Worker decision SQL 4 tests, 680 first-account reads, no mixed facts or skipped tests')

  // Rehearse restore of the exact current Adventure contract and preserved
  // facts after the new decision migration. Synthetic history only.
  const {createHash}=await import('node:crypto')
  for (const [version,sql] of [['20261130090000',actions],['20261202010000',textPolicy],['20261202020000',decisionPolicy]])
    await upgrade.query('insert into integration_history.migrations values($1,$2)',[version,createHash('sha256').update(sql).digest('hex')])
  const boundarySnapshot=async c=>({
    facts:await currentFacts(c), schema:await schema(c),
    metadata:(await c.query(`select jsonb_build_object(
      'functions',(select jsonb_agg(jsonb_build_array(oid::regprocedure::text,proacl::text,prosecdef,proconfig) order by oid::regprocedure::text)
        from pg_proc where (pronamespace='public'::regnamespace and proname like 'adventure_%') or pronamespace='adventure_private'::regnamespace),
      'triggers',(select jsonb_agg(jsonb_build_array(pg_get_triggerdef(oid),tgenabled) order by tgname) from pg_trigger where not tgisinternal),
      'schemas',(select jsonb_agg(jsonb_build_array(nspname,nspacl::text) order by nspname) from pg_namespace where nspname in ('public','adventure_private','integration_history')),
      'types',(select jsonb_agg(jsonb_build_array(typname,typacl::text) order by typname) from pg_type where typnamespace='adventure_private'::regnamespace),
      'history',(select jsonb_agg(to_jsonb(t) order by version) from integration_history.migrations t)) r`)).rows[0].r,
  })
  const boundaryBefore=await boundarySnapshot(upgrade)
  const backup=join(work,'adventure-boundary.dump')
  const args=['-h','127.0.0.1','-p',String(port),'-U','postgres']
  run(bin('pg_dump'),[...args,'-Fc','-f',backup,'recurring_upgrade'])
  await admin.query('create database adventure_boundary_restored')
  run(bin('pg_restore'),[...args,'--exit-on-error','--single-transaction','-d','adventure_boundary_restored',backup])
  const boundaryRestored=await connect('adventure_boundary_restored')
  assert.deepEqual(await boundarySnapshot(boundaryRestored),boundaryBefore)
  console.log('PASS: current Adventure #256/#259 synthetic backup restored; facts, functions, ACL/RLS, indexes, constraints, triggers, and synthetic migration history agree; cluster globals reused')
  // #249: the same real PostgREST instance serves Adventure and OAuth grants.
  for (const client of [upgrade, actionsFresh]) {
    await client.query('create schema auth; create table auth.users(id uuid primary key)')
    for (const path of ['db/agent/migrations/20261114130000_agent_oauth_grants.sql', 'db/agent/migrations/20261117000000_mcp_ledger_entries_read_scope.sql'])
      await client.query(await readFile(join(root, path), 'utf8'))
  }
  const scopeMigration = await readFile(join(root,'db/agent/migrations/20261201000000_mcp_adventure_scopes.sql'),'utf8')
  await actionsFresh.query(scopeMigration)
  await (await import('../database/adventure-mcp-scopes.mjs')).verifyAdventureMcpScopes(upgrade, scopeMigration,
    { admin, connect, bin, run, work, port, database: 'recurring_upgrade' })
  const scopeStructure = await readFile(join(root, 'db/agent/migrations/20261202000000_mcp_scope_structure.sql'), 'utf8')
  await actionsFresh.query(scopeStructure)
  await (await import('../database/mcp-scope-structure.mjs')).verifyMcpScopeStructure(upgrade, scopeStructure)
  // Historical grants regressions above; current HTTP/database flow has no old auth store.
  const retireOAuth = await readFile(join(root, 'db/agent/migrations/20261206000000_retire_agent_oauth_grants.sql'), 'utf8')
  await actionsFresh.query(retireOAuth)
  await upgrade.query(retireOAuth)
  await upgrade.query("insert into auth.users(id) values ('00000000-0000-4000-8000-000000000007'),('00000000-0000-4000-8000-000000000008')")
  await upgrade.query(await readFile(join(root,'tests/database/adventure-goal-model-history-seed.sql'),'utf8'))
  await upgrade.query(`create function pg_temp.fail_reschedule_http() returns trigger language plpgsql as $$ begin
    if new.kind='task_rescheduled' and new.snapshot->>'title'='reschedule-http-failpoint' then raise exception 'RESCHEDULE_HTTP_FAILPOINT';end if;return new;end $$;
    create trigger reschedule_http_failpoint before insert on public.adventure_events for each row execute function pg_temp.fail_reschedule_http()`)
  await upgrade.query(await readFile(join(root,'tests/database/fixtures/adventure-receipt-validation.sql'),'utf8'))
  const rpcPort = await freePort()
  rest = spawn(process.env.POSTGREST_BIN || 'postgrest', [], { cwd: work, env: { ...env,
    PGRST_DB_URI:`postgres://postgres@127.0.0.1:${port}/recurring_upgrade`,PGRST_DB_ANON_ROLE:'service_role',PGRST_DB_SCHEMAS:'public',
    PGRST_SERVER_HOST:'127.0.0.1',PGRST_SERVER_PORT:String(rpcPort),PGRST_LOG_LEVEL:'crit',
  },stdio:['ignore','ignore','pipe']})
  let restError='', spawnError;rest.on('error', error => { spawnError = error });rest.stderr.on('data',x=>{restError=(restError+x).slice(-1500)})
  const url=`http://127.0.0.1:${rpcPort}`
  let ready=false
  for(let i=0;i<50;i++) {
    try {if((await fetch(url,{signal:AbortSignal.timeout(500)})).ok){ready=true;break}}catch{}
    if(spawnError || rest.exitCode!==null || rest.signalCode!==null)break
    await new Promise(r=>setTimeout(r,100))
  }
  if(!ready)throw new Error(`PostgREST not ready: ${spawnError?.message || restError}`)
  const report=join(root,'.cache/recurring-http-report.json')
  // The common goal/task suites run once, on goal-model fresh + fact audit
  // via run-planning-database. These tests require recurring upgrade fixtures
  // or exercise distinct recovery, client-version and concurrency contracts.
  const suites = ['adventure-recurring', 'adventure-recovery', 'adventure-client-version', 'adventure-concurrency']
    .map(name => `tests/api/${name}-database.test.ts`)
  await rm(report, { force: true })
  let httpFailure
  try { run(process.execPath,['node_modules/vitest/vitest.mjs','run',...suites,'--maxWorkers=2','--reporter=json',`--outputFile=${report}`],{
    env:{...env,ADVENTURE_LOCAL_RPC_URL:url,ADVENTURE_RECURRING_OLD_RECEIPT:JSON.stringify(oldFixture)},stdio:'inherit',
  }) } catch(error) { httpFailure=error }
  const result=JSON.parse(await readFile(report,'utf8'))
  for (const file of result.testResults) for (const test of file.assertionResults) if(test.status==='failed') console.error(test.fullName, test.failureMessages.join('\n'))
  if(httpFailure) throw httpFailure
  assert.ok(result.numPassedTests>0)
  assert.equal(result.numFailedTests,0)
  assert.equal(result.numPendingTests,0)
  assert.equal(result.numPassedTests,result.numTotalTests)
  console.log(`PASS: real RPC + Worker HTTP ${result.numPassedTests} tests, 0 skipped`)
  if (browser) {
    const browserReport = join(root, '.cache/recurring-browser-report.json')
    await rm(browserReport, { force: true })
    run(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', 'adventure-recurring-database.spec.ts', 'adventure-recovery-database.spec.ts', 'adventure-client-version-database.spec.ts', 'adventure-concurrency-database.spec.ts', ...browserArgs, '--reporter=json', '--output=.cache/recurring-browser-results'], {
      env: { ...env, ADVENTURE_LOCAL_RPC_URL: url, PLAYWRIGHT_PORT: process.env.PLAYWRIGHT_PORT || '5231', PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || '.cache/playwright', PLAYWRIGHT_JSON_OUTPUT_FILE: browserReport }, stdio: 'inherit',
    })
    const browser = JSON.parse(await readFile(browserReport, 'utf8'))
    assert.ok(browser.stats.expected > 0)
    assert.equal(browser.stats.unexpected, 0)
    assert.equal(browser.stats.skipped, 0)
    assert.equal(browser.stats.flaky, 0)
    console.log(`PASS: real browser + Worker + RPC ${browser.stats.expected} tests, 0 skipped`)
  }
} finally {
  if(rest?.pid && rest.exitCode===null && rest.signalCode===null){rest.kill('SIGTERM');await once(rest,'exit')}
  for(const c of clients)await c.end().catch(()=>{})
  if(started) run(bin('pg_ctl'),['-D',work,'-m','immediate','-w','stop'])
  await rm(work,{recursive:true,force:true})
}
