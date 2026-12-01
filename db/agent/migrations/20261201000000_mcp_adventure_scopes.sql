-- #249: only widen the existing OAuth grant allowlist. Apply before the new Worker.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';
lock table public.agent_oauth_grants in access exclusive mode;
do $$
declare
  old_definition constant text := $old$CHECK ((((cardinality(scopes) >= 1) AND (cardinality(scopes) <= 4)) AND (scopes <@ ARRAY['ledger:accounts:read'::text, 'ledger:entries:read'::text, 'ledger:entries:create'::text, 'ledger:refunds:create'::text])))$old$;
  -- pg_dump/pg_restore deparses this same conjunction without the nested between AND.
  restored_old_definition constant text := $old$CHECK (((cardinality(scopes) >= 1) AND (cardinality(scopes) <= 4) AND (scopes <@ ARRAY['ledger:accounts:read'::text, 'ledger:entries:read'::text, 'ledger:entries:create'::text, 'ledger:refunds:create'::text])))$old$;
  new_definition constant text := $new$CHECK ((((cardinality(scopes) >= 1) AND (cardinality(scopes) <= 7)) AND (scopes <@ ARRAY['ledger:accounts:read'::text, 'ledger:entries:read'::text, 'ledger:entries:create'::text, 'ledger:refunds:create'::text, 'adventure:read'::text, 'adventure:planning:write'::text, 'adventure:completion:write'::text])))$new$;
  other_checks oid[];
  scopes_attnum smallint;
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
end $$;
notify pgrst, 'reload schema';
commit;
