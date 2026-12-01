-- #249: only widen the existing OAuth grant allowlist. Apply before the new Worker.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';
set local search_path = pg_catalog, public;
lock table public.agent_oauth_grants in access exclusive mode;
do $$
declare
  old_definition constant text := $old$CHECK ((((cardinality(scopes) >= 1) AND (cardinality(scopes) <= 4)) AND (scopes <@ ARRAY['ledger:accounts:read'::text, 'ledger:entries:read'::text, 'ledger:entries:create'::text, 'ledger:refunds:create'::text])))$old$;
  -- pg_dump/pg_restore deparses this same conjunction without the nested between AND.
  restored_old_definition constant text := $old$CHECK (((cardinality(scopes) >= 1) AND (cardinality(scopes) <= 4) AND (scopes <@ ARRAY['ledger:accounts:read'::text, 'ledger:entries:read'::text, 'ledger:entries:create'::text, 'ledger:refunds:create'::text])))$old$;
  new_definition constant text := $new$CHECK ((((cardinality(scopes) >= 1) AND (cardinality(scopes) <= 7)) AND (scopes <@ ARRAY['ledger:accounts:read'::text, 'ledger:entries:read'::text, 'ledger:entries:create'::text, 'ledger:refunds:create'::text, 'adventure:read'::text, 'adventure:planning:write'::text, 'adventure:completion:write'::text])))$new$;
  other_checks oid[];
  scopes_attnum smallint;
  fn regprocedure;
  signature text;
begin
  select attnum into strict scopes_attnum from pg_attribute
    where attrelid='public.agent_oauth_grants'::regclass and attname='scopes' and not attisdropped;
  if not exists (select from pg_constraint where conrelid='public.agent_oauth_grants'::regclass
    and conname='agent_oauth_grants_scopes_check' and conkey=array[scopes_attnum]
    and contype='c' and convalidated and not connoinherit and pg_get_constraintdef(oid) in (old_definition, restored_old_definition)) then
    raise exception 'AGENT_OAUTH_SCOPE_CHECK_UNEXPECTED';
  end if;
  select array_agg(oid order by oid) into other_checks from pg_constraint
    where conrelid='public.agent_oauth_grants'::regclass and conname<>'agent_oauth_grants_scopes_check';
  alter table public.agent_oauth_grants drop constraint agent_oauth_grants_scopes_check;
  alter table public.agent_oauth_grants add constraint agent_oauth_grants_scopes_check check (
    cardinality(scopes) between 1 and 7 and scopes <@ array[
      'ledger:accounts:read','ledger:entries:read','ledger:entries:create','ledger:refunds:create',
      'adventure:read','adventure:planning:write','adventure:completion:write']::text[]
  );
  if not exists (select from pg_constraint where conrelid='public.agent_oauth_grants'::regclass
    and conname='agent_oauth_grants_scopes_check' and conkey=array[scopes_attnum]
    and contype='c' and convalidated and not connoinherit and pg_get_constraintdef(oid)=new_definition)
    or other_checks is distinct from (select array_agg(oid order by oid) from pg_constraint
      where conrelid='public.agent_oauth_grants'::regclass and conname<>'agent_oauth_grants_scopes_check') then
    raise exception 'AGENT_OAUTH_SCOPE_CHECK_INVALID';
  end if;

  -- The existing table and RPC security boundary must still be intact before
  -- the single transaction can commit. Do not repair unexpected drift here.
  if not exists (select from pg_class where oid='public.agent_oauth_grants'::regclass and relrowsecurity)
    or has_table_privilege('anon','public.agent_oauth_grants','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_table_privilege('authenticated','public.agent_oauth_grants','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_table_privilege('service_role','public.agent_oauth_grants','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then
    raise exception 'AGENT_OAUTH_TABLE_SECURITY_INVALID';
  end if;
  foreach signature in array array[
    'public.agent_oauth_grant_create(uuid,uuid,text,text,text,text[],text)',
    'public.agent_oauth_grant_check(uuid,uuid,text,text,text,boolean)',
    'public.agent_oauth_grants_list(uuid,timestamptz,uuid)',
    'public.agent_oauth_grant_revoke(uuid,uuid)'
  ] loop
    fn := to_regprocedure(signature);
    if fn is null or not (select prosecdef from pg_proc where oid=fn)
      or has_function_privilege('anon',fn,'EXECUTE') or has_function_privilege('authenticated',fn,'EXECUTE')
      or not has_function_privilege('service_role',fn,'EXECUTE') then
      raise exception 'AGENT_OAUTH_RPC_SECURITY_INVALID';
    end if;
  end loop;
  fn := to_regprocedure('public.agent_oauth_grant_json(public.agent_oauth_grants)');
  if fn is null or (select prosecdef from pg_proc where oid=fn)
    or has_function_privilege('anon',fn,'EXECUTE') or has_function_privilege('authenticated',fn,'EXECUTE')
    or has_function_privilege('service_role',fn,'EXECUTE') then
    raise exception 'AGENT_OAUTH_RPC_SECURITY_INVALID';
  end if;
  if not exists (select from pg_index where indexrelid=to_regclass('public.agent_oauth_grants_owner_created')
    and indrelid='public.agent_oauth_grants'::regclass and indisvalid
    and pg_get_indexdef(indexrelid)='CREATE INDEX agent_oauth_grants_owner_created ON public.agent_oauth_grants USING btree (owner_id, created_at DESC, id)')
    or (select count(*) from pg_constraint c join pg_index i on i.indexrelid=c.conindid
      where c.conrelid='public.agent_oauth_grants'::regclass and i.indisvalid
      and ((c.conname='agent_oauth_grants_pkey' and c.contype='p')
        or (c.conname='agent_oauth_grants_consent_hash_key' and c.contype='u'))) <> 2 then
    raise exception 'AGENT_OAUTH_INDEX_INVALID';
  end if;
end $$;
notify pgrst, 'reload schema';
commit;
