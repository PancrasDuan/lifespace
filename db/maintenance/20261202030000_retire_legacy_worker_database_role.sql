-- One-time production maintenance for the unused #149/#150 role retained by #155.
-- Not part of application bootstrap. Only exact legacy-role grants/policies are removed.
-- Requires a separate consumer audit and explicit retirement authorization.
begin;
set local lock_timeout='3s';
set local statement_timeout='30s';
set local search_path=pg_catalog,public;
do $guard$
declare
 target_role oid;
 observed jsonb;
 expected constant jsonb := $expected${"role":{"login":true,"super":false,"config":null,"inherit":false,"createdb":false,"bypassrls":false,"createrole":false,"validuntil":null,"replication":false,"connection_limit":-1},"policies":[["public","adventure_accounts","worker_owner","PERMISSIVE",["lifespace_worker"],"ALL","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)"],["public","adventure_events","worker_owner","PERMISSIVE",["lifespace_worker"],"ALL","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)"],["public","adventure_goals","worker_owner","PERMISSIVE",["lifespace_worker"],"ALL","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)"],["public","adventure_tasks","worker_owner","PERMISSIVE",["lifespace_worker"],"ALL","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)"],["public","ledger_accounts","worker_owner","PERMISSIVE",["lifespace_worker"],"ALL","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)"],["public","ledger_balance_adjustments","worker_owner","PERMISSIVE",["lifespace_worker"],"ALL","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)"],["public","ledger_entries","worker_owner","PERMISSIVE",["lifespace_worker"],"ALL","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)"],["public","ledger_owner_revision","worker_owner","PERMISSIVE",["lifespace_worker"],"ALL","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)","(owner_id = (NULLIF(current_setting('lifespace.owner_id'::text, true), ''::text))::uuid)"]],"role_owned":0,"memberships":[["postgres","supabase_admin",true,false,false]],"table_grants":[["public","adventure_accounts","postgres","INSERT",false],["public","adventure_accounts","postgres","SELECT",false],["public","adventure_events","postgres","INSERT",false],["public","adventure_events","postgres","SELECT",false],["public","adventure_goals","postgres","INSERT",false],["public","adventure_goals","postgres","SELECT",false],["public","adventure_tasks","postgres","INSERT",false],["public","adventure_tasks","postgres","SELECT",false],["public","ledger_accounts","postgres","INSERT",false],["public","ledger_accounts","postgres","SELECT",false],["public","ledger_balance_adjustments","postgres","INSERT",false],["public","ledger_entries","postgres","INSERT",false],["public","ledger_entries","postgres","SELECT",false],["public","ledger_owner_revision","postgres","INSERT",false],["public","ledger_owner_revision","postgres","SELECT",false]],"column_grants":[["public","adventure_accounts","revision","postgres","UPDATE",false],["public","adventure_accounts","total_xp","postgres","UPDATE",false],["public","adventure_accounts","updated_at","postgres","UPDATE",false],["public","adventure_events","invalidated_at","postgres","UPDATE",false],["public","adventure_events","invalidated_by_event_id","postgres","UPDATE",false],["public","adventure_events","snapshot","postgres","UPDATE",false],["public","adventure_goals","achieved_at","postgres","UPDATE",false],["public","adventure_goals","achieved_on","postgres","UPDATE",false],["public","adventure_goals","attainment_action_count","postgres","UPDATE",false],["public","adventure_goals","attainment_action_ids","postgres","UPDATE",false],["public","adventure_goals","attainment_coefficient","postgres","UPDATE",false],["public","adventure_goals","attainment_reflection","postgres","UPDATE",false],["public","adventure_goals","attainment_snapshot","postgres","UPDATE",false],["public","adventure_goals","focused","postgres","UPDATE",false],["public","adventure_goals","sort_order","postgres","UPDATE",false],["public","adventure_goals","standards","postgres","UPDATE",false],["public","adventure_goals","status","postgres","UPDATE",false],["public","adventure_goals","terminated_at","postgres","UPDATE",false],["public","adventure_goals","termination_cause","postgres","UPDATE",false],["public","adventure_goals","title","postgres","UPDATE",false],["public","adventure_goals","updated_at","postgres","UPDATE",false],["public","adventure_tasks","completed_at","postgres","UPDATE",false],["public","adventure_tasks","completed_on","postgres","UPDATE",false],["public","adventure_tasks","deleted_at","postgres","UPDATE",false],["public","adventure_tasks","description","postgres","UPDATE",false],["public","adventure_tasks","end_cause","postgres","UPDATE",false],["public","adventure_tasks","ended_at","postgres","UPDATE",false],["public","adventure_tasks","goal_id","postgres","UPDATE",false],["public","adventure_tasks","planned_on","postgres","UPDATE",false],["public","adventure_tasks","status","postgres","UPDATE",false],["public","adventure_tasks","title","postgres","UPDATE",false],["public","adventure_tasks","updated_at","postgres","UPDATE",false],["public","ledger_accounts","balance_cents","postgres","UPDATE",false],["public","ledger_accounts","name","postgres","UPDATE",false],["public","ledger_accounts","update_requests","postgres","UPDATE",false],["public","ledger_accounts","updated_at","postgres","UPDATE",false],["public","ledger_entries","deleted_at","postgres","UPDATE",false],["public","ledger_owner_revision","revision","postgres","UPDATE",false],["public","ledger_owner_revision","updated_at","postgres","UPDATE",false]],"role_settings":0,"schema_grants":[["public","pg_database_owner","USAGE",false]],"database_grants":[["postgres","postgres","CONNECT",false]],"function_grants":[["public","adventure_goal_reward","uuid, uuid, integer","postgres","EXECUTE",false],["public","adventure_goal_view","uuid, uuid","postgres","EXECUTE",false],["public","adventure_growth","uuid, bigint, integer","postgres","EXECUTE",false],["public","adventure_growth_read","uuid, bigint, uuid","postgres","EXECUTE",false],["public","adventure_lifecycle_capability","uuid, jsonb, date","postgres","EXECUTE",false],["public","adventure_lifecycle_check","uuid, jsonb, date","postgres","EXECUTE",false],["public","adventure_lifecycle_impact","uuid, jsonb, date","postgres","EXECUTE",false],["public","adventure_migration_capability","uuid, jsonb, boolean","postgres","EXECUTE",false],["public","adventure_migration_check","uuid, jsonb","postgres","EXECUTE",false],["public","adventure_migration_options","uuid, text, uuid, integer","postgres","EXECUTE",false],["public","adventure_planning_capability","uuid, jsonb","postgres","EXECUTE",false],["public","adventure_planning_check","uuid, jsonb","postgres","EXECUTE",false],["public","adventure_planning_preview","uuid, bigint, jsonb","postgres","EXECUTE",false],["public","adventure_reward_source","uuid, uuid, integer, bigint","postgres","EXECUTE",false],["public","adventure_reward_view","uuid, uuid","postgres","EXECUTE",false],["public","adventure_task_capability","uuid, jsonb, date","postgres","EXECUTE",false],["public","adventure_task_check","uuid, jsonb, date","postgres","EXECUTE",false],["public","adventure_task_history","uuid, uuid, integer","postgres","EXECUTE",false],["public","adventure_task_impact","uuid, jsonb, date","postgres","EXECUTE",false],["public","adventure_task_list","uuid, date, text, bigint, date, integer","postgres","EXECUTE",false],["public","adventure_task_view","uuid, uuid, date","postgres","EXECUTE",false],["public","ledger_account_json","ledger_accounts","postgres","EXECUTE",false],["public","ledger_entry_json","ledger_entries","postgres","EXECUTE",false],["public","ledger_trim","text","postgres","EXECUTE",false]]}$expected$::jsonb;
begin
 select oid into strict target_role from pg_roles where rolname='lifespace_worker';
 if exists(select 1 from pg_stat_activity where usesysid=target_role)
  or exists(select 1 from pg_auth_members where member=target_role)
  or exists(select 1 from pg_default_acl d where defaclrole=target_role or exists(select 1 from aclexplode(d.defaclacl) a where a.grantee=target_role or a.grantor=target_role))
  or exists(select 1 from pg_shdepend where refclassid='pg_authid'::regclass and refobjid=target_role
    and (deptype not in ('a','r') or dbid not in (0,(select oid from pg_database where datname=current_database()))))
 then raise exception 'LEGACY_WORKER_ROLE_UNEXPECTED_DEPENDENCY'; end if;
 select jsonb_build_object(
 'role',(select jsonb_build_object('login',rolcanlogin,'inherit',rolinherit,'super',rolsuper,'createdb',rolcreatedb,'createrole',rolcreaterole,'bypassrls',rolbypassrls,'replication',rolreplication,'connection_limit',rolconnlimit,'validuntil',rolvaliduntil,'config',rolconfig) from pg_roles where oid=target_role),
 'memberships',(select jsonb_agg(jsonb_build_array(pg_get_userbyid(member),pg_get_userbyid(grantor),admin_option,inherit_option,set_option) order by member) from pg_auth_members where roleid=target_role),
 'database_grants',(select jsonb_agg(jsonb_build_array(datname,pg_get_userbyid(a.grantor),a.privilege_type,a.is_grantable) order by datname,a.privilege_type) from pg_database c cross join lateral aclexplode(c.datacl) a where a.grantee=target_role),
 'schema_grants',(select jsonb_agg(jsonb_build_array(nspname,pg_get_userbyid(a.grantor),a.privilege_type,a.is_grantable) order by nspname,a.privilege_type) from pg_namespace n cross join lateral aclexplode(n.nspacl) a where a.grantee=target_role),
 'table_grants',(select jsonb_agg(jsonb_build_array(n.nspname,c.relname,pg_get_userbyid(a.grantor),a.privilege_type,a.is_grantable) order by n.nspname,c.relname,a.privilege_type) from pg_class c join pg_namespace n on n.oid=c.relnamespace cross join lateral aclexplode(c.relacl) a where a.grantee=target_role),
 'column_grants',(select jsonb_agg(jsonb_build_array(n.nspname,c.relname,att.attname,pg_get_userbyid(a.grantor),a.privilege_type,a.is_grantable) order by n.nspname,c.relname,att.attname,a.privilege_type) from pg_class c join pg_namespace n on n.oid=c.relnamespace join pg_attribute att on att.attrelid=c.oid cross join lateral aclexplode(att.attacl) a where not att.attisdropped and att.attnum>0 and a.grantee=target_role),
 'function_grants',(select jsonb_agg(jsonb_build_array(n.nspname,p.proname,oidvectortypes(p.proargtypes),pg_get_userbyid(a.grantor),a.privilege_type,a.is_grantable) order by n.nspname,p.proname,oidvectortypes(p.proargtypes)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join lateral aclexplode(p.proacl) a where a.grantee=target_role),
 'policies',(select jsonb_agg(jsonb_build_array(schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check) order by schemaname,tablename) from pg_policies where 'lifespace_worker'=any(roles)),
 'role_owned',(select count(*) from pg_shdepend where refclassid='pg_authid'::regclass and refobjid=target_role and deptype='o'),
 'role_settings',(select count(*) from pg_db_role_setting where setrole=target_role)
) into observed;
 if observed is distinct from expected then raise exception 'LEGACY_WORKER_ROLE_CATALOG_DRIFT'; end if;
end $guard$;
-- Normalize only the explicitly retired role and its eight sole-role policies.
-- Everything else remains identical, including other roles' effective grants.
create temporary view legacy_worker_protected_catalog as
with target as (select (select oid from pg_roles where rolname='lifespace_worker') as id),
 tables as (select c.*,n.nspname schema_name from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where c.relkind='r' and (n.nspname='token_private' or (n.nspname='public' and c.relname ~ '^(ledger_|adventure_|agent_oauth_)'))),
 routines as (select p.*,n.nspname schema_name from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname in ('token_private','adventure_private') or (n.nspname='public' and p.proname ~ '^(ledger_|adventure_|agent_oauth_|token_)')),
 entries as (
   select 'table' kind, t.schema_name||'.'||t.relname name,
     jsonb_build_array(t.relowner,t.relrowsecurity,t.relforcerowsecurity,t.relkind,t.relpersistence,
       (select coalesce(jsonb_agg(jsonb_build_array(a.grantor,a.grantee,a.privilege_type,a.is_grantable) order by a.grantor,a.grantee,a.privilege_type),'[]'::jsonb)
        from aclexplode(coalesce(t.relacl,acldefault('r',t.relowner))) a cross join target x where a.grantee is distinct from x.id and a.grantor is distinct from x.id)) def
     from tables t
   union all select 'column',t.schema_name||'.'||t.relname||'.'||a.attname,
     jsonb_build_array(a.attnum,format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attisdropped,a.attidentity,a.attgenerated,
       a.attcollation::regcollation::text,pg_get_expr(d.adbin,d.adrelid),
       (select coalesce(jsonb_agg(jsonb_build_array(x.grantor,x.grantee,x.privilege_type,x.is_grantable) order by x.grantor,x.grantee,x.privilege_type),'[]'::jsonb)
        from aclexplode(a.attacl) x cross join target g where x.grantee is distinct from g.id and x.grantor is distinct from g.id))
     from tables t join pg_attribute a on a.attrelid=t.oid left join pg_attrdef d on d.adrelid=t.oid and d.adnum=a.attnum where a.attnum>0
   union all select 'constraint',t.schema_name||'.'||t.relname||'.'||c.conname,jsonb_build_array(pg_get_constraintdef(c.oid),c.convalidated)
     from tables t join pg_constraint c on c.conrelid=t.oid
   union all select 'index',t.schema_name||'.'||r.relname,jsonb_build_array(pg_get_indexdef(i.indexrelid),i.indisvalid,i.indisready,i.indislive)
     from tables t join pg_index i on i.indrelid=t.oid join pg_class r on r.oid=i.indexrelid
   union all select 'trigger',t.schema_name||'.'||t.relname||'.'||g.tgname,jsonb_build_array(pg_get_triggerdef(g.oid),g.tgenabled)
     from tables t join pg_trigger g on g.tgrelid=t.oid where not g.tgisinternal
   union all select 'policy',p.schemaname||'.'||p.tablename||'.'||p.policyname,to_jsonb(p)
     from tables t join pg_policies p on p.schemaname=t.schema_name and p.tablename=t.relname
     where not (p.policyname='worker_owner' and p.roles=array['lifespace_worker'::name])
   union all select 'routine',p.schema_name||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')',
     jsonb_build_array(pg_get_functiondef(p.oid),p.proowner,
       (select coalesce(jsonb_agg(jsonb_build_array(a.grantor,a.grantee,a.privilege_type,a.is_grantable) order by a.grantor,a.grantee,a.privilege_type),'[]'::jsonb)
        from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a cross join target x where a.grantee is distinct from x.id and a.grantor is distinct from x.id))
     from routines p
   union all select 'database',d.datname,jsonb_build_array(d.datdba,
       (select coalesce(jsonb_agg(jsonb_build_array(a.grantor,a.grantee,a.privilege_type,a.is_grantable) order by a.grantor,a.grantee,a.privilege_type),'[]'::jsonb)
        from aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a cross join target x where a.grantee is distinct from x.id and a.grantor is distinct from x.id))
     from pg_database d where d.datname=current_database()
   union all select 'schema',n.nspname,jsonb_build_array(n.nspowner,
       (select coalesce(jsonb_agg(jsonb_build_array(a.grantor,a.grantee,a.privilege_type,a.is_grantable) order by a.grantor,a.grantee,a.privilege_type),'[]'::jsonb)
        from aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a cross join target x where a.grantee is distinct from x.id and a.grantor is distinct from x.id))
     from pg_namespace n where n.nspname in ('public','adventure_private','token_private')
 )
select encode(sha256(convert_to(jsonb_agg(jsonb_build_array(kind,name,def) order by kind,name)::text,'UTF8')),'hex') digest from entries;
create temporary table legacy_worker_before on commit drop as select digest from legacy_worker_protected_catalog;
REVOKE INSERT ON TABLE "public"."adventure_accounts" FROM lifespace_worker RESTRICT;
REVOKE SELECT ON TABLE "public"."adventure_accounts" FROM lifespace_worker RESTRICT;
REVOKE INSERT ON TABLE "public"."adventure_events" FROM lifespace_worker RESTRICT;
REVOKE SELECT ON TABLE "public"."adventure_events" FROM lifespace_worker RESTRICT;
REVOKE INSERT ON TABLE "public"."adventure_goals" FROM lifespace_worker RESTRICT;
REVOKE SELECT ON TABLE "public"."adventure_goals" FROM lifespace_worker RESTRICT;
REVOKE INSERT ON TABLE "public"."adventure_tasks" FROM lifespace_worker RESTRICT;
REVOKE SELECT ON TABLE "public"."adventure_tasks" FROM lifespace_worker RESTRICT;
REVOKE INSERT ON TABLE "public"."ledger_accounts" FROM lifespace_worker RESTRICT;
REVOKE SELECT ON TABLE "public"."ledger_accounts" FROM lifespace_worker RESTRICT;
REVOKE INSERT ON TABLE "public"."ledger_balance_adjustments" FROM lifespace_worker RESTRICT;
REVOKE INSERT ON TABLE "public"."ledger_entries" FROM lifespace_worker RESTRICT;
REVOKE SELECT ON TABLE "public"."ledger_entries" FROM lifespace_worker RESTRICT;
REVOKE INSERT ON TABLE "public"."ledger_owner_revision" FROM lifespace_worker RESTRICT;
REVOKE SELECT ON TABLE "public"."ledger_owner_revision" FROM lifespace_worker RESTRICT;
REVOKE UPDATE ("revision", "total_xp", "updated_at") ON TABLE "public"."adventure_accounts" FROM lifespace_worker RESTRICT;
REVOKE UPDATE ("invalidated_at", "invalidated_by_event_id", "snapshot") ON TABLE "public"."adventure_events" FROM lifespace_worker RESTRICT;
REVOKE UPDATE ("achieved_at", "achieved_on", "attainment_action_count", "attainment_action_ids", "attainment_coefficient", "attainment_reflection", "attainment_snapshot", "focused", "sort_order", "standards", "status", "terminated_at", "termination_cause", "title", "updated_at") ON TABLE "public"."adventure_goals" FROM lifespace_worker RESTRICT;
REVOKE UPDATE ("completed_at", "completed_on", "deleted_at", "description", "end_cause", "ended_at", "goal_id", "planned_on", "status", "title", "updated_at") ON TABLE "public"."adventure_tasks" FROM lifespace_worker RESTRICT;
REVOKE UPDATE ("balance_cents", "name", "update_requests", "updated_at") ON TABLE "public"."ledger_accounts" FROM lifespace_worker RESTRICT;
REVOKE UPDATE ("deleted_at") ON TABLE "public"."ledger_entries" FROM lifespace_worker RESTRICT;
REVOKE UPDATE ("revision", "updated_at") ON TABLE "public"."ledger_owner_revision" FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_goal_reward"(uuid, uuid, integer) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_goal_view"(uuid, uuid) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_growth"(uuid, bigint, integer) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_growth_read"(uuid, bigint, uuid) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_lifecycle_capability"(uuid, jsonb, date) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_lifecycle_check"(uuid, jsonb, date) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_lifecycle_impact"(uuid, jsonb, date) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_migration_capability"(uuid, jsonb, boolean) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_migration_check"(uuid, jsonb) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_migration_options"(uuid, text, uuid, integer) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_planning_capability"(uuid, jsonb) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_planning_check"(uuid, jsonb) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_planning_preview"(uuid, bigint, jsonb) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_reward_source"(uuid, uuid, integer, bigint) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_reward_view"(uuid, uuid) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_task_capability"(uuid, jsonb, date) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_task_check"(uuid, jsonb, date) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_task_history"(uuid, uuid, integer) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_task_impact"(uuid, jsonb, date) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_task_list"(uuid, date, text, bigint, date, integer) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."adventure_task_view"(uuid, uuid, date) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."ledger_account_json"(ledger_accounts) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."ledger_entry_json"(ledger_entries) FROM lifespace_worker RESTRICT;
REVOKE EXECUTE ON FUNCTION "public"."ledger_trim"(text) FROM lifespace_worker RESTRICT;
DROP POLICY worker_owner ON "public"."adventure_accounts";
DROP POLICY worker_owner ON "public"."adventure_events";
DROP POLICY worker_owner ON "public"."adventure_goals";
DROP POLICY worker_owner ON "public"."adventure_tasks";
DROP POLICY worker_owner ON "public"."ledger_accounts";
DROP POLICY worker_owner ON "public"."ledger_balance_adjustments";
DROP POLICY worker_owner ON "public"."ledger_entries";
DROP POLICY worker_owner ON "public"."ledger_owner_revision";
REVOKE USAGE ON SCHEMA public FROM lifespace_worker RESTRICT;
REVOKE CONNECT ON DATABASE postgres FROM lifespace_worker RESTRICT;
-- No DROP OWNED, CASCADE, or changes to non-target grants or business rows.
do $final$
begin
 if exists(select 1 from pg_stat_activity where usename='lifespace_worker') then
  raise exception 'LEGACY_WORKER_ROLE_SESSION_REAPPEARED'; end if;
end $final$;
DROP ROLE lifespace_worker;
do $verify$
begin
 if exists(select from pg_roles where rolname='lifespace_worker') or
    exists(select from pg_policies where 'lifespace_worker'=any(roles)) then
  raise exception 'LEGACY_WORKER_ROLE_RETIREMENT_INCOMPLETE'; end if;
 if (select digest from legacy_worker_before) is distinct from (select digest from legacy_worker_protected_catalog) then
  raise exception 'LEGACY_WORKER_ROLE_CHANGED_OTHER_CATALOG'; end if;
end $verify$;
DROP VIEW legacy_worker_protected_catalog;
commit;
