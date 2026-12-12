begin;
do $projects$
declare
  owner_id_test uuid := gen_random_uuid();
  other_owner uuid := gen_random_uuid();
  wallet uuid; expense uuid; refund uuid; payload jsonb; page jsonb; receipt jsonb;
begin
  assert public.ledger_projects(owner_id_test) = '{"projects":[],"version":0}'::jsonb;
  wallet := (public.ledger_account_create(owner_id_test,jsonb_build_object(
    'requestId',gen_random_uuid(),'accountType','other','name','合成账户','balanceCents',0),0)->>'accountId')::uuid;
  payload := jsonb_build_object('requestId',gen_random_uuid(),'amountCents',-1000,'direction','expense',
    'accountId',wallet,'occurredAt','2025-01-01T15:59:59Z','categoryCode','dining','note','','project','　v旅行v ');
  begin
    perform public.ledger_create(owner_id_test,payload || '{"project":" "}',null);
    raise exception 'accepted blank project';
  exception when raise_exception then assert sqlerrm='INVALID_ENTRY'; end;
  expense := (public.ledger_create(owner_id_test,payload,1)->>'entryId')::uuid;
  refund := (public.ledger_refund(owner_id_test,expense,jsonb_build_object('requestId',gen_random_uuid(),
    'amountCents',300,'occurredAt','2025-01-01T16:00:00Z','note',''),2)->>'entryId')::uuid;
  assert public.ledger_projects(owner_id_test) = '{"projects":["v旅行v"],"version":3}'::jsonb;
  assert public.ledger_set_project(owner_id_test,refund,'B',null) = jsonb_build_object('version',3,'entry',jsonb_build_object('parentEntryId',expense,'transferId',null));
  assert public.ledger_set_project(other_owner,expense,'B',null) = '{"version":0,"entry":null}'::jsonb;
  assert public.ledger_set_project(owner_id_test,expense,'B',null) = '{"version":3,"entry":{"parentEntryId":null,"transferId":null}}'::jsonb;
  receipt := public.ledger_set_project(owner_id_test,expense,' B ',3);
  assert receipt = jsonb_build_object('entryId',expense,'version',4,'deleted',false);
  assert public.ledger_set_project(owner_id_test,expense,'B',4) = receipt;
  begin
    perform public.ledger_set_project(owner_id_test,expense,'B',3);
    raise exception 'accepted stale project version';
  exception when raise_exception then assert sqlerrm='LEDGER_VERSION_CHANGED'; end;
  assert public.ledger_create(owner_id_test,payload,1) = receipt;
  begin
    perform public.ledger_create(owner_id_test,payload || '{"project":"B"}',null);
    raise exception 'accepted conflicting creation';
  exception when raise_exception then assert sqlerrm='REQUEST_ID_REUSED'; end;
  begin
    update public.ledger_entries set initial_project='B' where id=expense;
    raise exception 'changed original project';
  exception when check_violation then assert sqlerrm='LEDGER_IMMUTABLE'; end;
  assert (select balance_cents=-700 from public.ledger_accounts where id=wallet);
  page := public.ledger_list_by_project(owner_id_test,'B',wallet,1,'2025-01-02','2025-01-02',4);
  assert page @> '{"total":1,"netCents":-300,"items":[{"project":"B"}]}'::jsonb;
  assert public.ledger_list_by_project(other_owner,'B') @> '{"total":0,"netCents":0}'::jsonb;
  assert public.ledger_list_by_project(owner_id_test,'B',gen_random_uuid()) @> '{"total":0,"netCents":0}'::jsonb;
  assert public.ledger_set_project(owner_id_test,expense,null,4)->>'version'='5';
  assert public.ledger_projects(owner_id_test) = '{"projects":[],"version":5}'::jsonb;
  assert not (public.ledger_list(owner_id_test,1,null,null,5)->'items'->0 ? 'project');
  for i in 1..31 loop
    perform public.ledger_create(owner_id_test,payload || jsonb_build_object('requestId',gen_random_uuid(),
      'direction','income','categoryCode','salary','amountCents',20),4+i);
  end loop;
  page := public.ledger_list_by_project(owner_id_test,'v旅行v',wallet,2);
  assert page @> '{"total":31,"page":2,"netCents":-620,"version":36}'::jsonb and jsonb_array_length(page->'items')=1;
end $projects$;
rollback;
