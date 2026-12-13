-- Isolated test only. This subtransaction fails after the subject insert.
do $$
declare
  owner_a uuid:=gen_random_uuid();
  owner_b uuid:=gen_random_uuid();
  tid uuid:=gen_random_uuid();
  group_a uuid:=gen_random_uuid();
  role_name text;
begin
  assert (select count(*) from pg_tables where schemaname='tasks_v1' and rowsecurity)=9;
  foreach role_name in array array['anon','authenticated','service_role'] loop
    assert not has_schema_privilege(role_name,'tasks_v1','usage');
    assert has_function_privilege(role_name,'public.tasks_snapshot(uuid,uuid)','execute')=(role_name='service_role');
    assert has_function_privilege(role_name,'public.tasks_commit(uuid,uuid,text,bigint,date,text,jsonb)','execute')=(role_name='service_role');
  end loop;
  begin
    perform public.tasks_commit(owner_a,gen_random_uuid(),'test',0,null,'create',
      jsonb_build_object('taskId',tid,'kind','task','title','回滚','priority',0,'pinned',false,'note','',
       'plan',jsonb_build_object('id',gen_random_uuid(),'completion_mode','binary','target_amount',0)));
    raise exception 'expected check violation';
  exception when check_violation then null;
  end;
  assert not exists(select from tasks_v1.task_accounts where owner_id=owner_a);
  assert not exists(select from tasks_v1.tasks where owner_id=owner_a);
  assert not exists(select from tasks_v1.task_request_receipts where owner_id=owner_a);
  insert into tasks_v1.task_groups(owner_id,id,name,name_key) values(owner_a,group_a,'测试','测试');
  begin
    insert into tasks_v1.tasks(owner_id,id,kind,title,group_id) values(owner_b,tid,'task','测试',group_a);
    raise exception 'expected owner FK failure';
  exception when foreign_key_violation then null;
  end;
end $$;
