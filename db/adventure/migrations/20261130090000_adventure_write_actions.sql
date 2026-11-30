-- #244 P1: coordinated function-contract replacement, no business-row migration.
begin;
create schema adventure_private;
revoke all on schema adventure_private from public, anon, authenticated;
grant usage on schema adventure_private to service_role;

-- A write context is transaction-local, not a persisted object.
create type adventure_private.write_context as (
  command jsonb, revision bigint, occurred_at timestamptz, receipt jsonb
);
revoke usage on type adventure_private.write_context from public, anon, authenticated;
grant usage on type adventure_private.write_context to service_role;

create function adventure_private.begin_write(
  p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_type text,p_recurring boolean
) returns adventure_private.write_context language plpgsql security invoker set search_path='' as $$
declare
  v_account public.adventure_accounts; v_prior public.adventure_events;
  p_command jsonb; v_hash text; v_now timestamptz;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' or p_payload ? 'type' then raise exception 'INVALID_COMMAND'; end if;
  p_command:=jsonb_build_object('type',p_type)||p_payload;
  v_hash:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');

  if octet_length(p_command::text)>32768 then raise exception 'COMMAND_TOO_LARGE'; end if;
  if p_owner is null or p_request_id is null or p_request_id !~ '^[A-Za-z0-9_-]{8,128}$'
    or p_expected_version is null or p_expected_version not between 0 and 9007199254740991
    or p_command is null or jsonb_typeof(p_command) is distinct from 'object' then raise exception 'INVALID_COMMAND'; end if;
  insert into public.adventure_accounts(owner_id) values(p_owner) on conflict do nothing;
  select * into strict v_account from public.adventure_accounts where owner_id=p_owner for update;
  select * into v_prior from public.adventure_events where owner_id=p_owner and request_id=p_request_id;
  if found then
    if v_prior.command_hash<>v_hash then raise exception 'REQUEST_ID_REUSED'; end if;
    if jsonb_typeof(v_prior.snapshot->'result') is distinct from 'object'
      or jsonb_typeof(v_prior.snapshot->'result'->'entityId') is distinct from 'string'
      or jsonb_typeof(v_prior.snapshot->'result'->'message') is distinct from 'string'
      or not public.adventure_receipt_safe(v_prior.snapshot->'result','result') then raise exception 'REPLAY_UNAVAILABLE'; end if;
    return (p_command,v_prior.applied_revision,null::timestamptz,jsonb_build_object('version',v_prior.applied_revision,'result',v_prior.snapshot->'result'))::adventure_private.write_context;
  end if;

  v_now:=clock_timestamp();
  if p_recurring then
    if jsonb_typeof(p_command->'today') is distinct from 'string' or p_command->>'today' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'INVALID_COMMAND'; end if;
    if (p_command->>'today')::date<>(v_now at time zone 'Asia/Shanghai')::date then raise exception 'PLANNING_DATE_CHANGED'; end if;
  end if;
  if v_account.revision<>p_expected_version then raise exception 'VERSION_CONFLICT'; end if;
  if v_account.revision>=9007199254740991 then raise exception 'CAPACITY_REACHED'; end if;

  return (p_command,v_account.revision,v_now,null::jsonb)::adventure_private.write_context;
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function adventure_private.advance_account(p_owner uuid,p_revision bigint,p_now timestamptz,p_delta bigint)
returns void language plpgsql security invoker set search_path='' as $$
begin
  if (select total_xp::numeric+p_delta from public.adventure_accounts where owner_id=p_owner) not between 0 and 9007199254740991 then raise exception 'CAPACITY_REACHED'; end if;
  update public.adventure_accounts set total_xp=total_xp+p_delta,revision=p_revision+1,updated_at=p_now where owner_id=p_owner;
  if (select total_xp from public.adventure_accounts where owner_id=p_owner)<>(select coalesce(sum(amount),0) from public.adventure_events
    where owner_id=p_owner and kind in ('task_completed','goal_achieved') and invalidated_at is null) then raise exception 'INCONSISTENT_REWARDS'; end if;
end $$;

-- Caller checks destination eligibility in the locked transaction.
create function adventure_private.resolve_destination(p_owner uuid,p_destination text,p_now timestamptz)
returns public.adventure_goals language plpgsql security invoker set search_path='' as $$
declare g public.adventure_goals;
begin
  if p_destination='' then
    select * into g from public.adventure_goals where owner_id=p_owner and kind='inbox';
    if not found then
      insert into public.adventure_goals(owner_id,kind,title,standards,created_at,updated_at)
        values(p_owner,'inbox','独立任务','["系统收纳目标，仅承接独立任务。"]',p_now,p_now) returning * into g;
    end if;
  else
    select * into strict g from public.adventure_goals where owner_id=p_owner and id=p_destination::uuid;
  end if;
  return g;
end $$;

create function adventure_private.finish_goal(
  p_owner uuid,p_request_id text,p_revision bigint,p_command jsonb,p_now timestamptz,
  p_goal uuid,p_kind text,p_snapshot jsonb,p_message text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_result jsonb;
begin
  v_result:=jsonb_build_object('entityId',p_goal,'message',p_message);
  insert into public.adventure_events(owner_id,event_group_id,kind,entity_type,entity_id,goal_id,occurred_at,occurred_on,actor_owner_id,
    request_id,command_hash,command_type,applied_revision,snapshot,created_at)
    values(p_owner,gen_random_uuid(),p_kind,'goal',p_goal,p_goal,p_now,(p_now at time zone 'Asia/Shanghai')::date,p_owner,
      p_request_id,encode(sha256(convert_to(p_command::text,'UTF8')),'hex'),p_command->>'type',p_revision+1,p_snapshot||jsonb_build_object('result',v_result),p_now);
  perform adventure_private.advance_account(p_owner,p_revision,p_now,0);
  return jsonb_build_object('version',p_revision+1,'result',v_result);
end $$;

create function public.adventure_create_goal(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'createGoal',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_goal public.adventure_goals; v_order bigint;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform public.adventure_planning_check(p_owner,p_command);
  select coalesce(max(sort_order),-1)+1 into v_order from public.adventure_goals where owner_id=p_owner and kind='real' and status='active';
  if v_order>9007199254740991 then raise exception 'CAPACITY_REACHED'; end if;
  insert into public.adventure_goals(owner_id,title,standards,category_label,sort_order,created_at,updated_at)
    values(p_owner,btrim(p_command->>'title'),p_command->'standards',nullif(btrim(p_command->>'categoryLabel',U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'),''),v_order,p_now,p_now) returning * into v_goal;
    return adventure_private.finish_goal(p_owner,p_request_id,p_revision,p_command,p_now,v_goal.id,'goal_created',jsonb_build_object('before',null,'after',to_jsonb(v_goal)-'owner_id'),'已创建');
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_edit_goal(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'editGoal',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_goal public.adventure_goals; v_before jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform public.adventure_planning_check(p_owner,p_command);
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=(p_command->>'id')::uuid;
  v_before:=to_jsonb(v_goal)-'owner_id';
  update public.adventure_goals set title=btrim(p_command->>'title'),standards=p_command->'standards',
    category_label=case when p_command ? 'categoryLabel' then nullif(btrim(p_command->>'categoryLabel',U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'),'') else category_label end,updated_at=p_now
    where owner_id=p_owner and id=v_goal.id returning * into v_goal;
    return adventure_private.finish_goal(p_owner,p_request_id,p_revision,p_command,p_now,v_goal.id,'goal_updated',jsonb_build_object('before',v_before,'after',to_jsonb(v_goal)-'owner_id'),'已保存');
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_reorder_goals(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'reorderGoals',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_goal public.adventure_goals; v_before jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform public.adventure_planning_check(p_owner,p_command);
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=(p_command->>'id')::uuid;
  v_before:=jsonb_build_object('goalIds',(select jsonb_agg(id order by sort_order,id) from public.adventure_goals where owner_id=p_owner and kind='real' and status='active'));
  with ordered as (
    select id,row_number() over(order by sort_order,id) as ord from public.adventure_goals where owner_id=p_owner and kind='real' and status='active'
  ), source as (select ord from ordered where id=v_goal.id), target as (
    select s.ord old_ord,case when p_command ? 'targetId' then (select ord from ordered where id=(p_command->>'targetId')::uuid)
      when p_command->>'direction'='up' then greatest(s.ord-1,1) else least(s.ord+1,(select max(ord) from ordered)) end new_ord from source s
  ), moved as (
    select o.id,case when o.id=v_goal.id then t.new_ord when t.new_ord<t.old_ord and o.ord>=t.new_ord and o.ord<t.old_ord then o.ord+1
      when t.new_ord>t.old_ord and o.ord<=t.new_ord and o.ord>t.old_ord then o.ord-1 else o.ord end ord from ordered o cross join target t
  ) update public.adventure_goals g set sort_order=m.ord-1,updated_at=p_now from moved m where g.owner_id=p_owner and g.id=m.id;
    return adventure_private.finish_goal(p_owner,p_request_id,p_revision,p_command,p_now,v_goal.id,'goal_reordered',jsonb_build_object('before',v_before,'after',jsonb_build_object('goalIds',(select jsonb_agg(id order by sort_order,id) from public.adventure_goals where owner_id=p_owner and kind='real' and status='active'))),'已保存');
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_end_goal(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'endGoal',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_today date:=(p_now at time zone 'Asia/Shanghai')::date;
  v_goal public.adventure_goals; v_before jsonb; v_impact jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform public.adventure_lifecycle_check(p_owner,p_command,v_today);
  v_impact:=public.adventure_lifecycle_impact(p_owner,p_command,v_today);
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=(p_command->>'id')::uuid;
  v_before:=to_jsonb(v_goal)-'owner_id';
  update public.adventure_goals set status='ended',focused=false,terminated_at=p_now,termination_cause='ended',updated_at=p_now
    where owner_id=p_owner and id=v_goal.id returning * into v_goal;
  return adventure_private.finish_goal(p_owner,p_request_id,p_revision,p_command,p_now,v_goal.id,'goal_ended',jsonb_build_object('before',v_before,'after',to_jsonb(v_goal)-'owner_id','impact',v_impact),'目标已结束');
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_achieve_goal(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'achieveGoal',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_goal public.adventure_goals;
  v_plan jsonb;
  v_reward jsonb;
  v_amount bigint;
  v_event uuid:=gen_random_uuid();
  v_source jsonb;
  v_before jsonb;
  v_after jsonb;
  v_unlocked jsonb;
  v_result jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform public.adventure_planning_check(p_owner,p_command);
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=(p_command->>'id')::uuid;
  v_before:=public.adventure_growth(p_owner);
  v_plan:=public.adventure_goal_reward(p_owner,v_goal.id,coalesce((p_command->>'coefficient')::integer,1));
  v_reward:=v_plan->'reward';v_amount:=(v_reward->>'amount')::bigint;
  if (v_before->>'totalXp')::bigint>9007199254740991-v_amount then raise exception 'CAPACITY_REACHED'; end if;
  v_source:=jsonb_build_object('goalId',v_goal.id,'title',v_goal.title,'standards',v_goal.standards,
    'categoryLabel',v_goal.category_label,'actionSources',v_plan->'actionSources',
    'stoppedTasks',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'title',title,'description',description,'plannedOn',planned_on) order by planned_on,created_at,id),'[]')
      from public.adventure_tasks where owner_id=p_owner and goal_id=v_goal.id and status='pending' and deleted_at is null));
  if octet_length(v_source::text)>900000 then raise exception 'CAPACITY_REACHED'; end if;
  update public.adventure_goals set status='achieved',focused=false,terminated_at=p_now,termination_cause='achieved',
    achieved_at=p_now,achieved_on=(p_now at time zone 'Asia/Shanghai')::date,
    attainment_coefficient=coalesce((p_command->>'coefficient')::integer,1),attainment_reflection=btrim(coalesce(p_command->>'reflection','')),
    attainment_action_count=(v_reward->'calculation'->>'count')::integer,
    attainment_action_ids=array(select value::uuid from jsonb_array_elements_text(v_reward->'calculation'->'actionIds')),
    attainment_snapshot=v_source,updated_at=p_now where owner_id=p_owner and id=v_goal.id;
  insert into public.adventure_events(id,owner_id,event_group_id,kind,entity_type,entity_id,goal_id,
    occurred_at,occurred_on,actor_owner_id,request_id,command_hash,command_type,applied_revision,amount,calculation,snapshot,created_at)
    values(v_event,p_owner,gen_random_uuid(),'goal_achieved','goal',v_goal.id,v_goal.id,p_now,(p_now at time zone 'Asia/Shanghai')::date,
      p_owner,p_request_id,encode(sha256(convert_to(p_command::text,'UTF8')),'hex'),'achieveGoal',p_revision+1,v_amount,v_reward->'calculation',
      v_source||jsonb_build_object('before',to_jsonb(v_goal)-'owner_id','reflection',btrim(coalesce(p_command->>'reflection',''))),p_now);
  perform adventure_private.advance_account(p_owner,p_revision,p_now,v_amount);
  v_after:=public.adventure_growth(p_owner);
  select coalesce(jsonb_agg(a->>'label'),'[]') into v_unlocked from jsonb_array_elements(v_after->'achievements') a
    where (a->>'unlocked')::boolean and not exists(select 1 from jsonb_array_elements(v_before->'achievements') b where b->>'id'=a->>'id' and (b->>'unlocked')::boolean);
  v_result:=jsonb_build_object('entityId',v_goal.id,'achievementId',v_event,'reward',v_reward,
    'message','目标已达成，获得 '||v_amount||' 点经验' || case when (v_after->>'level')::bigint>(v_before->>'level')::bigint then '，升至 '||(v_after->>'level')||' 级' else '' end
      || case when jsonb_array_length(v_unlocked)>0 then '，点亮：'||(select string_agg(value,'、') from jsonb_array_elements_text(v_unlocked)) else '' end,
    'growthChange',jsonb_build_object('xpDelta',v_amount,'before',v_before,'after',v_after,'unlocked',v_unlocked,'lost','[]'::jsonb));
  if octet_length(v_result::text)>1000000 then raise exception 'CAPACITY_REACHED'; end if;
  update public.adventure_events set snapshot=snapshot||jsonb_build_object('result',v_result) where owner_id=p_owner and id=v_event;
  return jsonb_build_object('version',p_revision+1,'result',v_result);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

-- The task change has already been applied by its dedicated RPC. Only event,
-- reward accounting and receipt belong here, within the same transaction.
create function adventure_private.finish_task(
  p_owner uuid,p_request_id text,p_revision bigint,p_command jsonb,p_now timestamptz,
  v_task public.adventure_tasks,v_goal public.adventure_goals,v_before jsonb,v_done public.adventure_events,
  v_kind text,v_delta bigint,v_before_growth jsonb,v_impact jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v_type text:=p_command->>'type'; v_today date:=(p_now at time zone 'Asia/Shanghai')::date;
  v_event uuid:=gen_random_uuid(); v_group uuid:=gen_random_uuid();
  v_after jsonb; v_snapshot jsonb; v_after_growth jsonb; v_reward jsonb; v_result jsonb; v_unlocked jsonb; v_lost jsonb;
begin
  v_after:=to_jsonb(v_task)-'owner_id';
  v_snapshot:=jsonb_build_object('before',v_before,'after',v_after,'title',v_task.title,'description',v_task.description,
    'completionId',case when v_type='cancelTaskCompletion' then v_done.id end,
    'plannedOn',v_task.planned_on,
    'goalTitle',case when v_goal.kind='real' then v_goal.title end,'goalStandards',case when v_goal.kind='real' then v_goal.standards end,
    'impact',v_impact);
  if v_kind='task_rescheduled' then
    v_snapshot:=v_snapshot||jsonb_build_object('oldPlannedOn',v_before->>'planned_on','newPlannedOn',v_task.planned_on,
      'sourceEventId',(select id from public.adventure_events where owner_id=p_owner and task_id=v_task.id
        and kind in ('task_created','task_rescheduled') order by applied_revision desc,id desc limit 1));
  end if;
  if v_before is not null and (v_before->>'goal_id')::uuid<>v_task.goal_id then
    v_snapshot:=v_snapshot||jsonb_build_object('origin',(select jsonb_build_object('goalId',case when g.kind='real' then g.id end,'goalTitle',case when g.kind='real' then g.title end) from public.adventure_goals g where g.owner_id=p_owner and g.id=(v_before->>'goal_id')::uuid));
  end if;
  if v_type='completeTask' then
    v_snapshot:=v_snapshot||jsonb_build_object('categoryLabel',case when v_goal.kind='real' then v_goal.category_label end);
    v_reward:=jsonb_build_object('amount',v_delta,'calculation',jsonb_build_object(
      'type','fixed_task','completionId',v_event,'count',1,'coefficient',1));
  elsif v_type='cancelTaskCompletion' then
    v_reward:=jsonb_build_object('amount',v_done.amount,'calculation',v_done.calculation);
  end if;
  insert into public.adventure_events(id,owner_id,event_group_id,kind,entity_type,entity_id,task_id,goal_id,
    occurred_at,occurred_on,actor_owner_id,request_id,command_hash,command_type,applied_revision,amount,calculation,snapshot,created_at)
    values(v_event,p_owner,v_group,v_kind,'task',v_task.id,v_task.id,case when v_goal.kind='real' then v_goal.id end,
      p_now,v_today,p_owner,p_request_id,encode(sha256(convert_to(p_command::text,'UTF8')),'hex'),v_type,p_revision+1,
      case when v_type='completeTask' then v_delta end,case when v_type='completeTask' then v_reward->'calculation' end,v_snapshot,p_now);
  if v_type='cancelTaskCompletion' then
    update public.adventure_events set invalidated_at=p_now,invalidated_by_event_id=v_event
      where owner_id=p_owner and id=v_done.id and invalidated_at is null;
  end if;
  perform adventure_private.advance_account(p_owner,p_revision,p_now,v_delta);
  v_after_growth:=public.adventure_growth(p_owner);
  select coalesce(jsonb_agg(a->>'label'),'[]'::jsonb) into v_unlocked from jsonb_array_elements(v_after_growth->'achievements') a
    where (a->>'unlocked')::boolean and not exists(select 1 from jsonb_array_elements(v_before_growth->'achievements') b where b->>'id'=a->>'id' and (b->>'unlocked')::boolean);
  select coalesce(jsonb_agg(b->>'label'),'[]'::jsonb) into v_lost from jsonb_array_elements(v_before_growth->'achievements') b
    where (b->>'unlocked')::boolean and not exists(select 1 from jsonb_array_elements(v_after_growth->'achievements') a where a->>'id'=b->>'id' and (a->>'unlocked')::boolean);
  v_result:=jsonb_build_object('entityId',v_task.id,'message',case v_type
    when 'createTask' then '已创建任务' when 'editTask' then '已保存任务'
    when 'deleteTask' then '未完成任务已删除'
    when 'cancelTaskCompletion' then '已取消完成，成长已同步更新'
    else '已完成，获得 1 点经验' || case when (v_after_growth->>'level')::bigint>(v_before_growth->>'level')::bigint then '，升至 '||(v_after_growth->>'level')||' 级' else '' end
      || case when jsonb_array_length(v_unlocked)>0 then '，点亮：'||(select string_agg(value, '、') from jsonb_array_elements_text(v_unlocked)) else '' end end,
    'completionId',case when v_type='completeTask' then v_event when v_type='cancelTaskCompletion' then v_done.id end,
    'reward',v_reward,'growthChange',jsonb_build_object('xpDelta',v_delta,'before',v_before_growth,'after',v_after_growth,'unlocked',v_unlocked,'lost',v_lost));
  update public.adventure_events set snapshot=snapshot||jsonb_build_object('result',v_result) where owner_id=p_owner and id=v_event;
  return jsonb_build_object('version',p_revision+1,'result',v_result);
end $$;

create function public.adventure_create_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'createTask',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_today date:=(p_now at time zone 'Asia/Shanghai')::date;
  v_task public.adventure_tasks; v_goal public.adventure_goals; v_before_growth jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform public.adventure_task_check(p_owner,p_command,v_today);
  v_before_growth:=public.adventure_growth(p_owner);
  v_goal:=adventure_private.resolve_destination(p_owner,p_command->>'destination',p_now);
  insert into public.adventure_tasks(owner_id,goal_id,title,description,planned_on,created_at,updated_at)
    values(p_owner,v_goal.id,btrim(p_command->>'title'),btrim(p_command->>'description'),(p_command->>'plannedOn')::date,p_now,p_now) returning * into v_task;
  return adventure_private.finish_task(p_owner,p_request_id,p_revision,p_command,p_now,v_task,v_goal,null,null,'task_created',0,v_before_growth,null);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_edit_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'editTask',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_today date:=(p_now at time zone 'Asia/Shanghai')::date;
  v_task public.adventure_tasks; v_goal public.adventure_goals; v_before_growth jsonb; v_before jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform public.adventure_task_check(p_owner,p_command,v_today);
  v_before_growth:=public.adventure_growth(p_owner);
  v_goal:=adventure_private.resolve_destination(p_owner,p_command->>'destination',p_now);
  select to_jsonb(t)-'owner_id' into v_before from public.adventure_tasks t where owner_id=p_owner and id=(p_command->>'id')::uuid;
  update public.adventure_tasks set goal_id=v_goal.id,title=btrim(p_command->>'title'),description=btrim(p_command->>'description'),planned_on=(p_command->>'plannedOn')::date,updated_at=p_now
    where owner_id=p_owner and id=(p_command->>'id')::uuid returning * into v_task;
  return adventure_private.finish_task(p_owner,p_request_id,p_revision,p_command,p_now,v_task,v_goal,v_before,null,case when (v_before->>'planned_on')::date<>v_task.planned_on then 'task_rescheduled' when (v_before->>'goal_id')::uuid<>v_task.goal_id then 'task_migrated' else 'task_updated' end,0,v_before_growth,null);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_complete_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'completeTask',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_today date:=(p_now at time zone 'Asia/Shanghai')::date;
  v_task public.adventure_tasks; v_goal public.adventure_goals; v_before_growth jsonb; v_before jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform public.adventure_task_check(p_owner,p_command,v_today);
  v_before_growth:=public.adventure_growth(p_owner);
  select * into strict v_task from public.adventure_tasks where owner_id=p_owner and id=(p_command->>'id')::uuid;
  v_before:=to_jsonb(v_task)-'owner_id';
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=v_task.goal_id;
  update public.adventure_tasks set status='completed',completed_at=p_now,completed_on=v_today,updated_at=p_now where owner_id=p_owner and id=v_task.id returning * into v_task;
  return adventure_private.finish_task(p_owner,p_request_id,p_revision,p_command,p_now,v_task,v_goal,v_before,null,'task_completed',1,v_before_growth,null);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_cancel_task_completion(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'cancelTaskCompletion',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_today date:=(p_now at time zone 'Asia/Shanghai')::date;
  v_task public.adventure_tasks; v_goal public.adventure_goals; v_before_growth jsonb; v_before jsonb; v_done public.adventure_events;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform public.adventure_task_check(p_owner,p_command,v_today);
  v_before_growth:=public.adventure_growth(p_owner);
  select * into strict v_done from public.adventure_events where owner_id=p_owner and id=(p_command->>'completionId')::uuid;
  select * into strict v_task from public.adventure_tasks where owner_id=p_owner and id=v_done.task_id;
  v_before:=to_jsonb(v_task)-'owner_id';
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=v_task.goal_id;
  update public.adventure_tasks set status='pending',completed_at=null,completed_on=null,updated_at=p_now where owner_id=p_owner and id=v_task.id returning * into v_task;
  return adventure_private.finish_task(p_owner,p_request_id,p_revision,p_command,p_now,v_task,v_goal,v_before,v_done,'task_completion_cancelled',-v_done.amount,v_before_growth,null);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_delete_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'deleteTask',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_today date:=(p_now at time zone 'Asia/Shanghai')::date;
  v_task public.adventure_tasks; v_goal public.adventure_goals; v_before_growth jsonb; v_before jsonb; v_impact jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform public.adventure_task_check(p_owner,p_command,v_today);
  v_impact:=public.adventure_task_impact(p_owner,p_command,v_today);
  v_before_growth:=public.adventure_growth(p_owner);
  select * into strict v_task from public.adventure_tasks where owner_id=p_owner and id=(p_command->>'id')::uuid;
  v_before:=to_jsonb(v_task)-'owner_id';
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=v_task.goal_id;
  update public.adventure_tasks set deleted_at=p_now,updated_at=p_now where owner_id=p_owner and id=v_task.id returning * into v_task;
  return adventure_private.finish_task(p_owner,p_request_id,p_revision,p_command,p_now,v_task,v_goal,v_before,null,'task_deleted',0,v_before_growth,v_impact);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

-- Load the checked current period once; each recurring RPC applies exactly
-- one action and passes the resulting facts into the common counter settlement.
create type adventure_private.recurring_basis as (
  parent public.adventure_recurring_tasks, period jsonb, period_no bigint, completed bigint, prior_satisfied boolean
);
revoke usage on type adventure_private.recurring_basis from public, anon, authenticated;
grant usage on type adventure_private.recurring_basis to service_role;

create function adventure_private.load_recurring(p_owner uuid,p_command jsonb,p_today date)
returns adventure_private.recurring_basis language plpgsql security invoker set search_path='' as $$
declare checked jsonb; p public.adventure_recurring_tasks; q jsonb; n bigint:=0; c bigint:=0;
begin
  checked:=public.adventure_recurring_check(p_owner,p_command,p_today);
  select * into strict p from public.adventure_recurring_tasks where owner_id=p_owner and id=(checked->>'parentId')::uuid;
  q:=checked->'state'->'period';
  if q<>'null'::jsonb then n:=(q->>'number')::bigint;c:=(q->>'completed')::bigint; end if;
  return (p,q,n,c,case when n>0 and p.tracked_period_no=n then p.tracked_period_satisfied else false end)::adventure_private.recurring_basis;
end $$;

create function adventure_private.finish_recurring(
  p_owner uuid,p_request_id text,p_revision bigint,p_command jsonb,p_now timestamptz,
  p public.adventure_recurring_tasks,old_parent public.adventure_recurring_tasks,g public.adventure_goals,
  n bigint,c bigint,prior_satisfied boolean,event_kind text,event_id uuid,child_id uuid,done public.adventure_events,
  source jsonb,reward jsonb,delta bigint,before_growth jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  typ text:=p_command->>'type'; today date:=(p_now at time zone 'Asia/Shanghai')::date;
  counter jsonb; snap jsonb; result jsonb; satisfied boolean; count_delta integer;
  after_growth jsonb; unlocked jsonb; lost jsonb;
begin

 satisfied:=n>0 and c>=p.required_count;count_delta:=satisfied::integer-prior_satisfied::integer;
 counter:=jsonb_build_object('periodNumber',n,'previousTrackedPeriod',coalesce(old_parent.tracked_period_no,0),
  'previousTrackedSatisfied',coalesce(old_parent.tracked_period_satisfied,false),'beforeRequired',coalesce(old_parent.required_count,p.required_count),'afterRequired',p.required_count,
  'beforeSatisfied',prior_satisfied,'afterSatisfied',satisfied,'delta',count_delta,'beforeCompletedPeriods',p.completed_periods,'afterCompletedPeriods',p.completed_periods+count_delta);
 update public.adventure_recurring_tasks set tracked_period_no=n,tracked_period_satisfied=satisfied,completed_periods=completed_periods+count_delta,updated_at=p_now where owner_id=p_owner and id=p.id returning * into p;
 snap:=jsonb_build_object('before',case when old_parent.id is not null then to_jsonb(old_parent)-'owner_id' end,'after',to_jsonb(p)-'owner_id','recurringCounter',counter,
  'title',p.title,'description',p.description,'goalTitle',case when g.kind='real' then g.title end,'categoryLabel',case when g.kind='real' then g.category_label end);
 if source is not null then snap:=snap||jsonb_build_object('recurring',source,'plannedOn',null); end if;
 insert into public.adventure_events(id,owner_id,event_group_id,kind,entity_type,entity_id,task_id,recurring_parent_id,goal_id,
   occurred_at,occurred_on,actor_owner_id,request_id,command_hash,command_type,applied_revision,amount,calculation,snapshot,created_at)
 values(event_id,p_owner,gen_random_uuid(),event_kind,case when child_id is null then 'recurring_task' else 'task' end,coalesce(child_id,p.id),child_id,p.id,
   case when typ='cancelRecurringCompletion' then done.goal_id when g.kind='real' then g.id end,p_now,today,p_owner,p_request_id,
   encode(sha256(convert_to(p_command::text,'UTF8')),'hex'),typ,p_revision+1,case when delta=1 then 1 end,case when delta=1 then reward->'calculation' end,snap,p_now);
 if typ='cancelRecurringCompletion' then
   update public.adventure_events set invalidated_at=p_now,invalidated_by_event_id=event_id where owner_id=p_owner and id=done.id and invalidated_at is null;
 end if;
 perform adventure_private.advance_account(p_owner,p_revision,p_now,delta);
 after_growth:=public.adventure_growth(p_owner);
 select coalesce(jsonb_agg(a->>'label'),'[]'::jsonb) into unlocked from jsonb_array_elements(after_growth->'achievements') a where (a->>'unlocked')::boolean and not exists(select 1 from jsonb_array_elements(before_growth->'achievements') b where b->>'id'=a->>'id' and (b->>'unlocked')::boolean);
 select coalesce(jsonb_agg(b->>'label'),'[]'::jsonb) into lost from jsonb_array_elements(before_growth->'achievements') b where (b->>'unlocked')::boolean and not exists(select 1 from jsonb_array_elements(after_growth->'achievements') a where b->>'id'=a->>'id' and (a->>'unlocked')::boolean);
 result:=jsonb_build_object('entityId',coalesce(child_id,p.id),'message',case typ when 'recordRecurringCompletion' then '已记录一次，获得 1 点经验' when 'cancelRecurringCompletion' then '已撤销本次完成，成长已同步更新' when 'endRecurringTask' then '周期任务已结束' when 'deleteRecurringTask' then '未开始的周期任务已删除' else '已保存周期任务' end);
 if child_id is not null then
   result:=result||jsonb_build_object('completionId',case when delta=1 then event_id else done.id end,'reward',reward,
    'growthChange',jsonb_build_object('xpDelta',delta,'before',before_growth,'after',after_growth,'unlocked',unlocked,'lost',lost));
   if source is not null then result:=result||jsonb_build_object('source',source||jsonb_build_object('taskKind','recurring_child')); end if;
 end if;
 if octet_length(result::text)>1000000 then raise exception 'CAPACITY_REACHED'; end if;
 update public.adventure_events set snapshot=snapshot||jsonb_build_object('result',result) where owner_id=p_owner and id=event_id;
 return jsonb_build_object('version',p_revision+1,'result',result);
end $$;


create function public.adventure_create_recurring_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'createRecurringTask',true);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  p public.adventure_recurring_tasks; g public.adventure_goals; before_growth jsonb; event_id uuid:=gen_random_uuid();
  today date:=(p_now at time zone 'Asia/Shanghai')::date; q jsonb; n bigint;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform public.adventure_recurring_check(p_owner,p_command,today);
  before_growth:=public.adventure_growth(p_owner);
  g:=adventure_private.resolve_destination(p_owner,p_command->>'destination',p_now);
   insert into public.adventure_recurring_tasks(owner_id,goal_id,title,description,period_type,start_on,required_count,created_at,updated_at)
    values(p_owner,g.id,btrim(p_command->>'title'),btrim(p_command->>'description'),p_command->>'periodType',(p_command->>'startOn')::date,(p_command->>'requiredCount')::bigint,p_now,p_now) returning * into p;
   q:=public.adventure_recurring_period(p.start_on,p.period_type,today);n:=coalesce((q->>'number')::bigint,0);
  return adventure_private.finish_recurring(p_owner,p_request_id,p_revision,p_command,p_now,p,null,g,n,0,false,'recurring_created',event_id,null,null,null,null,0,before_growth);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_edit_recurring_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'editRecurringTask',true);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  p public.adventure_recurring_tasks; g public.adventure_goals; before_growth jsonb; event_id uuid:=gen_random_uuid();
  today date:=(p_now at time zone 'Asia/Shanghai')::date; basis adventure_private.recurring_basis; q jsonb; n bigint;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  basis:=adventure_private.load_recurring(p_owner,p_command,today);
  p:=basis.parent;
  before_growth:=public.adventure_growth(p_owner);
  if p_command ? 'destination' then g:=adventure_private.resolve_destination(p_owner,p_command->>'destination',p_now);
  else select * into strict g from public.adventure_goals where owner_id=p_owner and id=p.goal_id; end if;
   update public.adventure_recurring_tasks set title=btrim(p_command->>'title'),description=btrim(p_command->>'description'),required_count=(p_command->>'requiredCount')::bigint,
     goal_id=g.id,start_on=case when p_command ? 'startOn' then (p_command->>'startOn')::date else start_on end,updated_at=p_now
     where owner_id=p_owner and id=p.id returning * into p;
   q:=public.adventure_recurring_period(p.start_on,p.period_type,today);n:=coalesce((q->>'number')::bigint,0);
  return adventure_private.finish_recurring(p_owner,p_request_id,p_revision,p_command,p_now,p,basis.parent,g,n,basis.completed,basis.prior_satisfied,'recurring_updated',event_id,null,null,null,null,0,before_growth);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_record_recurring_completion(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'recordRecurringCompletion',true);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  p public.adventure_recurring_tasks; g public.adventure_goals; before_growth jsonb; event_id uuid:=gen_random_uuid();
  today date:=(p_now at time zone 'Asia/Shanghai')::date; basis adventure_private.recurring_basis; child_id uuid; source jsonb; reward jsonb; n bigint; q jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  basis:=adventure_private.load_recurring(p_owner,p_command,today);
  p:=basis.parent;
  before_growth:=public.adventure_growth(p_owner);
  select * into strict g from public.adventure_goals where owner_id=p_owner and id=p.goal_id;
  n:=basis.period_no; q:=basis.period;
   child_id:=gen_random_uuid();
   insert into public.adventure_tasks(id,owner_id,goal_id,kind,recurring_parent_id,title,description,planned_on,status,completed_at,completed_on,created_at,updated_at)
    values(child_id,p_owner,p.goal_id,'recurring_child',p.id,p.title,p.description,today,'completed',p_now,today,p_now,p_now);
   source:=jsonb_build_object('parentId',p.id,'childId',child_id,'title',p.title,'description',p.description,'periodType',p.period_type,'anchorOn',p.start_on,
    'periodNumber',n,'periodStartOn',q->>'startOn','periodEndOn',q->>'endOn','requiredCount',p.required_count,'occurredAt',p_now,'occurredOn',today,
    'goalId',case when g.kind='real' then g.id end,'goalTitle',case when g.kind='real' then g.title end,'categoryLabel',case when g.kind='real' then g.category_label end);
   reward:=jsonb_build_object('amount',1,'calculation',jsonb_build_object('type','fixed_task','completionId',event_id,'count',1,'coefficient',1));
  return adventure_private.finish_recurring(p_owner,p_request_id,p_revision,p_command,p_now,p,basis.parent,g,basis.period_no,basis.completed+1,basis.prior_satisfied,'task_completed',event_id,child_id,null,source,reward,1,before_growth);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_cancel_recurring_completion(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'cancelRecurringCompletion',true);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  p public.adventure_recurring_tasks; g public.adventure_goals; before_growth jsonb; event_id uuid:=gen_random_uuid();
  today date:=(p_now at time zone 'Asia/Shanghai')::date; basis adventure_private.recurring_basis; child_id uuid; done public.adventure_events; reward jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  basis:=adventure_private.load_recurring(p_owner,p_command,today);
  p:=basis.parent;
  before_growth:=public.adventure_growth(p_owner);
  select * into strict g from public.adventure_goals where owner_id=p_owner and id=p.goal_id;
   select * into strict done from public.adventure_events where owner_id=p_owner and id=(p_command->>'completionId')::uuid;
   child_id:=done.task_id;
   reward:=jsonb_build_object('amount',done.amount,'calculation',done.calculation);
  return adventure_private.finish_recurring(p_owner,p_request_id,p_revision,p_command,p_now,p,basis.parent,g,basis.period_no,basis.completed-1,basis.prior_satisfied,'task_completion_cancelled',event_id,child_id,done,null,reward,-1,before_growth);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_end_recurring_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'endRecurringTask',true);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  p public.adventure_recurring_tasks; g public.adventure_goals; before_growth jsonb; event_id uuid:=gen_random_uuid();
  today date:=(p_now at time zone 'Asia/Shanghai')::date; basis adventure_private.recurring_basis;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  basis:=adventure_private.load_recurring(p_owner,p_command,today);
  p:=basis.parent;
  before_growth:=public.adventure_growth(p_owner);
  select * into strict g from public.adventure_goals where owner_id=p_owner and id=p.goal_id;
   update public.adventure_recurring_tasks set status='ended',ended_at=p_now,ended_on=today,updated_at=p_now where owner_id=p_owner and id=p.id returning * into p;

  return adventure_private.finish_recurring(p_owner,p_request_id,p_revision,p_command,p_now,p,basis.parent,g,basis.period_no,basis.completed,basis.prior_satisfied,'recurring_ended',event_id,null,null,null,null,0,before_growth);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_delete_recurring_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'deleteRecurringTask',true);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  p public.adventure_recurring_tasks; g public.adventure_goals; before_growth jsonb; event_id uuid:=gen_random_uuid();
  today date:=(p_now at time zone 'Asia/Shanghai')::date; basis adventure_private.recurring_basis;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  basis:=adventure_private.load_recurring(p_owner,p_command,today);
  p:=basis.parent;
  before_growth:=public.adventure_growth(p_owner);
  select * into strict g from public.adventure_goals where owner_id=p_owner and id=p.goal_id;
   update public.adventure_recurring_tasks set deleted_at=p_now,updated_at=p_now where owner_id=p_owner and id=p.id returning * into p;

  return adventure_private.finish_recurring(p_owner,p_request_id,p_revision,p_command,p_now,p,basis.parent,g,basis.period_no,basis.completed,basis.prior_satisfied,'recurring_deleted',event_id,null,null,null,null,0,before_growth);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

-- Retire the write dispatcher and old forwarding entry points together.
drop function public.adventure_task_apply(uuid,text,bigint,jsonb,timestamptz);
drop function public.adventure_goal_apply(uuid,text,bigint,jsonb,timestamptz);
drop function public.adventure_lifecycle_apply(uuid,text,bigint,jsonb,timestamptz);
drop function public.adventure_planning_command(uuid,text,bigint,jsonb);
drop function public.adventure_recurring_apply(uuid,text,bigint,jsonb,timestamptz);

revoke execute on all functions in schema adventure_private from public, anon, authenticated;
grant execute on all functions in schema adventure_private to service_role;

revoke execute on function public.adventure_create_goal(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_create_goal(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_edit_goal(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_edit_goal(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_reorder_goals(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_reorder_goals(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_achieve_goal(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_achieve_goal(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_end_goal(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_end_goal(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_create_task(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_create_task(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_edit_task(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_edit_task(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_complete_task(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_complete_task(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_cancel_task_completion(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_cancel_task_completion(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_delete_task(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_delete_task(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_create_recurring_task(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_create_recurring_task(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_edit_recurring_task(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_edit_recurring_task(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_record_recurring_completion(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_record_recurring_completion(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_cancel_recurring_completion(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_cancel_recurring_completion(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_end_recurring_task(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_end_recurring_task(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_delete_recurring_task(uuid,text,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.adventure_delete_recurring_task(uuid,text,bigint,jsonb) to service_role;

-- Check the exact replacement contract and permission boundary before commit.
do $$
declare n text; f oid;
begin
  foreach n in array array['adventure_create_goal','adventure_edit_goal','adventure_reorder_goals','adventure_achieve_goal','adventure_end_goal','adventure_create_task','adventure_edit_task','adventure_complete_task','adventure_cancel_task_completion','adventure_delete_task','adventure_create_recurring_task','adventure_edit_recurring_task','adventure_record_recurring_completion','adventure_cancel_recurring_completion','adventure_end_recurring_task','adventure_delete_recurring_task'] loop
    f:=to_regprocedure('public.'||n||'(uuid,text,bigint,jsonb)');
    if f is null or has_function_privilege('anon',f,'EXECUTE') or has_function_privilege('authenticated',f,'EXECUTE')
      or not has_function_privilege('service_role',f,'EXECUTE')
      or has_function_privilege('service_role',f,'EXECUTE WITH GRANT OPTION')
      or (select prosecdef or not ('lock_timeout=3s'=any(proconfig))
        or not exists(select 1 from unnest(proconfig) config where config in ('search_path=""','search_path=')) from pg_proc where oid=f)
      then raise exception 'ADVENTURE_WRITE_CONTRACT_INCOMPLETE'; end if;
  end loop;
  if exists(select 1 from pg_proc where pronamespace='public'::regnamespace and proname in
    ('adventure_task_apply','adventure_goal_apply','adventure_lifecycle_apply','adventure_planning_command','adventure_recurring_apply'))
    or has_schema_privilege('anon','adventure_private','USAGE') or has_schema_privilege('authenticated','adventure_private','USAGE')
    or has_schema_privilege('service_role','adventure_private','CREATE')
    or exists(select 1 from pg_proc where pronamespace='adventure_private'::regnamespace and
      (prosecdef or has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE')
      or not has_function_privilege('service_role',oid,'EXECUTE') or has_function_privilege('service_role',oid,'EXECUTE WITH GRANT OPTION')
      or not exists(select 1 from unnest(proconfig) config where config in ('search_path=""','search_path='))))
    then raise exception 'ADVENTURE_WRITE_CONTRACT_UNSAFE'; end if;

  -- The replaced write functions must not leave callers or weaken the existing
  -- five-table permission and uniqueness boundary on the migration target.
  if exists(select 1 from pg_proc p where ((p.pronamespace='public'::regnamespace and p.proname like 'adventure\_%' escape '\')
      or p.pronamespace='adventure_private'::regnamespace) and
      (p.prosrc ~ 'adventure_(planning_command|task_apply|goal_apply|lifecycle_apply|recurring_apply)\M'
        or p.prosecdef or not exists(select 1 from unnest(coalesce(p.proconfig,array[]::text[])) config where config in ('search_path=""','search_path='))
        or not has_function_privilege('service_role',p.oid,'EXECUTE')
        or exists(select 1 from pg_roles r where
          ((pg_has_role('anon',r.oid,'MEMBER') or pg_has_role('authenticated',r.oid,'MEMBER')) and has_function_privilege(r.oid,p.oid,'EXECUTE'))
          or (pg_has_role('service_role',r.oid,'MEMBER') and has_function_privilege(r.oid,p.oid,'EXECUTE WITH GRANT OPTION')))))
    or not has_schema_privilege('service_role','adventure_private','USAGE')
    or exists(select 1 from pg_roles r where
      ((pg_has_role('anon',r.oid,'MEMBER') or pg_has_role('authenticated',r.oid,'MEMBER')) and
        (has_schema_privilege(r.oid,'adventure_private','USAGE') or r.rolsuper or r.rolbypassrls))
      or (pg_has_role('service_role',r.oid,'MEMBER') and has_schema_privilege(r.oid,'adventure_private','CREATE')))
    then raise exception 'ADVENTURE_WRITE_CONTRACT_UNSAFE'; end if;

  foreach n in array array['adventure_accounts','adventure_goals','adventure_tasks','adventure_events','adventure_recurring_tasks'] loop
    f:=to_regclass('public.'||n);
    if f is null or not exists(select 1 from pg_class where oid=f and relkind='r' and relrowsecurity and not relforcerowsecurity)
      or exists(select 1 from unnest(array['SELECT','INSERT','UPDATE']) privilege where not has_table_privilege('service_role',f,privilege))
      or exists(select 1 from pg_roles r where
        ((pg_has_role('anon',r.oid,'MEMBER') or pg_has_role('authenticated',r.oid,'MEMBER')) and
          (has_table_privilege(r.oid,f,'select,insert,update,delete,truncate,references,trigger') or has_any_column_privilege(r.oid,f,'select,insert,update,references')))
        or (pg_has_role('service_role',r.oid,'MEMBER') and
          (has_table_privilege(r.oid,f,'delete,truncate,references,trigger,select with grant option,insert with grant option,update with grant option')
            or has_any_column_privilege(r.oid,f,'references,select with grant option,insert with grant option,update with grant option'))))
      then raise exception 'ADVENTURE_WRITE_TABLE_BOUNDARY'; end if;
  end loop;
  foreach n in array array['adventure_recurring_goal','adventure_recurring_start','adventure_recurring_end','adventure_child_parent','adventure_recurring_completions','adventure_event_request','adventure_one_valid_completion'] loop
    if not exists(select 1 from pg_index where indexrelid=to_regclass('public.'||n) and indisvalid and indisready
      and (n not in ('adventure_event_request','adventure_one_valid_completion') or indisunique))
      then raise exception 'ADVENTURE_WRITE_INDEX_BOUNDARY'; end if;
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
