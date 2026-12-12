-- #286. Optional assignment on ordinary entries only.
begin;
set local lock_timeout = '5s';
set local search_path = pg_catalog, public;

-- CREATE OR REPLACE must preserve the original capabilities.
do $owner$
declare fn text; rpc_id oid; approved_owner oid; service_oid oid;
begin
  select oid into strict approved_owner from pg_roles where rolname=current_user;
  select oid into strict service_oid from pg_roles where rolname='service_role';
  rpc_id := to_regprocedure('public.ledger_create(uuid,jsonb,bigint)');
  if not exists(select from pg_proc where oid=rpc_id and proowner=approved_owner and prosecdef) then
    raise exception 'LEDGER_RPC_OWNER';
  end if;
  if not has_function_privilege(current_user,rpc_id,'EXECUTE')
    or not has_function_privilege('service_role',rpc_id,'EXECUTE')
    or has_function_privilege('service_role',rpc_id,'EXECUTE WITH GRANT OPTION')
    or has_function_privilege('anon',rpc_id,'EXECUTE')
    or has_function_privilege('authenticated',rpc_id,'EXECUTE')
    or exists(select from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
      where p.oid=rpc_id and (acl.grantee not in (approved_owner,service_oid)
        or acl.grantor<>approved_owner or acl.privilege_type<>'EXECUTE'
        or (acl.grantee=service_oid and acl.is_grantable)))
    then raise exception 'LEDGER_RPC_ACL'; end if;
  foreach fn in array array['ledger_entry_json(public.ledger_entries)','ledger_entry_immutable()'] loop
    rpc_id := to_regprocedure('public.'||fn);
    if not exists(select from pg_proc where oid=rpc_id and proowner=approved_owner and not prosecdef)
      or exists(select from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
        where p.oid=rpc_id and acl.grantee<>approved_owner)
      then raise exception 'LEDGER_HELPER_ACL'; end if;
  end loop;
end $owner$;

-- Keep JS trim semantics, including vertical tab. The legacy ledger_trim
-- treats the letter v as whitespace on PostgreSQL. Keep old receipts intact.
create function public.ledger_project_trim(value text) returns text
language sql immutable strict set search_path = pg_catalog as $$
  select btrim(value, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
$$;
revoke all on function public.ledger_project_trim(text) from public, anon, authenticated, service_role;

-- Worker owns the product length limit. The original value is part of the
-- creation receipt even after the current assignment has changed.
alter table public.ledger_entries
  add column initial_project text check (initial_project = public.ledger_project_trim(initial_project) and octet_length(initial_project) between 1 and 2048),
  add column project text check (project = public.ledger_project_trim(project) and octet_length(project) between 1 and 2048),
  add constraint ledger_project_ordinary check (
    (parent_entry_id is null and transfer_id is null) or (initial_project is null and project is null));

create or replace function public.ledger_entry_immutable() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  if tg_op = 'DELETE' then raise exception 'LEDGER_IMMUTABLE' using errcode = '23514'; end if;
  if (new.id,new.owner_id,new.request_id,new.direction,new.amount_cents,new.occurred_at,new.account_id,new.transfer_id,new.category_code,new.note,new.parent_entry_id,new.created_at,new.initial_project)
    is distinct from (old.id,old.owner_id,old.request_id,old.direction,old.amount_cents,old.occurred_at,old.account_id,old.transfer_id,old.category_code,old.note,old.parent_entry_id,old.created_at,old.initial_project)
    or (old.deleted_at is not null and new.deleted_at is distinct from old.deleted_at)
    or (new.deleted_at is not null and new.project is distinct from old.project)
    then raise exception 'LEDGER_IMMUTABLE' using errcode = '23514'; end if;
  return new;
end $$;
create or replace function public.ledger_entry_json(p_entry public.ledger_entries) returns jsonb
language sql stable set search_path = pg_catalog, public as $$
  select jsonb_build_object('id', p_entry.id, 'direction', p_entry.direction, 'amountCents', p_entry.amount_cents,
    'occurredAt', to_char(p_entry.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'accountId', p_entry.account_id, 'transferId', p_entry.transfer_id,
    'accountName', (select a.name from public.ledger_accounts a where a.owner_id=p_entry.owner_id and a.id=p_entry.account_id), 'categoryCode', p_entry.category_code, 'note', p_entry.note,
    'parentEntryId', p_entry.parent_entry_id, 'createdAt', to_char(p_entry.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'status', case when p_entry.direction = 'expense' then
      (select case when coalesce(sum(r.amount_cents),0) = 0 then 'completed'
        when sum(r.amount_cents) = -p_entry.amount_cents then 'full-refund' else 'partial-refund' end
       from public.ledger_entries r where r.owner_id = p_entry.owner_id and r.parent_entry_id = p_entry.id and r.deleted_at is null and r.account_id is not null)
      else 'completed' end)
    || jsonb_strip_nulls(jsonb_build_object('project', coalesce(p_entry.project,
      (select parent.project from public.ledger_entries parent
        where parent.owner_id=p_entry.owner_id and parent.id=p_entry.parent_entry_id and parent.deleted_at is null))));
$$;

create or replace function public.ledger_create(p_owner uuid, p_input jsonb, p_version bigint) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v bigint; old public.ledger_entries; inserted_id uuid; input_request_id uuid; direction text;
  amount bigint; occurred timestamptz; input_account uuid; category text; note text; input_project text;
begin
  if p_owner is null or jsonb_typeof(p_input) is distinct from 'object' or
    not (p_input ?& array['requestId','direction','amountCents','occurredAt','accountId','categoryCode','note']) or
    (p_input - array['requestId','direction','amountCents','occurredAt','accountId','categoryCode','note','project']) <> '{}'::jsonb
    then raise exception 'INVALID_ENTRY'; end if;
  begin
    if jsonb_typeof(p_input->'amountCents') <> 'number' or (p_input->>'amountCents') !~ '^-?[0-9]+$' or
      exists (select from jsonb_each(p_input - 'amountCents') where jsonb_typeof(value) <> 'string') then raise exception 'INVALID_ENTRY'; end if;
    input_project := public.ledger_project_trim(p_input->>'project');
    if octet_length(input_project) not between 1 and 2048 then raise exception 'INVALID_ENTRY'; end if;
    input_request_id := (p_input->>'requestId')::uuid; direction := p_input->>'direction'; amount := (p_input->>'amountCents')::bigint;
    if (p_input->>'occurredAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.000)?Z$' then raise exception 'INVALID_ENTRY'; end if;
    occurred := (p_input->>'occurredAt')::timestamptz;
    input_account := (p_input->>'accountId')::uuid; category := p_input->>'categoryCode'; note := public.ledger_trim(p_input->>'note');
  exception when others then raise exception 'INVALID_ENTRY'; end;
  v := public.ledger_action_revision(p_owner, p_version, false);
  if v is null then
    if p_version is null then return jsonb_build_object('version',0,'accountType',null,'balanceCents',null); end if;
    raise exception 'LEDGER_VERSION_CHANGED';
  end if;
  select * into old from public.ledger_entries where owner_id = p_owner and ledger_entries.request_id = input_request_id;
  if found then
    if old.account_id is null then raise exception 'NOT_FOUND'; end if;
    if old.parent_entry_id is not null or old.transfer_id is not null or (old.direction,old.amount_cents,old.occurred_at,old.account_id,old.category_code,old.note,old.initial_project)
      is distinct from (direction,amount,occurred,input_account,category,note,input_project) then raise exception 'REQUEST_ID_REUSED'; end if;
    return jsonb_build_object('entryId',old.id,'version',v,'deleted',old.deleted_at is not null);
  end if;
  if p_version is null then
    return jsonb_build_object('version',v,'accountType',(select account_type from public.ledger_accounts where owner_id=p_owner and id=input_account),
      'balanceCents',(select balance_cents from public.ledger_accounts where owner_id=p_owner and id=input_account));
  end if;
  if p_version <> v then raise exception 'LEDGER_VERSION_CHANGED'; end if;
  if not exists(select from public.ledger_accounts where owner_id=p_owner and id=input_account) then raise exception 'ACCOUNT_NOT_FOUND'; end if;
  begin
    insert into public.ledger_entries(owner_id,request_id,direction,amount_cents,occurred_at,account_id,category_code,note,initial_project,project)
      values (p_owner,input_request_id,direction,amount,occurred,input_account,category,note,input_project,input_project) returning id into inserted_id;
  exception when check_violation or not_null_violation then raise exception 'INVALID_ENTRY'; end;
  perform public.ledger_apply_balance(p_owner,input_account,amount);
  update public.ledger_owner_revision set revision = revision + 1, updated_at = now() where owner_id = p_owner returning revision into v;
  return jsonb_build_object('entryId',inserted_id,'version',v,'deleted',false);
end $$;

create function public.ledger_set_project(p_owner uuid, p_id uuid, p_project text, p_version bigint) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v bigint; current_project text; parent uuid; transfer uuid; target text := public.ledger_project_trim(p_project);
begin
  if p_owner is null or p_id is null or octet_length(target) not between 1 and 2048 then raise exception 'INVALID_ENTRY'; end if;
  v := public.ledger_action_revision(p_owner,p_version,false);
  if p_version is not null and p_version is distinct from v then raise exception 'LEDGER_VERSION_CHANGED'; end if;
  select project,parent_entry_id,transfer_id into current_project,parent,transfer from public.ledger_entries
    where owner_id=p_owner and id=p_id and deleted_at is null;
  if p_version is null then
    return jsonb_build_object('version',coalesce(v,0),'entry',case when found then
      jsonb_build_object('parentEntryId',parent,'transferId',transfer) end);
  end if;
  if not found or parent is not null or transfer is not null then raise exception 'NOT_FOUND'; end if;
  if current_project is distinct from target then
    update public.ledger_entries set project=target where owner_id=p_owner and id=p_id;
    update public.ledger_owner_revision set revision=revision+1, updated_at=now() where owner_id=p_owner returning revision into v;
  end if;
  return jsonb_build_object('entryId',p_id,'version',v,'deleted',false);
end $$;

create function public.ledger_projects(p_owner uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v bigint;
begin
  if p_owner is null then raise exception 'INVALID_QUERY'; end if;
  v := public.ledger_action_revision(p_owner,null,false);
  if v is null then return jsonb_build_object('projects','[]'::jsonb,'version',0); end if;
  return jsonb_build_object('version',v,'projects',(
    select coalesce(jsonb_agg(distinct project order by project),'[]'::jsonb) from public.ledger_entries
      where owner_id=p_owner and deleted_at is null and project is not null));
end $$;

create function public.ledger_list_by_project(p_owner uuid, p_project text, p_account_id uuid default null, p_page integer default 1, p_start_date date default null, p_end_date date default null, p_version bigint default null) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v bigint; result jsonb; starts timestamptz; ends timestamptz;
begin
  p_project := public.ledger_project_trim(p_project);
  if p_owner is null or p_project is null or octet_length(p_project) not between 1 and 2048 or p_page is null or p_page < 1 or p_page > 1000000
    or (p_start_date is null) <> (p_end_date is null)
    or p_start_date > p_end_date or not isfinite(p_start_date) or not isfinite(p_end_date)
    or p_start_date < date '0001-01-01' or p_end_date > date '9999-12-31'
    or p_version < 0 or p_version > 9007199254740991 then raise exception 'INVALID_QUERY'; end if;
  starts := p_start_date::timestamp at time zone 'Asia/Shanghai';
  ends := (p_end_date + 1)::timestamp at time zone 'Asia/Shanghai';
  select revision into v from public.ledger_owner_revision where owner_id = p_owner for share;
  if not found then
    if p_version is not null and p_version <> 0 then raise exception 'LIST_CHANGED'; end if;
    return jsonb_build_object('items','[]'::jsonb,'total',0,'page',p_page,'pageSize',30,'netCents',0,'version',0);
  end if;
  if p_version is not null and p_version <> v then raise exception 'LIST_CHANGED'; end if;
  with matched as (
    select e as entry from public.ledger_entries e
      left join public.ledger_entries parent on parent.owner_id=e.owner_id and parent.id=e.parent_entry_id and parent.deleted_at is null
      where e.owner_id=p_owner and e.deleted_at is null and coalesce(e.project,parent.project)=p_project
        and (p_account_id is null or e.account_id=p_account_id)
        and (starts is null or e.occurred_at >= starts) and (ends is null or e.occurred_at < ends)
  ), page_rows as (
    select entry from matched order by (entry).occurred_at desc, (entry).id desc limit 30 offset (p_page::bigint-1)*30
  )
  select jsonb_build_object('total',count(*),'netCents',-coalesce(sum((entry).amount_cents),0),
    'page',p_page,'pageSize',30,'version',v,'items',(
      select coalesce(jsonb_agg(public.ledger_entry_json(r.entry) order by (r.entry).occurred_at desc, (r.entry).id desc),'[]'::jsonb)
        from page_rows r)) into result from matched;
  return result;
end $$;

revoke all on function public.ledger_set_project(uuid,uuid,text,bigint), public.ledger_projects(uuid),
  public.ledger_list_by_project(uuid,text,uuid,integer,date,date,bigint) from public, anon, authenticated, service_role;
grant execute on function public.ledger_set_project(uuid,uuid,text,bigint), public.ledger_projects(uuid),
  public.ledger_list_by_project(uuid,text,uuid,integer,date,date,bigint) to service_role;

do $verify$
declare fn text; role_name text;
begin
  if not exists(select from pg_class where oid='public.ledger_entries'::regclass and relrowsecurity) then raise exception 'LEDGER_RLS'; end if;
  foreach role_name in array array['anon','authenticated','service_role'] loop
    if has_table_privilege(role_name,'public.ledger_entries','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then raise exception 'LEDGER_TABLE_ACL'; end if;
    foreach fn in array array['ledger_set_project(uuid,uuid,text,bigint)','ledger_projects(uuid)',
      'ledger_list_by_project(uuid,text,uuid,integer,date,date,bigint)','ledger_create(uuid,jsonb,bigint)'] loop
      if has_function_privilege(role_name,'public.'||fn,'EXECUTE') <> (role_name='service_role') then raise exception 'LEDGER_RPC_ACL'; end if;
    end loop;
  end loop;
  if exists(select from public.ledger_entries where initial_project is not null or project is not null) then raise exception 'LEDGER_PROJECT_BACKFILL'; end if;
end $verify$;
notify pgrst, 'reload schema';
commit;
