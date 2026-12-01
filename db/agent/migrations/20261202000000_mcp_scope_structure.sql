-- #254: replace only the existing scope vocabulary CHECK with a stable storage contract.
-- Requires a separately authorized stopped-traffic window; no old Worker may use the new DB.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';
set local search_path = pg_catalog, public;
lock table public.agent_oauth_grants in access exclusive mode;
do $$
declare
  old_definition constant text := $old$CHECK ((((cardinality(scopes) >= 1) AND (cardinality(scopes) <= 7)) AND (scopes <@ ARRAY['ledger:accounts:read'::text, 'ledger:entries:read'::text, 'ledger:entries:create'::text, 'ledger:refunds:create'::text, 'adventure:read'::text, 'adventure:planning:write'::text, 'adventure:completion:write'::text])))$old$;
  -- A dump/restore can flatten the nested BETWEEN conjunction.
  restored_old_definition constant text := $old$CHECK (((cardinality(scopes) >= 1) AND (cardinality(scopes) <= 7) AND (scopes <@ ARRAY['ledger:accounts:read'::text, 'ledger:entries:read'::text, 'ledger:entries:create'::text, 'ledger:refunds:create'::text, 'adventure:read'::text, 'adventure:planning:write'::text, 'adventure:completion:write'::text])))$old$;
  new_definition constant text := $new$CHECK ((((array_ndims(scopes) = 1) AND (array_lower(scopes, 1) = 1) AND ((cardinality(scopes) >= 1) AND (cardinality(scopes) <= 32)) AND ((array_to_string(scopes, ''::text, ''::text) COLLATE "C") ~ '^[a-z0-9:_-]+$'::text) AND ((array_to_string(scopes, ','::text, ''::text) COLLATE "C") ~ '^[a-z][a-z0-9:_-]{0,63}(,[a-z][a-z0-9:_-]{0,63})*$'::text)) IS TRUE))$new$;
  before_digest text;
  after_digest text;
  role_name text;
  -- Derived from 20261114130000, 20261117000000 and 20261201000000 on PG17;
  -- fresh and pg_dump/restore produce the same non-scope snapshot. Routine
  -- definitions are SHA-256 of pg_get_functiondef (exact body and attributes).
  approved_baseline constant jsonb := $baseline${
    "columns": [
      [1,"id","uuid",-1,true,false,"","","-",null,[]],
      [2,"owner_id","uuid",-1,true,false,"","","-",null,[]],
      [3,"client_id","text",-1,true,false,"","","\"default\"",null,[]],
      [4,"client_name","text",-1,true,false,"","","\"default\"",null,[]],
      [5,"resource","text",-1,true,false,"","","\"default\"",null,[]],
      [6,"scopes","text[]",-1,true,false,"","","\"default\"",null,[]],
      [7,"consent_hash","text",-1,true,false,"","","\"default\"",null,[]],
      [8,"code_used_at","timestamp with time zone",-1,false,false,"","","-",null,[]],
      [9,"provider_grant_id","text",-1,false,false,"","","\"default\"",null,[]],
      [10,"created_at","timestamp with time zone",-1,true,false,"","","-","now()",[]],
      [11,"expires_at","timestamp with time zone",-1,true,false,"","","-","(now() + '30 days'::interval)",[]],
      [12,"revoked_at","timestamp with time zone",-1,false,false,"","","-",null,[]]
    ],
    "indexes": [
      ["CREATE UNIQUE INDEX agent_oauth_grants_consent_hash_key ON public.agent_oauth_grants USING btree (consent_hash)",true,true,true,true,false,true,"postgres"],
      ["CREATE INDEX agent_oauth_grants_owner_created ON public.agent_oauth_grants USING btree (owner_id, created_at DESC, id)",true,true,true,false,false,true,"postgres"],
      ["CREATE UNIQUE INDEX agent_oauth_grants_pkey ON public.agent_oauth_grants USING btree (id)",true,true,true,true,true,true,"postgres"]
    ],
    "policies": [],
    "relation": ["postgres","r","p",false,true,false,["postgres=arwdDxtm/postgres"]],
    "routines": [
      ["agent_oauth_grant_check(uuid,uuid,text,text,text,boolean)","postgres","12a60b01ebffc79ba1da36f16a0cfede20926acb1d7e0856c8e53494bb4d01ba",["postgres=X/postgres","service_role=X/postgres"]],
      ["agent_oauth_grant_create(uuid,uuid,text,text,text,text[],text)","postgres","57bb78a70be970adaf6ee7f6be51097c578bf6747cc2ce37346c5945693ee81b",["postgres=X/postgres","service_role=X/postgres"]],
      ["agent_oauth_grant_json(agent_oauth_grants)","postgres","16b455e7c441c4e4001b3998ad672f15f2ef69e5ece9925960c105487fae6699",["postgres=X/postgres"]],
      ["agent_oauth_grant_revoke(uuid,uuid)","postgres","434e9f2262a6c172dba1ae2d743849b4990dbcca60939ca2f61ec100085afa0f",["postgres=X/postgres","service_role=X/postgres"]],
      ["agent_oauth_grants_list(uuid,timestamp with time zone,uuid)","postgres","9b07d8b9a62dce2e4e912b75841f4ac6e62b2d82275421995ff68b24e5ea3bcd",["postgres=X/postgres","service_role=X/postgres"]]
    ],
    "triggers": [],
    "rules": [],
    "inheritance": [],
    "constraints": [
      ["agent_oauth_grants_client_id_check","c","CHECK (((char_length(client_id) >= 1) AND (char_length(client_id) <= 2048)))",true,false,false,false,true,0],
      ["agent_oauth_grants_client_name_check","c","CHECK ((char_length(client_name) <= 200))",true,false,false,false,true,0],
      ["agent_oauth_grants_consent_hash_check","c","CHECK ((consent_hash ~ '^[a-f0-9]{64}$'::text))",true,false,false,false,true,0],
      ["agent_oauth_grants_consent_hash_key","u","UNIQUE (consent_hash)",true,true,false,false,true,0],
      ["agent_oauth_grants_owner_id_fkey","f","FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE CASCADE",true,true,false,false,true,0],
      ["agent_oauth_grants_pkey","p","PRIMARY KEY (id)",true,true,false,false,true,0],
      ["agent_oauth_grants_provider_grant_id_check","c","CHECK (((char_length(provider_grant_id) >= 1) AND (char_length(provider_grant_id) <= 128)))",true,false,false,false,true,0],
      ["agent_oauth_grants_resource_check","c","CHECK (((char_length(resource) >= 1) AND (char_length(resource) <= 2048)))",true,false,false,false,true,0]
    ]
  }$baseline$::jsonb;
  actual_baseline jsonb;
  phase integer;
  scopes_attnum smallint;
  fn regprocedure;
  signature text;
begin
  select attnum into strict scopes_attnum from pg_attribute
    where attrelid='public.agent_oauth_grants'::regclass and attname='scopes' and not attisdropped
      and attnotnull and atttypid='text[]'::regtype;
  if not exists (select from pg_constraint where conrelid='public.agent_oauth_grants'::regclass
    and conname='agent_oauth_grants_scopes_check' and conkey=array[scopes_attnum]
    and contype='c' and convalidated and not connoinherit and conislocal and coninhcount=0
    and pg_get_constraintdef(oid) in (old_definition, restored_old_definition)) then
    raise exception 'AGENT_OAUTH_SCOPE_CHECK_UNEXPECTED';
  end if;
  -- Do not silently normalize or discard any existing authorization, including
  -- expired/revoked rows. The old validated CHECK already restricts the names.
  if exists (select from public.agent_oauth_grants g where
    cardinality(g.scopes) is distinct from (select count(distinct s)::int from unnest(g.scopes) s)) then
    raise exception 'AGENT_OAUTH_SCOPE_HISTORY_INVALID';
  end if;
  select md5(coalesce(string_agg(md5(g::text), '' order by id), '')) into before_digest
    from public.agent_oauth_grants g;

  for phase in 1..2 loop
    -- Canonical PG17 catalog snapshot from the approved historical migration chain.
    -- Compare before replacement and again before COMMIT. Names and definitions
    -- (not OIDs) survive dump/restore; NULL ACL is normalized to effective defaults.
    select jsonb_build_object(
      'relation', (select jsonb_build_array(pg_get_userbyid(relowner), relkind, relpersistence, relispartition,
        relrowsecurity, relforcerowsecurity, array(select x::text from unnest(coalesce(relacl,acldefault('r',relowner))) x order by x::text))
        from pg_class where oid='public.agent_oauth_grants'::regclass),
      'columns', (select jsonb_agg(jsonb_build_array(attnum, attname, atttypid::regtype::text, atttypmod, attnotnull,
        attisdropped, attidentity, attgenerated, attcollation::regcollation::text, pg_get_expr(d.adbin,d.adrelid),
        array(select x::text from unnest(attacl) x order by x::text)) order by attnum)
        from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
        where attrelid='public.agent_oauth_grants'::regclass and attnum>0),
      'constraints', (select jsonb_agg(jsonb_build_array(conname, contype, pg_get_constraintdef(oid), convalidated,
        connoinherit, condeferrable, condeferred, conislocal, coninhcount) order by conname)
        from pg_constraint where conrelid='public.agent_oauth_grants'::regclass and conname<>'agent_oauth_grants_scopes_check'),
      'indexes', (select jsonb_agg(jsonb_build_array(pg_get_indexdef(indexrelid), indisvalid, indisready, indislive,
        indisunique, indisprimary, indimmediate, pg_get_userbyid(r.relowner)) order by r.relname)
        from pg_index i join pg_class r on r.oid=i.indexrelid where indrelid='public.agent_oauth_grants'::regclass),
      'routines', (select jsonb_agg(jsonb_build_array(p.oid::regprocedure::text, pg_get_userbyid(proowner),
        encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex'),
        array(select x::text from unnest(coalesce(proacl,acldefault('f',proowner))) x order by x::text))
        order by p.oid::regprocedure::text)
        from pg_proc p where pronamespace='public'::regnamespace and proname like 'agent_oauth_%'),
      'policies', (select coalesce(jsonb_agg(to_jsonb(p) order by policyname),'[]') from pg_policies p
        where schemaname='public' and tablename='agent_oauth_grants'),
      'triggers', (select coalesce(jsonb_agg(pg_get_triggerdef(oid) order by tgname),'[]') from pg_trigger
        where tgrelid='public.agent_oauth_grants'::regclass and not tgisinternal),
      'rules', (select coalesce(jsonb_agg(pg_get_ruledef(oid) order by rulename),'[]') from pg_rewrite
        where ev_class='public.agent_oauth_grants'::regclass),
      'inheritance', (select coalesce(jsonb_agg(jsonb_build_array(inhrelid::regclass::text, inhparent::regclass::text)
        order by inhrelid::regclass::text, inhparent::regclass::text),'[]') from pg_inherits
        where inhrelid='public.agent_oauth_grants'::regclass or inhparent='public.agent_oauth_grants'::regclass)
    ) into actual_baseline;
    if actual_baseline is distinct from approved_baseline then
      raise exception 'AGENT_OAUTH_BASELINE_DRIFT';
    end if;
    if phase=1 then
      alter table public.agent_oauth_grants drop constraint agent_oauth_grants_scopes_check;
      alter table public.agent_oauth_grants add constraint agent_oauth_grants_scopes_check check (
        (array_ndims(scopes)=1 and array_lower(scopes,1)=1
          and cardinality(scopes) between 1 and 32
          -- The first regex excludes commas within elements; the second validates
          -- each element separately, with NULL serialized as an empty element.
          and array_to_string(scopes, '', '') collate "C" ~ '^[a-z0-9:_-]+$'
          and array_to_string(scopes, ',', '') collate "C" ~ '^[a-z][a-z0-9:_-]{0,63}(,[a-z][a-z0-9:_-]{0,63})*$') is true
      );
      if not exists (select from pg_constraint where conrelid='public.agent_oauth_grants'::regclass
        and conname='agent_oauth_grants_scopes_check' and conkey=array[scopes_attnum]
        and contype='c' and convalidated and not connoinherit and conislocal and coninhcount=0
        and pg_get_constraintdef(oid)=new_definition) then
        raise exception 'AGENT_OAUTH_SCOPE_CHECK_INVALID';
      end if;
    end if;
  end loop;

  select md5(coalesce(string_agg(md5(g::text), '' order by id), '')) into after_digest
    from public.agent_oauth_grants g;
  if before_digest is distinct from after_digest then
    raise exception 'AGENT_OAUTH_GRANT_HISTORY_CHANGED';
  end if;

  -- The existing table and RPC security boundary must still be intact before
  -- the single transaction can commit. Do not repair unexpected drift here.
  foreach role_name in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(role_name,'public.agent_oauth_grants','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
      or has_any_column_privilege(role_name,'public.agent_oauth_grants','SELECT,INSERT,UPDATE,REFERENCES') then
      raise exception 'AGENT_OAUTH_TABLE_SECURITY_INVALID';
    end if;
  end loop;
  foreach signature in array array[
    'public.agent_oauth_grant_create(uuid,uuid,text,text,text,text[],text)',
    'public.agent_oauth_grant_check(uuid,uuid,text,text,text,boolean)',
    'public.agent_oauth_grants_list(uuid,timestamptz,uuid)',
    'public.agent_oauth_grant_revoke(uuid,uuid)'
  ] loop
    fn := to_regprocedure(signature);
    if fn is null or (select prosecdef and prorettype='jsonb'::regtype and proconfig=array['search_path=pg_catalog'] from pg_proc where oid=fn) is distinct from true
      or has_function_privilege('anon',fn,'EXECUTE') or has_function_privilege('authenticated',fn,'EXECUTE')
      or not has_function_privilege('service_role',fn,'EXECUTE') then
      raise exception 'AGENT_OAUTH_RPC_SECURITY_INVALID';
    end if;
  end loop;
  fn := to_regprocedure('public.agent_oauth_grant_json(public.agent_oauth_grants)');
  if fn is null or (select not prosecdef and prorettype='jsonb'::regtype and proconfig=array['search_path=pg_catalog'] from pg_proc where oid=fn) is distinct from true
    or has_function_privilege('anon',fn,'EXECUTE') or has_function_privilege('authenticated',fn,'EXECUTE')
    or has_function_privilege('service_role',fn,'EXECUTE') then
    raise exception 'AGENT_OAUTH_RPC_SECURITY_INVALID';
  end if;
end $$;
notify pgrst, 'reload schema';
commit;
