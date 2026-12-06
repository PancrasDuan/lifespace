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
  expected_catalog text := nullif(current_setting('lifespace.retired_oauth_catalog_sha256', true), '');
  actual_catalog jsonb;
  preserved_before jsonb;
  preserved_after jsonb;
  phase integer;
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
  -- RESTRICT still automatically deletes internally owned objects. Enumerate
  -- precisely the expected ownership closure, including the old FK's triggers
  -- on auth.users; an owned sequence, statistic, publication or other extra
  -- automatic dependency must abort rather than disappear with the table.
  if exists (
    with recursive owned(classid,objid) as (
      (select 'pg_class'::regclass::oid,target::oid
       union select 'pg_proc'::regclass::oid,unnest(signatures::oid[]))
      union
      select d.classid,d.objid from pg_depend d join owned o
        on d.refclassid=o.classid and d.refobjid=o.objid
        where d.deptype in ('a','i','P','S','x','e')
    ), relation as (select reltype,reltoastrelid from pg_class where oid=target),
    expected(classid,objid) as (
      select 'pg_class'::regclass::oid,target::oid
      union select 'pg_proc'::regclass::oid,unnest(signatures::oid[])
      union select 'pg_class'::regclass::oid,reltoastrelid from relation
      union select 'pg_class'::regclass::oid,indexrelid from pg_index,relation where indrelid in (target,reltoastrelid)
      union select 'pg_type'::regclass::oid,reltype from relation
      union select 'pg_type'::regclass::oid,typarray from pg_type,relation where pg_type.oid=reltype
      union select 'pg_constraint'::regclass::oid,oid from pg_constraint where conrelid=target
      union select 'pg_attrdef'::regclass::oid,oid from pg_attrdef where adrelid=target
      union select 'pg_trigger'::regclass::oid,t.oid from pg_trigger t join pg_constraint c on c.oid=t.tgconstraint
        where c.conrelid=target and c.contype='f' and t.tgisinternal
    )
    (select * from owned except select * from expected)
    union all
    (select * from expected except select * from owned)
  ) then
    raise exception 'RETIRED_OAUTH_UNEXPECTED_OWNED_OBJECTS';
  end if;

  -- Both production digests come from the isolated recovery of the encrypted
  -- archive. Generic installation/test chains do not depend on production rows.
  if (expected_digest is null) <> (expected_catalog is null) then
    raise exception 'RETIRED_OAUTH_BACKUP_GUARDS_REQUIRED_TOGETHER';
  end if;
  if expected_digest is not null and expected_digest is distinct from (
    select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(g) order by id),'[]'::jsonb)::text,'UTF8')),'hex')
    from public.agent_oauth_grants g) then
    raise exception 'RETIRED_OAUTH_BACKUP_DRIFT';
  end if;
  if expected_catalog is not null then
    select catalog into actual_catalog from (
      -- archived catalog snapshot (also used by the isolated regression)
      with target as (select 'public.agent_oauth_grants'::regclass oid),
      routines as (select p.* from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('agent_oauth_grant_check','agent_oauth_grant_create','agent_oauth_grant_json','agent_oauth_grant_revoke','agent_oauth_grants_list'))
      select jsonb_build_object(
       'relation', (select jsonb_build_object('owner',pg_get_userbyid(relowner),'acl',relacl::text,'kind',relkind,'persistence',relpersistence,'rls',relrowsecurity,'force_rls',relforcerowsecurity,'partition',relispartition,'access_method',(select amname from pg_am where oid=relam),'options',reloptions,'tablespace',(select spcname from pg_tablespace where oid=reltablespace),'comment',obj_description(c.oid,'pg_class'),'replica_identity',relreplident) from pg_class c,target t where c.oid=t.oid),
       'columns', (select jsonb_agg(jsonb_build_object('position',a.attnum,'name',a.attname,'type',format_type(a.atttypid,a.atttypmod),'not_null',a.attnotnull,'dropped',a.attisdropped,'default',pg_get_expr(d.adbin,d.adrelid),'acl',a.attacl::text,'identity',a.attidentity,'generated',a.attgenerated,'collation',a.attcollation::regcollation::text,'storage',a.attstorage,'compression',a.attcompression,'options',a.attoptions,'comment',col_description(a.attrelid,a.attnum)) order by a.attnum) from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum,target t where a.attrelid=t.oid and a.attnum>0),
       'constraints', (select jsonb_agg(jsonb_build_object('name',conname,'type',contype,'definition',pg_get_constraintdef(c.oid),'valid',convalidated,'deferrable',condeferrable,'deferred',condeferred,'local',conislocal,'inherit_count',coninhcount,'no_inherit',connoinherit,'comment',obj_description(c.oid,'pg_constraint')) order by conname) from pg_constraint c,target t where conrelid=t.oid),
       'indexes', (select jsonb_agg(jsonb_build_object('name',c.relname,'definition',pg_get_indexdef(i.indexrelid),'valid',indisvalid,'ready',indisready,'live',indislive,'unique',indisunique,'primary',indisprimary,'immediate',indimmediate,'clustered',indisclustered,'replica_identity',indisreplident,'owner',c.relowner::regrole::text,'options',c.reloptions,'comment',obj_description(c.oid,'pg_class'),'tablespace',(select spcname from pg_tablespace where oid=c.reltablespace)) order by c.relname) from pg_index i join pg_class c on c.oid=i.indexrelid,target t where indrelid=t.oid),
       'functions', (select jsonb_agg(jsonb_build_object('signature','public.'||proname||'('||pg_get_function_identity_arguments(oid)||')','identity',oid::regprocedure::text,'owner',pg_get_userbyid(proowner),'acl',proacl::text,'definition',pg_get_functiondef(oid),'comment',obj_description(oid,'pg_proc')) order by proname) from routines),
       'policies', (select coalesce(jsonb_agg(to_jsonb(p) order by policyname),'[]') from pg_policies p where schemaname='public' and tablename='agent_oauth_grants'),
       'triggers', (select coalesce(jsonb_agg(jsonb_build_array(pg_get_triggerdef(p.oid),tgenabled) order by tgname),'[]') from pg_trigger p,target t where tgrelid=t.oid and not tgisinternal),
       'rules', (select coalesce(jsonb_agg(pg_get_ruledef(p.oid) order by rulename),'[]') from pg_rewrite p,target t where ev_class=t.oid),
       'inheritance', (select coalesce(jsonb_agg(jsonb_build_array(inhrelid::regclass::text,inhparent::regclass::text)),'[]') from pg_inherits,target t where inhrelid=t.oid or inhparent=t.oid),
       'inbound_fks', (select coalesce(jsonb_agg(pg_get_constraintdef(c.oid)),'[]') from pg_constraint c,target t where contype='f' and confrelid=t.oid),
       'effective_permissions', (select jsonb_agg(jsonb_build_array(role,has_table_privilege(role,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN'),has_any_column_privilege(role,t.oid,'SELECT,INSERT,UPDATE,REFERENCES'),(select jsonb_agg(jsonb_build_array(proname,has_function_privilege(role,r.oid,'EXECUTE')) order by proname) from routines r)) order by role) from unnest(array['anon','authenticated','service_role']) role,target t)
      ) catalog
      -- end archived catalog snapshot
    ) s;
    if expected_catalog is distinct from encode(sha256(convert_to(actual_catalog::text,'UTF8')),'hex') then
      raise exception 'RETIRED_OAUTH_CATALOG_DRIFT';
    end if;
  end if;

  -- Check surviving API definitions and ACLs, relation ACL/RLS and indexes
  -- before and after the exact drops, in the same transaction. Exclude only
  -- the explicitly retired relation and routines (and their own FK).
  for phase in 1..2 loop
    with kept as (
      select c.* from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where c.oid<>target and c.relkind in ('r','p','v','m','f','S')
        and (n.nspname in ('public','adventure_private','token_private') or c.oid='auth.users'::regclass)
    )
    select jsonb_build_object(
      'relations',(select jsonb_agg(jsonb_build_array(oid,relkind,relowner,relacl::text,relrowsecurity,relforcerowsecurity) order by oid) from kept),
      'columns',(select jsonb_agg(jsonb_build_array(a.attrelid,a.attnum,a.attname,a.atttypid,a.atttypmod,a.attnotnull,a.attacl::text,
        pg_get_expr(d.adbin,d.adrelid)) order by a.attrelid,a.attnum) from pg_attribute a join kept k on k.oid=a.attrelid
        left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum where a.attnum>0),
      'indexes',(select jsonb_agg(jsonb_build_array(indexrelid,pg_get_indexdef(indexrelid),indisvalid,indisready,indislive) order by indexrelid)
        from pg_index i join kept k on k.oid=i.indrelid),
      'constraints',(select jsonb_agg(jsonb_build_array(c.oid,pg_get_constraintdef(c.oid),convalidated) order by c.oid)
        from pg_constraint c join kept k on k.oid=c.conrelid),
      'policies',(select jsonb_agg(to_jsonb(p) order by p.oid) from pg_policy p join kept k on k.oid=p.polrelid),
      'routines',(select jsonb_agg(jsonb_build_array(p.oid,pg_get_functiondef(p.oid),p.proowner,p.proacl::text) order by p.oid)
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname in ('public','adventure_private','token_private') and p.prokind in ('f','p','w')
          and not (p.oid=any(signatures::oid[])))
    ) into preserved_after;
    if phase=1 then
      preserved_before := preserved_after;
      drop function public.agent_oauth_grant_check(uuid,uuid,text,text,text,boolean) restrict;
      drop function public.agent_oauth_grant_create(uuid,uuid,text,text,text,text[],text) restrict;
      drop function public.agent_oauth_grant_revoke(uuid,uuid) restrict;
      drop function public.agent_oauth_grants_list(uuid,timestamptz,uuid) restrict;
      drop function public.agent_oauth_grant_json(public.agent_oauth_grants) restrict;
      drop table public.agent_oauth_grants restrict;
    elsif preserved_after is distinct from preserved_before then
      raise exception 'RETIRED_OAUTH_PRESERVED_CONTRACT_CHANGED';
    end if;
  end loop;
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
