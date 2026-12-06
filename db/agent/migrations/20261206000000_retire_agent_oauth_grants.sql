-- #263: permanently retire the OAuth grant store after #261 Access cutover.
-- Production requires a verified, isolated recovery rehearsal and drained old writers.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';
set local search_path = pg_catalog, public;
set local time zone 'UTC';
lock table public.agent_oauth_grants in access exclusive mode;

do $$
declare
  target constant regclass := 'public.agent_oauth_grants'::regclass;
  signatures constant regprocedure[] := array[
    'public.agent_oauth_grant_check(uuid,uuid,text,text,text,boolean)'::regprocedure,
    'public.agent_oauth_grant_create(uuid,uuid,text,text,text,text[],text)'::regprocedure,
    'public.agent_oauth_grant_json(public.agent_oauth_grants)'::regprocedure,
    'public.agent_oauth_grant_revoke(uuid,uuid)'::regprocedure,
    'public.agent_oauth_grants_list(uuid,timestamptz,uuid)'::regprocedure
  ];
  expected_digest text := nullif(current_setting('lifespace.retired_oauth_backup_sha256', true), '');
  role_name text;
  fn regprocedure;
begin
  if (select relkind = 'r' and relpersistence = 'p' and not relispartition
      and relrowsecurity and not relforcerowsecurity and relowner = 'postgres'::regrole
      from pg_class where oid = target) is distinct from true
    or (select array_agg(attname::text order by attnum) from pg_attribute
      where attrelid = target and attnum > 0 and not attisdropped) is distinct from
      array['id','owner_id','client_id','client_name','resource','scopes','consent_hash',
        'code_used_at','provider_grant_id','created_at','expires_at','revoked_at']
    or (select array_agg(conname::text order by conname) from pg_constraint where conrelid = target) is distinct from
      array['agent_oauth_grants_client_id_check','agent_oauth_grants_client_name_check',
        'agent_oauth_grants_consent_hash_check','agent_oauth_grants_consent_hash_key',
        'agent_oauth_grants_owner_id_fkey','agent_oauth_grants_pkey','agent_oauth_grants_provider_grant_id_check',
        'agent_oauth_grants_resource_check','agent_oauth_grants_scopes_check']
    or exists (select from pg_constraint where conrelid = target and not convalidated)
    or not exists (select from pg_constraint where conrelid = target and contype = 'f'
      and conname = 'agent_oauth_grants_owner_id_fkey' and confrelid = 'auth.users'::regclass
      and pg_get_constraintdef(oid) = 'FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE CASCADE')
    or (select array_agg(c.relname::text order by c.relname) from pg_index i
      join pg_class c on c.oid = i.indexrelid where i.indrelid = target) is distinct from
      array['agent_oauth_grants_consent_hash_key','agent_oauth_grants_owner_created','agent_oauth_grants_pkey']
    or exists (select from pg_index where indrelid = target and not (indisvalid and indisready and indislive))
    or exists (select from pg_policy where polrelid = target)
    or exists (select from pg_trigger where tgrelid = target and not tgisinternal)
    or exists (select from pg_rewrite where ev_class = target)
    or exists (select from pg_inherits where inhrelid = target or inhparent = target)
    or exists (select from pg_constraint where contype = 'f' and confrelid = target) then
    raise exception 'RETIRED_OAUTH_UNEXPECTED_TABLE';
  end if;

  if (select count(*) from pg_proc where pronamespace = 'public'::regnamespace
      and proname in ('agent_oauth_grant_check','agent_oauth_grant_create','agent_oauth_grant_json',
        'agent_oauth_grant_revoke','agent_oauth_grants_list')) <> cardinality(signatures) then
    raise exception 'RETIRED_OAUTH_UNEXPECTED_FUNCTIONS';
  end if;
  foreach role_name in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(role_name,target,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
      or has_any_column_privilege(role_name,target,'SELECT,INSERT,UPDATE,REFERENCES') then
      raise exception 'RETIRED_OAUTH_UNEXPECTED_TABLE_PERMISSIONS';
    end if;
  end loop;
  foreach fn in array signatures loop
    if (select proowner = 'postgres'::regrole and prorettype = 'jsonb'::regtype
        and proconfig = array['search_path=pg_catalog']
        and prosecdef = (proname <> 'agent_oauth_grant_json') from pg_proc where oid = fn) is distinct from true
      or has_function_privilege('anon',fn,'EXECUTE') or has_function_privilege('authenticated',fn,'EXECUTE')
      or has_function_privilege('service_role',fn,'EXECUTE') <> (fn <> signatures[3]) then
      raise exception 'RETIRED_OAUTH_UNEXPECTED_FUNCTION_PERMISSIONS';
    end if;
  end loop;
  -- PostgreSQL does not track all references in string-bodied SQL/PLpgSQL functions.
  if exists (select from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog','information_schema') and not (p.oid = any(signatures::oid[]))
      and p.prosrc ~* '\m(agent_oauth_grants|agent_oauth_grant_check|agent_oauth_grant_create|agent_oauth_grant_json|agent_oauth_grant_revoke|agent_oauth_grants_list)\M') then
    raise exception 'RETIRED_OAUTH_STILL_REFERENCED';
  end if;
  -- Production supplies the verified archive digest within this transaction.
  if expected_digest is not null and expected_digest is distinct from (
    select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(g) order by id),'[]'::jsonb)::text,'UTF8')),'hex')
    from public.agent_oauth_grants g) then
    raise exception 'RETIRED_OAUTH_BACKUP_DRIFT';
  end if;
end $$;

drop function public.agent_oauth_grant_check(uuid,uuid,text,text,text,boolean) restrict;
drop function public.agent_oauth_grant_create(uuid,uuid,text,text,text,text[],text) restrict;
drop function public.agent_oauth_grant_revoke(uuid,uuid) restrict;
drop function public.agent_oauth_grants_list(uuid,timestamptz,uuid) restrict;
drop function public.agent_oauth_grant_json(public.agent_oauth_grants) restrict;
drop table public.agent_oauth_grants restrict;

do $$
begin
  if to_regclass('public.agent_oauth_grants') is not null
    or to_regclass('auth.users') is null
    or exists (select from pg_proc where pronamespace = 'public'::regnamespace
      and proname in ('agent_oauth_grant_check','agent_oauth_grant_create','agent_oauth_grant_json',
        'agent_oauth_grant_revoke','agent_oauth_grants_list')) then
    raise exception 'RETIRED_OAUTH_POSTCONDITION_FAILED';
  end if;
end $$;
notify pgrst, 'reload schema';
commit;
