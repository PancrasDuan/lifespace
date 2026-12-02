-- #258: fixed Ledger actions with a two-phase facts / commit contract.
-- p_version=NULL explicitly reads a consistent snapshot or settles a receipt.
-- p_version=version commits the same normalized command, only if facts remain current.
-- Existing normal writes already use the same owner row; no history is rewritten.
-- Incompatible with old Worker: stop all writers before installing and verify the
-- matching release before resuming. Remove old signatures in this transaction.
begin;
set local lock_timeout = '5s';
set local search_path = pg_catalog, public;

-- These are existing SECURITY DEFINER capabilities. Rebuilding a signature
-- assigns the creating role as owner, so require the reviewed original owner
-- to execute this transaction. A mixed/different owner or unexpected ACL is
-- schema drift: stop before dropping anything, never silently reassign it.
do $owner$
declare fn text; rpc_id oid; approved_owner oid; service_oid oid;
begin
  select oid into strict approved_owner from pg_roles where rolname=current_user;
  select oid into strict service_oid from pg_roles where rolname='service_role';
  foreach fn in array array['ledger_account_create(uuid,jsonb)','ledger_account_update(uuid,uuid,jsonb)','ledger_create(uuid,jsonb)','ledger_refund(uuid,uuid,jsonb)','ledger_transfer(uuid,jsonb)','ledger_delete(uuid,uuid,text)'] loop
    rpc_id := to_regprocedure('public.'||fn);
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
  end loop;
end $owner$;

drop function public.ledger_account_create(uuid,jsonb);
drop function public.ledger_account_update(uuid,uuid,jsonb);
drop function public.ledger_create(uuid,jsonb);
drop function public.ledger_refund(uuid,uuid,jsonb);
drop function public.ledger_transfer(uuid,jsonb);
drop function public.ledger_delete(uuid,uuid,text);

-- Technical JSON safe-integer capacity; Worker owns the smaller product range.
alter table public.ledger_accounts
  drop constraint ledger_accounts_balance_cents_check,
  add constraint ledger_accounts_balance_cents_check check (balance_cents between -9007199254740991 and 9007199254740991);
alter table public.ledger_balance_adjustments
  drop constraint ledger_balance_adjustments_before_cents_check,
  drop constraint ledger_balance_adjustments_check,
  add constraint ledger_balance_adjustments_before_cents_check check (before_cents between -9007199254740991 and 9007199254740991),
  add constraint ledger_balance_adjustments_after_cents_check check (after_cents between -9007199254740991 and 9007199254740991 and after_cents<>before_cents);

-- Every snapshot and commit uses the owner lock. On absent owner, prepare MUST
-- not read subsequent rows (a first write may appear in its next statement).
-- Only account creation may initialize an owner, and only during commit.
create function public.ledger_action_revision(p_owner uuid, p_version bigint, p_create_owner boolean) returns bigint
language plpgsql set search_path = pg_catalog, public as $$
declare v bigint;
begin
  if p_version<0 or p_version>9007199254740991 then raise exception 'LEDGER_VERSION_CHANGED'; end if;
  if p_version is null then
    select revision into v from public.ledger_owner_revision where owner_id=p_owner for share;
  else
    if p_create_owner then
      insert into public.ledger_owner_revision(owner_id) values(p_owner) on conflict do nothing;
    end if;
    select revision into v from public.ledger_owner_revision where owner_id=p_owner for update;
  end if;
  return v;
end $$;
revoke all on function public.ledger_action_revision(uuid,bigint,boolean) from public, anon, authenticated, service_role;

-- Atomic increment over checked current facts; product bounds were decided by
-- Worker on the exact revision. DB still rejects unrepresentable stored values.
create or replace function public.ledger_apply_balance(p_owner uuid,p_account uuid,p_delta bigint) returns void
language plpgsql set search_path = pg_catalog, public as $$
begin
  update public.ledger_accounts set balance_cents=balance_cents+p_delta, updated_at=now()
    where owner_id=p_owner and id=p_account and balance_cents+p_delta between -9007199254740991 and 9007199254740991;
  if not found then raise exception 'BALANCE_LIMIT'; end if;
end $$;

create function public.ledger_account_create(p_owner uuid, p_input jsonb, p_version bigint) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v bigint; prior public.ledger_accounts; inserted_id uuid;
  input_request uuid; account_name text; amount bigint; input_hash text;
begin
  if p_owner is null or jsonb_typeof(p_input) is distinct from 'object' or
    not (p_input ?& array['requestId','name','balanceCents']) or
    (p_input - array['requestId','name','balanceCents']) <> '{}'::jsonb then raise exception 'INVALID_ACCOUNT'; end if;
  begin
    if jsonb_typeof(p_input->'requestId') is distinct from 'string' or jsonb_typeof(p_input->'name') is distinct from 'string' or
      jsonb_typeof(p_input->'balanceCents') is distinct from 'number' or (p_input->>'balanceCents') !~ '^-?[0-9]+$' then raise exception 'INVALID_ACCOUNT'; end if;
    input_request := (p_input->>'requestId')::uuid;
    account_name := public.ledger_trim(p_input->>'name'); amount := (p_input->>'balanceCents')::bigint;
    if octet_length(account_name) not between 1 and 2048 or amount not between -9007199254740991 and 9007199254740991 then raise exception 'INVALID_ACCOUNT'; end if;
  exception when others then raise exception 'INVALID_ACCOUNT'; end;
  input_hash := encode(sha256(convert_to(jsonb_build_object('name', account_name, 'balanceCents', amount)::text, 'UTF8')), 'hex');
  v := public.ledger_action_revision(p_owner, p_version, true);
  if v is null then
    if p_version is null then return jsonb_build_object('version',0,'nameTaken',false); end if;
    raise exception 'LEDGER_VERSION_CHANGED';
  end if;
  select * into prior from public.ledger_accounts where owner_id = p_owner and request_id = input_request;
  if found then
    if prior.request_hash <> input_hash then raise exception 'REQUEST_ID_REUSED'; end if;
    return jsonb_build_object('accountId', prior.id, 'version', v);
  end if;
  if p_version is null then
    return jsonb_build_object('version',v,'nameTaken',exists(select from public.ledger_accounts where owner_id=p_owner and name=account_name));
  end if;
  if p_version <> v then raise exception 'LEDGER_VERSION_CHANGED'; end if;
  begin
    insert into public.ledger_accounts(owner_id, name, balance_cents, request_id, request_hash)
      values (p_owner, account_name, amount, input_request, input_hash) returning id into inserted_id;
  exception when unique_violation then raise exception 'ACCOUNT_NAME_TAKEN'; end;
  update public.ledger_owner_revision set revision = revision + 1, updated_at = now() where owner_id = p_owner returning revision into v;
  return jsonb_build_object('accountId', inserted_id, 'version', v);
end $$;

create function public.ledger_account_update(p_owner uuid, p_id uuid, p_input jsonb, p_version bigint) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v bigint; account public.ledger_accounts; prior public.ledger_accounts;
  input_request uuid; account_name text; amount bigint; expected bigint; input_hash text; normalized jsonb;
begin
  if p_owner is null or p_id is null or jsonb_typeof(p_input) is distinct from 'object' or not (p_input ? 'requestId') or
    (p_input - array['requestId','name','balanceCents','expectedBalanceCents']) <> '{}'::jsonb or
    (p_input ? 'balanceCents') <> (p_input ? 'expectedBalanceCents') then raise exception 'INVALID_ACCOUNT'; end if;
  begin
    if jsonb_typeof(p_input->'requestId') is distinct from 'string' then raise exception 'INVALID_ACCOUNT'; end if;
    input_request := (p_input->>'requestId')::uuid;
    normalized := jsonb_build_object('accountId', p_id);
    if p_input ? 'name' then
      if jsonb_typeof(p_input->'name') is distinct from 'string' then raise exception 'INVALID_ACCOUNT'; end if;
      account_name := public.ledger_trim(p_input->>'name');
      if octet_length(account_name) not between 1 and 2048 then raise exception 'INVALID_ACCOUNT'; end if;
      normalized := normalized || jsonb_build_object('name', account_name);
    end if;
    if p_input ? 'balanceCents' then
      if jsonb_typeof(p_input->'balanceCents') is distinct from 'number' or (p_input->>'balanceCents') !~ '^-?[0-9]+$' or
        jsonb_typeof(p_input->'expectedBalanceCents') is distinct from 'number' or (p_input->>'expectedBalanceCents') !~ '^-?[0-9]+$' then raise exception 'INVALID_ACCOUNT'; end if;
      amount := (p_input->>'balanceCents')::bigint; expected := (p_input->>'expectedBalanceCents')::bigint;
      if amount not between -9007199254740991 and 9007199254740991 or expected not between -9007199254740991 and 9007199254740991 then raise exception 'INVALID_ACCOUNT'; end if;
      normalized := normalized || jsonb_build_object('balanceCents', amount, 'expectedBalanceCents', expected);
    end if;
  exception when others then raise exception 'INVALID_ACCOUNT'; end;
  input_hash := encode(sha256(convert_to(normalized::text, 'UTF8')), 'hex');
  v := public.ledger_action_revision(p_owner, p_version, false);
  if v is null then
    if p_version is null then return jsonb_build_object('version',0,'balanceCents',null,'nameTaken',false); end if;
    raise exception 'LEDGER_VERSION_CHANGED';
  end if;
  -- The owner lock serializes lookup and append across ALL of this owner's accounts.
  -- Check settled requests (including rename/no-op) before current balance validation.
  -- The digest binds the original account and every submitted field.
  select * into prior from public.ledger_accounts
    where owner_id = p_owner and update_requests ? input_request::text;
  if found then
    if prior.update_requests->>input_request::text <> input_hash then raise exception 'REQUEST_ID_REUSED'; end if;
    return jsonb_build_object('accountId', prior.id, 'version', v);
  end if;
  select * into account from public.ledger_accounts where owner_id = p_owner and id = p_id;
  if p_version is null then
    return jsonb_build_object('version',v,'balanceCents',account.balance_cents,'nameTaken',
      exists(select from public.ledger_accounts where owner_id=p_owner and name=account_name and id<>p_id));
  end if;
  if p_version <> v then raise exception 'LEDGER_VERSION_CHANGED'; end if;
  if account.id is null then raise exception 'ACCOUNT_NOT_FOUND'; end if;
  if p_input ? 'balanceCents' and account.balance_cents <> expected then raise exception 'BALANCE_CHANGED'; end if;
  -- Appended in the same transaction as the business write; any failure rolls it back.
  update public.ledger_accounts set update_requests = update_requests || jsonb_build_object(input_request::text, input_hash)
    where owner_id = p_owner and id = p_id;
  account_name := coalesce(account_name, account.name); amount := coalesce(amount, account.balance_cents);
  if (account.name, account.balance_cents) is not distinct from (account_name, amount) then
    return jsonb_build_object('accountId', account.id, 'version', v);
  end if;
  begin
    update public.ledger_accounts set name = account_name, balance_cents = amount, updated_at = now() where owner_id = p_owner and id = p_id;
  exception when unique_violation then raise exception 'ACCOUNT_NAME_TAKEN'; end;
  if amount <> account.balance_cents then
    insert into public.ledger_balance_adjustments(owner_id,account_id,before_cents,after_cents,request_id,request_hash)
      values(p_owner,p_id,account.balance_cents,amount,input_request,input_hash);
  end if;
  update public.ledger_owner_revision set revision = revision + 1, updated_at = now() where owner_id = p_owner returning revision into v;
  return jsonb_build_object('accountId', account.id, 'version', v);
end $$;

create function public.ledger_create(p_owner uuid, p_input jsonb, p_version bigint) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v bigint; old public.ledger_entries; inserted_id uuid; input_request_id uuid; direction text;
  amount bigint; occurred timestamptz; input_account uuid; category text; note text;
begin
  if p_owner is null or jsonb_typeof(p_input) is distinct from 'object' or
    not (p_input ?& array['requestId','direction','amountCents','occurredAt','accountId','categoryCode','note']) or
    (p_input - array['requestId','direction','amountCents','occurredAt','accountId','categoryCode','note']) <> '{}'::jsonb
    then raise exception 'INVALID_ENTRY'; end if;
  begin
    if jsonb_typeof(p_input->'amountCents') <> 'number' or (p_input->>'amountCents') !~ '^-?[0-9]+$' or
      exists (select from jsonb_each(p_input - 'amountCents') where jsonb_typeof(value) <> 'string') then raise exception 'INVALID_ENTRY'; end if;
    input_request_id := (p_input->>'requestId')::uuid; direction := p_input->>'direction'; amount := (p_input->>'amountCents')::bigint;
    if (p_input->>'occurredAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.000)?Z$' then raise exception 'INVALID_ENTRY'; end if;
    occurred := (p_input->>'occurredAt')::timestamptz;
    input_account := (p_input->>'accountId')::uuid; category := p_input->>'categoryCode'; note := public.ledger_trim(p_input->>'note');
  exception when others then raise exception 'INVALID_ENTRY'; end;
  v := public.ledger_action_revision(p_owner, p_version, false);
  if v is null then
    if p_version is null then return jsonb_build_object('version',0,'balanceCents',null); end if;
    raise exception 'LEDGER_VERSION_CHANGED';
  end if;
  select * into old from public.ledger_entries where owner_id = p_owner and ledger_entries.request_id = input_request_id;
  if found then
    if old.account_id is null then raise exception 'NOT_FOUND'; end if;
    if old.parent_entry_id is not null or old.transfer_id is not null or (old.direction,old.amount_cents,old.occurred_at,old.account_id,old.category_code,old.note)
      is distinct from (direction,amount,occurred,input_account,category,note) then raise exception 'REQUEST_ID_REUSED'; end if;
    return jsonb_build_object('entryId',old.id,'version',v,'deleted',old.deleted_at is not null);
  end if;
  if p_version is null then
    return jsonb_build_object('version',v,'balanceCents',(select balance_cents from public.ledger_accounts where owner_id=p_owner and id=input_account));
  end if;
  if p_version <> v then raise exception 'LEDGER_VERSION_CHANGED'; end if;
  if not exists(select from public.ledger_accounts where owner_id=p_owner and id=input_account) then raise exception 'ACCOUNT_NOT_FOUND'; end if;
  begin
    insert into public.ledger_entries(owner_id,request_id,direction,amount_cents,occurred_at,account_id,category_code,note)
      values (p_owner,input_request_id,direction,amount,occurred,input_account,category,note) returning id into inserted_id;
  exception when check_violation or not_null_violation then raise exception 'INVALID_ENTRY'; end;
  perform public.ledger_apply_balance(p_owner,input_account,amount);
  update public.ledger_owner_revision set revision = revision + 1, updated_at = now() where owner_id = p_owner returning revision into v;
  return jsonb_build_object('entryId',inserted_id,'version',v,'deleted',false);
end $$;

create function public.ledger_refund(p_owner uuid, p_parent uuid, p_input jsonb, p_version bigint) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v bigint; old public.ledger_entries; parent public.ledger_entries; inserted_id uuid;
  input_request_id uuid; amount bigint; occurred timestamptz; note text; refunded bigint;
begin
  if p_owner is null or p_parent is null or jsonb_typeof(p_input) is distinct from 'object' or
    not (p_input ?& array['requestId','amountCents','occurredAt','note']) or
    (p_input - array['requestId','amountCents','occurredAt','note']) <> '{}'::jsonb then raise exception 'INVALID_ENTRY'; end if;
  begin
    if jsonb_typeof(p_input->'amountCents') <> 'number' or (p_input->>'amountCents') !~ '^[0-9]+$' or
      exists(select from jsonb_each(p_input - 'amountCents') where jsonb_typeof(value) <> 'string') then raise exception 'INVALID_ENTRY'; end if;
    input_request_id := (p_input->>'requestId')::uuid; amount := (p_input->>'amountCents')::bigint;
    if (p_input->>'occurredAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.000)?Z$' then raise exception 'INVALID_ENTRY'; end if;
    occurred := (p_input->>'occurredAt')::timestamptz; note := public.ledger_trim(p_input->>'note');
    if amount < 1 or amount > 9007199254740991 or octet_length(note) > 16384 then raise exception 'INVALID_ENTRY'; end if;
  exception when others then raise exception 'INVALID_ENTRY'; end;
  v := public.ledger_action_revision(p_owner, p_version, false);
  if v is null then
    if p_version is null then return jsonb_build_object('version',0,'parent',null,'balanceCents',null,'refundedCents',0); end if;
    raise exception 'LEDGER_VERSION_CHANGED';
  end if;
  -- Deduplicate all entries before checking current parent validity or remaining credit.
  select * into old from public.ledger_entries where owner_id = p_owner and request_id = input_request_id;
  if found then
    if old.account_id is null then raise exception 'NOT_FOUND'; end if;
    if (old.direction,old.parent_entry_id,old.amount_cents,old.occurred_at,old.note)
      is distinct from ('income'::text,p_parent,amount,occurred,note) then raise exception 'REQUEST_ID_REUSED'; end if;
    return jsonb_build_object('entryId',old.id,'version',v,'deleted',old.deleted_at is not null);
  end if;
  select * into parent from public.ledger_entries where owner_id = p_owner and id = p_parent and deleted_at is null and account_id is not null;
  if p_version is null then
    select coalesce(sum(amount_cents),0) into refunded from public.ledger_entries where owner_id=p_owner and parent_entry_id=p_parent and deleted_at is null;
    return jsonb_build_object('version',v,'parent',case when parent.id is not null then public.ledger_entry_json(parent) else null end,
      'balanceCents',(select balance_cents from public.ledger_accounts where owner_id=p_owner and id=parent.account_id),'refundedCents',refunded);
  end if;
  if p_version <> v then raise exception 'LEDGER_VERSION_CHANGED'; end if;
  if parent.id is null then raise exception 'NOT_FOUND'; end if;
  -- Structural parent relation: a refund is an associated ordinary expense fact.
  if parent.direction <> 'expense' or parent.parent_entry_id is not null or parent.transfer_id is not null then raise exception 'REFUND_PARENT_INVALID'; end if;
  begin
    insert into public.ledger_entries(owner_id,request_id,direction,amount_cents,occurred_at,account_id,category_code,note,parent_entry_id)
      values(p_owner,input_request_id,'income',amount,occurred,parent.account_id,parent.category_code,note,p_parent) returning id into inserted_id;
  exception when check_violation or not_null_violation then raise exception 'INVALID_ENTRY'; end;
  perform public.ledger_apply_balance(p_owner,parent.account_id,amount);
  update public.ledger_owner_revision set revision = revision + 1, updated_at = now() where owner_id = p_owner returning revision into v;
  return jsonb_build_object('entryId',inserted_id,'version',v,'deleted',false);
end $$;

create function public.ledger_transfer(p_owner uuid, p_input jsonb, p_version bigint) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v bigint; old public.ledger_entries; peer public.ledger_entries; input_request uuid;
  from_account uuid; to_account uuid; amount bigint; occurred timestamptz; note text;
  transfer uuid := gen_random_uuid(); out_id uuid; in_id uuid;
begin
  if p_owner is null or jsonb_typeof(p_input) is distinct from 'object' or
    not (p_input ?& array['requestId','fromAccountId','toAccountId','amountCents','occurredAt']) or
    (p_input - array['requestId','fromAccountId','toAccountId','amountCents','occurredAt','note']) <> '{}'::jsonb then raise exception 'INVALID_ENTRY'; end if;
  begin
    if jsonb_typeof(p_input->'amountCents') <> 'number' or (p_input->>'amountCents') !~ '^[0-9]+$' or
      exists(select from jsonb_each(p_input - 'amountCents') where jsonb_typeof(value) <> 'string') then raise exception 'INVALID_ENTRY'; end if;
    input_request := (p_input->>'requestId')::uuid; from_account := (p_input->>'fromAccountId')::uuid; to_account := (p_input->>'toAccountId')::uuid;
    amount := (p_input->>'amountCents')::bigint;
    if (p_input->>'occurredAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.000)?Z$' then raise exception 'INVALID_ENTRY'; end if;
    occurred := (p_input->>'occurredAt')::timestamptz; note := public.ledger_trim(coalesce(p_input->>'note',''));
    if from_account=to_account or amount<1 or amount>9007199254740991 or octet_length(note)>16384 then raise exception 'INVALID_ENTRY'; end if;
  exception when others then raise exception 'INVALID_ENTRY'; end;
  v := public.ledger_action_revision(p_owner, p_version, false);
  if v is null then
    if p_version is null then return jsonb_build_object('version',0,'fromBalanceCents',null,'toBalanceCents',null); end if;
    raise exception 'LEDGER_VERSION_CHANGED';
  end if;
  select * into old from public.ledger_entries where owner_id=p_owner and request_id=input_request;
  if found then
    if old.account_id is null then raise exception 'NOT_FOUND'; end if;
    if old.transfer_id is null or old.category_code<>'transfer_out' then raise exception 'REQUEST_ID_REUSED'; end if;
    select * into strict peer from public.ledger_entries where owner_id=p_owner and transfer_id=old.transfer_id and id<>old.id;
    if (old.account_id,peer.account_id,-old.amount_cents,old.occurred_at,old.note) is distinct from (from_account,to_account,amount,occurred,note)
      then raise exception 'REQUEST_ID_REUSED'; end if;
    return jsonb_build_object('transferId',old.transfer_id,'outEntryId',old.id,'inEntryId',peer.id,'version',v,'deleted',old.deleted_at is not null);
  end if;
  if p_version is null then
    return jsonb_build_object('version',v,
      'fromBalanceCents',(select balance_cents from public.ledger_accounts where owner_id=p_owner and id=from_account),
      'toBalanceCents',(select balance_cents from public.ledger_accounts where owner_id=p_owner and id=to_account));
  end if;
  if p_version <> v then raise exception 'LEDGER_VERSION_CHANGED'; end if;
  if (select count(*) from public.ledger_accounts where owner_id=p_owner and id in (from_account,to_account))<>2 then raise exception 'ACCOUNT_NOT_FOUND'; end if;
  begin
    insert into public.ledger_entries(owner_id,request_id,direction,amount_cents,occurred_at,account_id,category_code,note,transfer_id)
      values(p_owner,input_request,'expense',-amount,occurred,from_account,'transfer_out',note,transfer) returning id into out_id;
    insert into public.ledger_entries(owner_id,request_id,direction,amount_cents,occurred_at,account_id,category_code,note,transfer_id)
      values(p_owner,gen_random_uuid(),'income',amount,occurred,to_account,'transfer_in',note,transfer) returning id into in_id;
  exception when check_violation or not_null_violation then raise exception 'INVALID_ENTRY'; end;
  perform public.ledger_apply_balance(p_owner,from_account,-amount);
  perform public.ledger_apply_balance(p_owner,to_account,amount);
  update public.ledger_owner_revision set revision=revision+1, updated_at=now() where owner_id=p_owner returning revision into v;
  return jsonb_build_object('transferId',transfer,'outEntryId',out_id,'inEntryId',in_id,'version',v,'deleted',false);
end $$;

create function public.ledger_delete(p_owner uuid, p_id uuid, p_scope text, p_version bigint) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v bigint; entry public.ledger_entries; impact record; affected record;
begin
  if p_owner is null or p_id is null or p_scope is null or p_scope !~ '^[a-f0-9]{64}$' then raise exception 'INVALID_ENTRY'; end if;
  v := public.ledger_action_revision(p_owner, p_version, false);
  if v is null then
    if p_version is null then raise exception 'NOT_FOUND'; end if;
    raise exception 'LEDGER_VERSION_CHANGED';
  end if;
  select * into entry from public.ledger_entries where owner_id = p_owner and id = p_id and account_id is not null;
  if not found then raise exception 'NOT_FOUND'; end if;
  if entry.deleted_at is not null then return jsonb_build_object('entryId',p_id,'version',v,'deleted',true); end if;
  select * into impact from public.ledger_delete_scope(p_owner, p_id);
  if p_version is null then
    return jsonb_build_object('version',v,'scope',impact.scope,'balances',(
      select coalesce(jsonb_agg(jsonb_build_object('balanceCents',a.balance_cents,'deltaCents',-d.amount) order by a.id),'[]'::jsonb)
        from (select account_id,sum(amount_cents) amount from public.ledger_delete_targets(p_owner,p_id) group by account_id) d
        join public.ledger_accounts a on a.owner_id=p_owner and a.id=d.account_id));
  end if;
  if p_version <> v then raise exception 'LEDGER_VERSION_CHANGED'; end if;
  if impact.scope <> p_scope then raise exception 'DELETE_SCOPE_CHANGED'; end if;
  -- Aggregate the entire confirmed set before changing the current amount.
  -- Net reversal allows a parent and its refunds to cancel at the amount bound.
  for affected in select account_id, sum(amount_cents)::bigint as amount
    from public.ledger_delete_targets(p_owner,p_id) group by account_id loop
    perform public.ledger_apply_balance(p_owner,affected.account_id,-affected.amount);
  end loop;
  update public.ledger_entries set deleted_at=now()
    where owner_id=p_owner and id in (select id from public.ledger_delete_targets(p_owner,p_id));
  update public.ledger_owner_revision set revision = revision + 1, updated_at = now() where owner_id = p_owner returning revision into v;
  return jsonb_build_object('entryId',p_id,'version',v,'deleted',true);
end $$;
revoke all on function public.ledger_account_create(uuid,jsonb,bigint), public.ledger_account_update(uuid,uuid,jsonb,bigint), public.ledger_create(uuid,jsonb,bigint), public.ledger_refund(uuid,uuid,jsonb,bigint), public.ledger_transfer(uuid,jsonb,bigint), public.ledger_delete(uuid,uuid,text,bigint) from public, anon, authenticated, service_role;
grant execute on function public.ledger_account_create(uuid,jsonb,bigint), public.ledger_account_update(uuid,uuid,jsonb,bigint), public.ledger_create(uuid,jsonb,bigint), public.ledger_refund(uuid,uuid,jsonb,bigint), public.ledger_transfer(uuid,jsonb,bigint), public.ledger_delete(uuid,uuid,text,bigint) to service_role;

-- Keep exact helper isolation and verify the cutover before COMMIT.
do $verify$
declare tbl text; role_name text; fn text; t text; approved_owner oid; service_oid oid;
begin
  select oid into strict approved_owner from pg_roles where rolname=current_user;
  select oid into strict service_oid from pg_roles where rolname='service_role';
  foreach tbl in array array['ledger_owner_revision','ledger_accounts','ledger_entries','ledger_balance_adjustments'] loop
    if not exists(select from pg_class where oid=('public.'||tbl)::regclass and relrowsecurity) then raise exception 'LEDGER_RLS'; end if;
    foreach role_name in array array['anon','authenticated','service_role'] loop
      if has_table_privilege(role_name,'public.'||tbl,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then raise exception 'LEDGER_TABLE_ACL'; end if;
    end loop;
  end loop;
  foreach fn in array array['ledger_create(uuid,jsonb)','ledger_refund(uuid,uuid,jsonb)','ledger_transfer(uuid,jsonb)','ledger_account_create(uuid,jsonb)','ledger_account_update(uuid,uuid,jsonb)','ledger_delete(uuid,uuid,text)'] loop
    if to_regprocedure('public.'||fn) is not null then raise exception 'LEDGER_OLD_RPC'; end if;
  end loop;
  foreach fn in array array['ledger_account_create(uuid,jsonb,bigint)','ledger_account_update(uuid,uuid,jsonb,bigint)','ledger_create(uuid,jsonb,bigint)','ledger_refund(uuid,uuid,jsonb,bigint)','ledger_transfer(uuid,jsonb,bigint)','ledger_delete(uuid,uuid,text,bigint)','ledger_delete_preview(uuid,uuid)','ledger_accounts_list(uuid)','ledger_list(uuid,integer,date,date,bigint)','ledger_list_by_account(uuid,uuid,integer,date,date,bigint)','ledger_detail(uuid,uuid,bigint,bigint)'] loop
    foreach role_name in array array['anon','authenticated','service_role'] loop
      if has_function_privilege(role_name,'public.'||fn,'EXECUTE') <> (role_name='service_role') then raise exception 'LEDGER_RPC_ACL'; end if;
    end loop;
  end loop;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname in ('ledger_create','ledger_refund','ledger_transfer','ledger_account_create','ledger_account_update','ledger_delete')
        and p.prosecdef and p.proowner=approved_owner and p.pronargdefaults=0 and p.prorettype='jsonb'::regtype
        and 'search_path=pg_catalog, public'=any(p.proconfig))<>6 then raise exception 'LEDGER_RPC_SIGNATURE'; end if;
  if exists(select from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
      where n.nspname='public' and p.proname in ('ledger_create','ledger_refund','ledger_transfer','ledger_account_create','ledger_account_update','ledger_delete')
        and (acl.grantee not in (approved_owner,service_oid) or acl.grantor<>approved_owner
          or acl.privilege_type<>'EXECUTE' or (acl.grantee=service_oid and acl.is_grantable))) then raise exception 'LEDGER_RPC_ACL'; end if;
  if not exists(select from pg_proc where oid='public.ledger_action_revision(uuid,bigint,boolean)'::regprocedure
      and proowner=approved_owner and not prosecdef) then raise exception 'LEDGER_RPC_OWNER'; end if;
  foreach fn in array array['ledger_trim(text)','ledger_entry_json(public.ledger_entries)','ledger_account_json(public.ledger_accounts)','ledger_action_revision(uuid,bigint,boolean)','ledger_apply_balance(uuid,uuid,bigint)','ledger_delete_targets(uuid,uuid)','ledger_delete_scope(uuid,uuid)','ledger_entry_immutable()','ledger_transfer_pair()','ledger_account_immutable()','ledger_adjustment_immutable()'] loop
    foreach role_name in array array['anon','authenticated','service_role'] loop
      if has_function_privilege(role_name,'public.'||fn,'EXECUTE') then raise exception 'LEDGER_HELPER_ACL'; end if;
    end loop;
  end loop;
  foreach t in array array['ledger_entry_immutable','ledger_transfer_pair','ledger_account_immutable','ledger_adjustment_immutable'] loop
    if not exists(select from pg_trigger where tgname=t and not tgisinternal and tgenabled='O') then raise exception 'LEDGER_TRIGGER'; end if;
  end loop;
  if not exists(select from pg_trigger where tgrelid='public.ledger_entries'::regclass and tgname='ledger_transfer_pair' and tgdeferrable and tginitdeferred)
    or not exists(select from pg_constraint where conrelid='public.ledger_entries'::regclass and conname='ledger_entries_account_owner_fk' and convalidated)
    or not exists(select from pg_index where indexrelid='public.ledger_entries_transfer_direction'::regclass and indisvalid and indisunique)
    or not exists(select from pg_index where indexrelid='public.ledger_entries_owner_account_order_idx'::regclass and indisvalid)
    then raise exception 'LEDGER_STRUCTURE'; end if;
  if not exists(select from pg_constraint where conrelid='public.ledger_accounts'::regclass and conname='ledger_accounts_balance_cents_check' and convalidated)
    or (select count(*) from pg_constraint where conrelid='public.ledger_balance_adjustments'::regclass and convalidated
        and conname in ('ledger_balance_adjustments_before_cents_check','ledger_balance_adjustments_after_cents_check'))<>2
    then raise exception 'LEDGER_BALANCE_CONSTRAINT'; end if;
end $verify$;
notify pgrst, 'reload schema';
commit;
