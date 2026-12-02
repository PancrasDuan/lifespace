import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { seedLedgerBoundaryHistory } from '../database/ledger-boundary.mjs'

// Restore rehearsal only: always creates a disposable loopback PG cluster.
// No database URL, external account, or production configuration is accepted.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const binary = n => process.env.POSTGRES_BIN ? join(process.env.POSTGRES_BIN,n) : n
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('PG')))
const work=await fs.mkdtemp(join(tmpdir(),'lifespace-ledger-restore-'))
const source=createServer(); source.listen(0,'127.0.0.1'); await once(source,'listening')
const port=source.address().port; await new Promise(resolve=>source.close(resolve))
function run(tool,args) {
  const r=spawnSync(binary(tool),args,{env:cleanEnv,stdio:['ignore','ignore','inherit'],timeout:30000})
  assert.equal(r.status,0,tool+' failed')
}
const connect=async database=>{const c=new pg.Client({host:'127.0.0.1',port,database,user:'postgres',password:'',ssl:false});await c.connect();return c}
let old, restored, running=false
const dataQuery=`select jsonb_build_object(
 'owners',(select jsonb_agg(to_jsonb(t) order by owner_id) from ledger_owner_revision t),
 'accounts',(select jsonb_agg(to_jsonb(t) order by id) from ledger_accounts t),
 'entries',(select jsonb_agg(to_jsonb(t) order by id) from ledger_entries t),
 'adjustments',(select jsonb_agg(to_jsonb(t) order by id) from ledger_balance_adjustments t)) data`
const catalogQuery=`with tables as (select c.* from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname in ('ledger_owner_revision','ledger_accounts','ledger_entries','ledger_balance_adjustments')), facts as (
 select 'table:'||relname k,jsonb_build_array(relrowsecurity,relforcerowsecurity,pg_get_userbyid(relowner),
  (select jsonb_agg(jsonb_build_array(role_name,has_table_privilege(role_name,t.oid,'SELECT'),has_table_privilege(role_name,t.oid,'INSERT'),has_table_privilege(role_name,t.oid,'UPDATE'),has_table_privilege(role_name,t.oid,'DELETE'),has_table_privilege(role_name,t.oid,'TRUNCATE'),has_table_privilege(role_name,t.oid,'REFERENCES'),has_table_privilege(role_name,t.oid,'TRIGGER')) order by role_name) from unnest(array['postgres','anon','authenticated','service_role']) role_name)) v from tables t
 union all select 'column:'||t.relname||':'||a.attname, jsonb_build_array(format_type(a.atttypid,a.atttypmod),a.attnotnull,pg_get_expr(d.adbin,d.adrelid)) from tables t join pg_attribute a on a.attrelid=t.oid and a.attnum>0 and not a.attisdropped left join pg_attrdef d on d.adrelid=t.oid and d.adnum=a.attnum
 union all select 'constraint:'||t.relname||':'||c.conname, jsonb_build_array(case when c.conname='ledger_balance_adjustments_check' then regexp_replace(pg_get_constraintdef(c.oid),'[()]','','g') else pg_get_constraintdef(c.oid) end,c.convalidated,c.condeferrable,c.condeferred) from tables t join pg_constraint c on c.conrelid=t.oid
 union all select 'index:'||t.relname||':'||i.relname,jsonb_build_array(pg_get_indexdef(x.indexrelid), x.indisvalid,x.indisready) from tables t join pg_index x on x.indrelid=t.oid join pg_class i on i.oid=x.indexrelid
 union all select 'trigger:'||t.relname||':'||g.tgname,jsonb_build_array(pg_get_triggerdef(g.oid),g.tgenabled) from tables t join pg_trigger g on g.tgrelid=t.oid and not g.tgisinternal
 union all select 'function:'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')',jsonb_build_array(pg_get_functiondef(p.oid),p.proacl::text,pg_get_userbyid(p.proowner)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'ledger_%'
 ) select jsonb_object_agg(k,v) catalog from facts`
try {
  run('initdb',['-D',work,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8'])
  run('pg_ctl',['-D',work,'-l',join(work,'pg.log'),'-o',`-h 127.0.0.1 -p ${port} -c unix_socket_directories=''`,'-w','-t','15','start']);running=true
  old=await connect('postgres')
  assert.match((await old.query('show server_version')).rows[0].server_version, /^17\./)
  await old.query('create role anon; create role authenticated; create role service_role bypassrls; grant usage on schema public to service_role;')
  for(const p of ['create-ledger.sql','list-ledger.sql','refunds.sql','delete.sql','accounts.sql','account-entries.sql','transfers.sql','migrations/20261105002135_remove_legacy_ledger_account_name_v1.sql','migrations/20261106000000_ledger_account_filter.sql'])await old.query(await fs.readFile(join(root,'db/ledger',p),'utf8'))
  const fixture=await seedLedgerBoundaryHistory(old)
  const before=(await old.query(dataQuery)).rows[0].data
  // pg_restore may omit an explicit owner-only ACL in favor of its identical
  // default effective privileges and flatten the old all-AND balance CHECK.
  // Compare effective ACLs and only that specific equivalent CHECK notation.
  const catalog=(await old.query(catalogQuery)).rows[0].catalog
  const archive=join(work,'ledger-baseline.dump')
  run('pg_dump',['-h','127.0.0.1','-p',String(port),'-U','postgres','-d','postgres','-Fc','-f',archive])
  // Prove the actual old backup restores into a different disposable database,
  // after the source has already been migrated to the incompatible contract.
  for (const p of ['20261202000100_ledger_parameter_boundary.sql','20261202000200_ledger_action_boundary.sql'])await old.query(await fs.readFile(join(root,'db/ledger/migrations',p),'utf8'))
  await old.query('create database ledger_restore_probe')
  run('pg_restore',['-h','127.0.0.1','-p',String(port),'-U','postgres','-d','ledger_restore_probe','--exit-on-error',archive])
  restored=await connect('ledger_restore_probe')
  assert.deepEqual((await restored.query(dataQuery)).rows[0].data,before)
  const after=(await restored.query(catalogQuery)).rows[0].catalog
  assert.deepEqual(Object.keys(after).sort(),Object.keys(catalog).sort())
  for(const key of Object.keys(catalog)) assert.equal(JSON.stringify(after[key]),JSON.stringify(catalog[key]),'catalog difference: '+key)
  for(const {name,args,result} of fixture.replay) {
    const got=(await restored.query(`select public.${name}(${[fixture.owner,...args].map((_,i)=>'$'+(i+1)).join(',')}) r`,[fixture.owner,...args])).rows[0].r
    const expected={...result,version:fixture.before.revision.revision}
    if(name==='ledger_refund'||name==='ledger_transfer')expected.deleted=true
    assert.deepEqual(got,expected)
  }
  assert.deepEqual((await restored.query(dataQuery)).rows[0].data,before)
  console.log('通过：隔离 Ledger 基线四表合成数据、旧函数签名及 ACL/RLS、列/约束/索引/触发器、旧回执的 PG17 pg_dump/pg_restore 恢复演练；未访问或备份生产。')
} finally {
  // A startup timeout may still have initialized the server process.
  try {
    await restored?.end()
  } finally {
    try {
      await old?.end()
    } finally {
      const started = running || await fs.access(join(work, 'postmaster.pid')).then(() => true, () => false)
      if (started) run('pg_ctl', ['-D', work, '-m', 'fast', '-w', 'stop'])
      await fs.rm(work, { recursive: true, force: true })
    }
  }
}
