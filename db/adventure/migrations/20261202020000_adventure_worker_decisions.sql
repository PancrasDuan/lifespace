-- #259: coordinated in-place replacement of the Adventure decision contract.
-- All current goal/task/recurring policy, preview/capabilities, growth and
-- reward decisions are made in Worker. Read/write RPCs select and compare
-- facts, coordinate existing owner/revision/receipt/day preconditions and
-- organize the fixed, atomic writes. The stable DB history decoder, owner FKs,
-- uniqueness constraints, and recurring snapshot/immutable child triggers stay.
-- Apply only after #256 text policy, with all entries stopped and old backend
-- sessions drained; deploy the matching Worker before reopening.
begin;
lock table public.adventure_accounts,public.adventure_goals,public.adventure_tasks,public.adventure_events,public.adventure_recurring_tasks in access exclusive mode;
do $$ begin
  if not exists(select 1 from pg_attribute where attrelid='public.adventure_goals'::regclass and attname='title' and atttypid='text'::regtype and not attisdropped)
    or to_regprocedure('public.adventure_achieve_goal(uuid,text,bigint,jsonb)') is null
    or to_regprocedure('public.adventure_planning_command(uuid,text,bigint,jsonb)') is not null
    then raise exception 'ADVENTURE_DECISIONS_WRONG_BASELINE'; end if;
end $$;

drop function public.adventure_edit_goal(uuid,text,bigint,jsonb);
drop function public.adventure_reorder_goals(uuid,text,bigint,jsonb);
drop function public.adventure_end_goal(uuid,text,bigint,jsonb);
drop function public.adventure_achieve_goal(uuid,text,bigint,jsonb);
drop function public.adventure_create_task(uuid,text,bigint,jsonb);
drop function public.adventure_edit_task(uuid,text,bigint,jsonb);
drop function public.adventure_complete_task(uuid,text,bigint,jsonb);
drop function public.adventure_cancel_task_completion(uuid,text,bigint,jsonb);
drop function public.adventure_delete_task(uuid,text,bigint,jsonb);
drop function public.adventure_create_recurring_task(uuid,text,bigint,jsonb);
drop function public.adventure_edit_recurring_task(uuid,text,bigint,jsonb);
drop function public.adventure_record_recurring_completion(uuid,text,bigint,jsonb);
drop function public.adventure_cancel_recurring_completion(uuid,text,bigint,jsonb);
drop function public.adventure_end_recurring_task(uuid,text,bigint,jsonb);
drop function public.adventure_delete_recurring_task(uuid,text,bigint,jsonb);
drop function adventure_private.finish_task(uuid,text,bigint,jsonb,timestamptz,public.adventure_tasks,public.adventure_goals,jsonb,public.adventure_events,text,bigint,jsonb,jsonb);
drop function adventure_private.finish_recurring(uuid,text,bigint,jsonb,timestamptz,public.adventure_recurring_tasks,public.adventure_recurring_tasks,public.adventure_goals,bigint,bigint,boolean,text,uuid,uuid,public.adventure_events,jsonb,jsonb,bigint,jsonb);

-- Historical receipt decoder keeps its structural validation; the current
-- achievement catalog is no longer an array cardinality limit. Existing
-- response byte capacity and the new growth metadata byte cap bound decoding.
create or replace function public.adventure_receipt_safe(j jsonb, shape text)
returns boolean language plpgsql immutable security invoker set search_path='' as $$
declare k text; v jsonb; allowed text[]; child text; expected_type text; date_year integer; date_month integer; date_day integer; days_in_month integer;
begin
  if jsonb_typeof(j) is distinct from 'object' then return false; end if;
  allowed:=case shape
    when 'result' then array['entityId','message','completionId','achievementId','reward','growthChange','source']
    when 'source' then array['goalId','goalTitle','title','description','plannedOn','occurredOn','categoryLabel','taskKind','parentId','childId','occurredAt','periodType','anchorOn','periodNumber','periodStartOn','periodEndOn','requiredCount']
    when 'reward' then array['amount','calculation']
    when 'calculation' then array['type','completionId','count','coefficient','actionIds','fallback']
    when 'change' then array['xpDelta','before','after','unlocked','lost']
    when 'growth' then array['level','totalXp','progress','needed','remaining','actions','achievedGoals','achievements']
    when 'achievement' then array['id','label','threshold','count','remaining','unlocked']
    else array[]::text[] end;
  if (shape='result' and not (j ?& array['entityId','message']))
    or (shape='reward' and not (j ?& array['amount','calculation']))
    or (shape='calculation' and not (j ?& array['type','count','coefficient']))
    or (shape='change' and not (j ?& array['xpDelta','before','after','unlocked','lost']))
    or (shape='growth' and not (j ?& array['level','totalXp','progress','needed','remaining','actions','achievedGoals']))
    or (shape='achievement' and not (j ?& array['id','label','threshold','count','unlocked'])) then return false; end if;
  for k,v in select key,value from jsonb_each(j) loop
    if not (k=any(allowed)) then return false; end if;
    child:=case when shape='result' and k='reward' then 'reward'
      when shape='result' and k='growthChange' then 'change'
      when shape='result' and k='source' then 'source'
      when shape='reward' and k='calculation' then 'calculation'
      when shape='change' and k in ('before','after') then 'growth' end;
    if child is not null then
      if shape='result' and k='reward' and v='null'::jsonb then continue; end if;
      if not public.adventure_receipt_safe(v,child) then return false; end if;
    elsif shape='growth' and k='achievements' then
      if jsonb_typeof(v) is distinct from 'array' then return false; end if;
      for v in select value from jsonb_array_elements(v) loop
        if not public.adventure_receipt_safe(v,'achievement') then return false; end if;
      end loop;
    elsif (shape='calculation' and k='actionIds') or (shape='change' and k in ('unlocked','lost')) then
      if jsonb_typeof(v) is distinct from 'array' then return false; end if;
      if exists(select 1 from jsonb_array_elements(v) a where jsonb_typeof(a) is distinct from 'string') then return false; end if;
      if shape='calculation' and exists(select 1 from jsonb_array_elements_text(v) a where a !~* '^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$') then return false; end if;
    else
      expected_type:=case
        when shape='result' and k in ('entityId','message','completionId','achievementId') then 'string'
        when shape='source' and k in ('periodNumber','requiredCount') then 'number'
        when shape='source' then 'string'
        when shape='reward' and k='amount' then 'number'
        when shape='calculation' and k in ('type','completionId') then 'string'
        when shape='calculation' and k in ('count','coefficient') then 'number'
        when shape='calculation' and k='fallback' then 'boolean'
        when shape='change' and k='xpDelta' then 'number'
        when shape='growth' then 'number'
        when shape='achievement' and k in ('id','label') then 'string'
        when shape='achievement' and k in ('threshold','count','remaining') then 'number'
        when shape='achievement' and k='unlocked' then 'boolean' end;
      if expected_type is null then return false; end if;
      if v='null'::jsonb and ((shape='result' and k='completionId') or (shape='source' and k in ('goalId','goalTitle','categoryLabel'))) then continue; end if;
      if jsonb_typeof(v) is distinct from expected_type then return false; end if;
      if expected_type='number' and (v::text::numeric <> trunc(v::text::numeric) or abs(v::text::numeric)>9007199254740991 or (v::text::numeric<0 and not (shape='change' and k='xpDelta'))) then return false; end if;
      if (shape='result' and k in ('entityId','completionId','achievementId')) or (shape='source' and k in ('goalId','parentId','childId')) or (shape='calculation' and k='completionId') then
        if (v #>> '{}') !~* '^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$' then return false; end if;
      elsif shape='source' and k in ('plannedOn','occurredOn','anchorOn','periodStartOn','periodEndOn') then
        -- ISO 8601 includes year 0000; PostgreSQL date casts do not.
        if (v #>> '{}') !~ '^\d{4}-\d{2}-\d{2}$' then return false; end if;
        date_year:=substring(v #>> '{}' from 1 for 4)::integer;
        date_month:=substring(v #>> '{}' from 6 for 2)::integer;
        date_day:=substring(v #>> '{}' from 9 for 2)::integer;
        if date_month not between 1 and 12 then return false; end if;
        days_in_month:=case when date_month=2 then case when date_year%400=0 or (date_year%4=0 and date_year%100<>0) then 29 else 28 end
          when date_month in (4,6,9,11) then 30 else 31 end;
        if date_day not between 1 and days_in_month then return false; end if;
      end if;
    end if;
  end loop;
  if shape='source' then
    if j ? 'taskKind' and j->>'taskKind' not in ('once','recurring_child') then return false; end if;
    if j ? 'periodType' and j->>'periodType' not in ('week','month','quarter','year') then return false; end if;
    if j ? 'periodNumber' and (j->>'periodNumber')::numeric<1 or j ? 'requiredCount' and (j->>'requiredCount')::numeric<1 then return false; end if;
    if j ? 'occurredAt' then perform (j->>'occurredAt')::timestamptz; end if;
  end if;
  if shape='reward' and (j->>'amount')::numeric <= 0 then return false; end if;
  if shape='calculation' then
    if j->>'type'='fixed_task' then
      if j-array['type','completionId','count','coefficient']<>'{}'::jsonb
        or not (j ? 'completionId') or (j->>'count')::numeric<=0 or (j->>'coefficient')::numeric<=0 then return false; end if;
    elsif j->>'type'='goal_actions' then
      if j-array['type','actionIds','count','coefficient','fallback']<>'{}'::jsonb
        or not (j ?& array['actionIds','fallback']) or (j->>'coefficient')::numeric not between 1 and 3
        or (j->>'count')::numeric<>jsonb_array_length(j->'actionIds')
        or (j->>'fallback')::boolean<>(jsonb_array_length(j->'actionIds')=0)
        or (select count(distinct lower(value)) from jsonb_array_elements_text(j->'actionIds'))<>jsonb_array_length(j->'actionIds') then return false; end if;
    else return false; end if;
  end if;
  return true;
exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation or numeric_value_out_of_range then return false;
end $$;

create function public.adventure_growth_facts(p_owner uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_xp bigint; v_actions bigint; v_goals bigint;
begin
  select total_xp into v_xp from public.adventure_accounts where owner_id=p_owner;
  v_xp:=coalesce(v_xp,0);
  select count(*) into v_actions from public.adventure_events where owner_id=p_owner and kind='task_completed' and invalidated_at is null;
  select count(*) into v_goals from public.adventure_goals where owner_id=p_owner and kind='real' and status='achieved';
  if v_xp not between 0 and 9007199254740991 or v_actions not between 0 and 9007199254740991 or v_goals not between 0 and 9007199254740991
    then raise exception 'INCONSISTENT_REWARDS'; end if;
  return jsonb_build_object('totalXp',v_xp,'actions',v_actions,'achievedGoals',v_goals);
end $$;

create function adventure_private.read_decision_context(p_owner uuid,p_request_id text,p_expected_version bigint,p_command jsonb,p_expected_today date)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_revision bigint; v_today date; v_receipt jsonb; v_has_account boolean;
begin
  if p_owner is null or p_expected_version is null or p_expected_version not between 0 and 9007199254740991
    or jsonb_typeof(p_command) is distinct from 'object'
    or (p_request_id is not null and p_request_id !~ '^[A-Za-z0-9_-]{8,128}$') then raise exception 'INVALID_COMMAND'; end if;
  -- The normalized command has the same canonical JSONB byte capacity for
  -- preview (null request ID, no receipt lookup) and for actual execution.
  if octet_length(p_command::text)>32768 then raise exception 'COMMAND_TOO_LARGE'; end if;
  select revision into v_revision from public.adventure_accounts where owner_id=p_owner for share;
  v_has_account:=found;
  if v_has_account and p_request_id is not null then
    begin
      v_receipt:=public.adventure_receipt_lookup(p_owner,p_request_id,p_command);
      return jsonb_build_object('receipt',v_receipt);
    exception when raise_exception then
      if sqlerrm<>'RECEIPT_UNKNOWN' then raise; end if;
    end;
  end if;
  v_today:=(clock_timestamp() at time zone 'Asia/Shanghai')::date;
  if p_expected_today is not null and p_expected_today<>v_today then raise exception 'PLANNING_DATE_CHANGED'; end if;
  v_revision:=coalesce(v_revision,0);
  if v_revision<>p_expected_version then raise exception 'VERSION_CONFLICT'; end if;
  if v_revision>=9007199254740991 then raise exception 'CAPACITY_REACHED'; end if;
  return jsonb_build_object('version',v_revision,'today',v_today,'accountExists',v_has_account,
    'growth',public.adventure_growth_facts(case when v_has_account then p_owner end));
end $$;

create function adventure_private.assert_growth(p_owner uuid,p_growth jsonb,p_now timestamptz,p_delta bigint,p_side text)
returns void language plpgsql security invoker set search_path='' as $$
declare v_projection jsonb; v_change jsonb;
begin
  if jsonb_typeof(p_growth) is distinct from 'object' or p_growth-array['today','change','message']<>'{}'::jsonb
    or not(p_growth ?& array['today','change','message'])
    or jsonb_typeof(p_growth->'today') is distinct from 'string'
    or jsonb_typeof(p_growth->'message') is distinct from 'string'
    or octet_length(p_growth::text)>32768
    or not public.adventure_receipt_safe(p_growth->'change','change')
    then raise exception 'INVALID_COMMAND'; end if;
  if p_growth->>'today' is distinct from ((p_now at time zone 'Asia/Shanghai')::date)::text then raise exception 'PLANNING_DATE_CHANGED'; end if;
  v_change:=p_growth->'change';
  if (v_change->>'xpDelta')::bigint is distinct from p_delta then raise exception 'VERSION_CONFLICT'; end if;
  v_projection:=v_change->p_side;
  if jsonb_build_object('totalXp',v_projection->'totalXp','actions',v_projection->'actions','achievedGoals',v_projection->'achievedGoals')
       is distinct from public.adventure_growth_facts(p_owner)
    then raise exception 'VERSION_CONFLICT'; end if;
end $$;

create function adventure_private.goal_state_facts(p_owner uuid,p_goal uuid)
returns jsonb language sql security invoker set search_path='' as $$
  select jsonb_build_object('id',g.id,'status',g.status,
    'pendingTasks',(select count(*) from public.adventure_tasks t where t.owner_id=p_owner and t.goal_id=g.id and t.status='pending' and t.deleted_at is null),
    'pendingRecurring',(select count(*) from public.adventure_recurring_tasks p where p.owner_id=p_owner and p.goal_id=g.id and p.status='active' and p.deleted_at is null),
    'completedTasks',(select count(*) from public.adventure_tasks t where t.owner_id=p_owner and t.goal_id=g.id and t.kind='once' and t.status='completed' and t.deleted_at is null),
    'hasPrevious',exists(select 1 from public.adventure_goals n where n.owner_id=p_owner and n.kind='real' and n.status='active' and (n.sort_order,n.id)<(g.sort_order,g.id)),
    'hasNext',exists(select 1 from public.adventure_goals n where n.owner_id=p_owner and n.kind='real' and n.status='active' and (n.sort_order,n.id)>(g.sort_order,g.id)))
  from public.adventure_goals g where g.owner_id=p_owner and g.id=p_goal and g.kind='real';
$$;

create function adventure_private.goal_reward_facts(p_owner uuid,p_goal uuid)
returns jsonb language sql security invoker set search_path='' as $$
  select jsonb_build_object(
    'actionIds',coalesce(jsonb_agg(task_id order by task_id),'[]'),
    'actionSources',coalesce(jsonb_agg(jsonb_build_object('taskId',task_id,'completionId',id,'goalId',goal_id,'occurredOn',occurred_on,
      'source',snapshot-'result') order by task_id),'[]'))
  from (select distinct on(task_id) * from public.adventure_events where owner_id=p_owner and goal_id=p_goal
      and kind='task_completed' and invalidated_at is null order by task_id,occurred_at,id) actions;
$$;

create function adventure_private.goal_decision_facts(p_owner uuid,p_goal uuid,p_target uuid,p_include_reward boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_goal public.adventure_goals; v_target jsonb; v_state jsonb; v_reward jsonb; v_reward_facts jsonb;
begin
  select * into v_goal from public.adventure_goals where owner_id=p_owner and id=p_goal and kind='real';
  v_state:=adventure_private.goal_state_facts(p_owner,p_goal);
  if p_target is not null then
    select jsonb_build_object('id',id,'status',status) into v_target from public.adventure_goals where owner_id=p_owner and id=p_target and kind='real';
  end if;
  if p_include_reward and v_goal.id is not null then
    v_reward_facts:=adventure_private.goal_reward_facts(p_owner,p_goal);
    v_reward:=jsonb_build_object('actionIds',v_reward_facts->'actionIds','sourceBytes',octet_length((v_reward_facts->'actionSources')::text));
  end if;
  return jsonb_build_object('state',v_state,'target',v_target,'title',v_goal.title,'standards',v_goal.standards,'reward',v_reward);
end $$;

create function public.adventure_goal_decision_basis(p_owner uuid,p_goal uuid,p_target uuid,p_include_reward boolean,
  p_expected_version bigint,p_request_id text,p_command jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare v_context jsonb; v_facts jsonb;
begin
  if p_goal is null or p_include_reward is null then raise exception 'INVALID_COMMAND'; end if;
  v_context:=adventure_private.read_decision_context(p_owner,p_request_id,p_expected_version,p_command,null);
  if v_context ? 'receipt' then return v_context; end if;
  v_facts:=adventure_private.goal_decision_facts(case when (v_context->>'accountExists')::boolean then p_owner end,p_goal,p_target,p_include_reward);
  return (v_context-'accountExists')||jsonb_build_object('facts',v_facts,'fingerprint',encode(sha256(convert_to(v_facts::text,'UTF8')),'hex'));
end $$;

create function adventure_private.assert_goal_basis(p_owner uuid,p_command jsonb,p_fingerprint text,p_include_reward boolean)
returns void language plpgsql security invoker set search_path='' as $$
declare v_facts jsonb;
begin
  if p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$'
    or jsonb_typeof(p_command->'id') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
  v_facts:=adventure_private.goal_decision_facts(p_owner,(p_command->>'id')::uuid,
    (p_command->>'targetId')::uuid,p_include_reward);
  if encode(sha256(convert_to(v_facts::text,'UTF8')),'hex')<>p_fingerprint then raise exception 'VERSION_CONFLICT'; end if;
  if v_facts->'state'='null'::jsonb then raise exception 'NOT_FOUND'; end if;
end $$;

create function adventure_private.task_decision_facts(p_owner uuid,p_task uuid,p_completion uuid,p_destination text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_task public.adventure_tasks; v_done public.adventure_events; v_completion jsonb; v_state jsonb; v_target jsonb;
begin
  if p_completion is not null then
    select * into v_done from public.adventure_events where owner_id=p_owner and id=p_completion and kind='task_completed';
    if v_done.id is not null then
      v_completion:=jsonb_build_object('id',v_done.id,'amount',v_done.amount,'calculation',v_done.calculation,
        'invalidated',v_done.invalidated_at is not null,'occurredOn',v_done.occurred_on,'goalStatus',
        (select status from public.adventure_goals where owner_id=p_owner and id=v_done.goal_id));
    end if;
  end if;
  select * into v_task from public.adventure_tasks where owner_id=p_owner and id=coalesce(p_task,v_done.task_id)
    and kind='once' and deleted_at is null;
  if v_task.id is not null then
    select jsonb_build_object('id',v_task.id,'title',v_task.title,'plannedOn',v_task.planned_on,'status',v_task.status,
      'completedOn',v_task.completed_on,'currentGoalId',g.id,'currentGoalKind',g.kind,'currentGoalStatus',g.status,
      'historyArrangements',(select count(*) from public.adventure_events where owner_id=p_owner and task_id=v_task.id and kind='task_rescheduled'),
      'effectiveCompletionLocked',exists(select 1 from public.adventure_events e join public.adventure_goals h on (h.owner_id,h.id)=(e.owner_id,e.goal_id)
        where e.owner_id=p_owner and e.task_id=v_task.id and e.kind='task_completed' and e.invalidated_at is null and h.status<>'active'))
      into v_state from public.adventure_goals g where g.owner_id=p_owner and g.id=v_task.goal_id;
  end if;
  if p_destination is not null and p_destination<>'' then
    select jsonb_build_object('id',id,'status',status) into v_target from public.adventure_goals
        where owner_id=p_owner and id=p_destination::uuid and kind='real';
  end if;
  return jsonb_build_object('task',v_state,'completion',v_completion,'completionMatches',
    coalesce(v_task.id=v_done.task_id and v_task.completed_at=v_done.occurred_at,false),'destination',v_target);
end $$;

create function public.adventure_task_decision_basis(p_owner uuid,p_task uuid,p_completion uuid,p_destination text,
  p_expected_version bigint,p_request_id text,p_command jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare v_context jsonb; v_facts jsonb;
begin
  v_context:=adventure_private.read_decision_context(p_owner,p_request_id,p_expected_version,p_command,null);
  if v_context ? 'receipt' then return v_context; end if;
  v_facts:=adventure_private.task_decision_facts(case when (v_context->>'accountExists')::boolean then p_owner end,p_task,p_completion,p_destination);
  return (v_context-'accountExists')||jsonb_build_object('facts',v_facts,'fingerprint',encode(sha256(convert_to(v_facts::text,'UTF8')),'hex'));
exception when invalid_text_representation then raise exception 'INVALID_COMMAND';
end $$;

create function adventure_private.assert_task_basis(p_owner uuid,p_command jsonb,p_fingerprint text)
returns void language plpgsql security invoker set search_path='' as $$
declare v_facts jsonb;
begin
  if p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$' then raise exception 'INVALID_COMMAND'; end if;
  v_facts:=adventure_private.task_decision_facts(p_owner,(p_command->>'id')::uuid,
      (p_command->>'completionId')::uuid,p_command->>'destination');
  if encode(sha256(convert_to(v_facts::text,'UTF8')),'hex')<>p_fingerprint then raise exception 'VERSION_CONFLICT'; end if;
end $$;

create function adventure_private.recurring_decision_facts(p_owner uuid,p_parent uuid,p_completion uuid,p_destination text,p_today date)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare p public.adventure_recurring_tasks; e public.adventure_events; v_completion jsonb; v_parent jsonb; v_target jsonb; v_state jsonb;
begin
  if p_completion is not null then
    select * into e from public.adventure_events where owner_id=p_owner and id=p_completion and kind='task_completed' and recurring_parent_id is not null;
    if e.id is not null then
      v_completion:=jsonb_build_object('id',e.id,'parentId',e.recurring_parent_id,'childId',e.task_id,'amount',e.amount,
        'calculation',e.calculation,'occurredOn',e.occurred_on,'invalidated',e.invalidated_at is not null,
        'goalStatus',(select status from public.adventure_goals where owner_id=p_owner and id=e.goal_id));
    end if;
  end if;
  select * into p from public.adventure_recurring_tasks where owner_id=p_owner and id=coalesce(p_parent,e.recurring_parent_id) and deleted_at is null;
  if p.id is not null then
    -- This projection groups frozen event facts by the stable stored period
    -- identity and checks the persisted counter. It is not an eligibility decision.
    v_state:=public.adventure_recurring_state(p_owner,p.id,p_today);
    select jsonb_build_object('id',p.id,'title',p.title,'periodType',p.period_type,'startOn',p.start_on,'requiredCount',p.required_count,
      'status',p.status,'endedOn',p.ended_on,'goalStatus',g.status,'completedPeriods',p.completed_periods,
      'trackedPeriodNo',p.tracked_period_no,'trackedPeriodSatisfied',p.tracked_period_satisfied,
      'effectiveChildren',v_state->'effectiveChildren','period',v_state->'period')
      into v_parent from public.adventure_goals g where g.owner_id=p_owner and g.id=p.goal_id;
  end if;
  if p_destination is not null and p_destination<>'' then
    select jsonb_build_object('id',id,'status',status) into v_target from public.adventure_goals where owner_id=p_owner and id=p_destination::uuid and kind='real';
  end if;
  return jsonb_build_object('parent',v_parent,'completion',v_completion,'destination',v_target);
end $$;

create function public.adventure_recurring_decision_basis(p_owner uuid,p_parent uuid,p_completion uuid,p_destination text,p_today date,
  p_expected_version bigint,p_request_id text,p_command jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare v_context jsonb; v_facts jsonb;
begin
  if p_today is null then raise exception 'INVALID_COMMAND'; end if;
  v_context:=adventure_private.read_decision_context(p_owner,p_request_id,p_expected_version,p_command,p_today);
  if v_context ? 'receipt' then return v_context; end if;
  v_facts:=adventure_private.recurring_decision_facts(case when (v_context->>'accountExists')::boolean then p_owner end,p_parent,p_completion,p_destination,(v_context->>'today')::date);
  return (v_context-'accountExists')||jsonb_build_object('facts',v_facts,'fingerprint',encode(sha256(convert_to(v_facts::text,'UTF8')),'hex'));
exception when invalid_text_representation then raise exception 'INVALID_COMMAND';
end $$;

create function adventure_private.assert_recurring_basis(p_owner uuid,p_command jsonb,p_today date,p_fingerprint text)
returns void language plpgsql security invoker set search_path='' as $$
declare v_facts jsonb;
begin
  if p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$' then raise exception 'INVALID_COMMAND'; end if;
  v_facts:=adventure_private.recurring_decision_facts(p_owner,(p_command->>'id')::uuid,(p_command->>'completionId')::uuid,p_command->>'destination',p_today);
  if encode(sha256(convert_to(v_facts::text,'UTF8')),'hex')<>p_fingerprint then raise exception 'VERSION_CONFLICT'; end if;
end $$;

create function adventure_private.check_goal_input(p_owner uuid,p_command jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare v_type text:=p_command->>'type'; v_keys text[];
begin
  if p_owner is null or jsonb_typeof(p_command) is distinct from 'object' or v_type is null then raise exception 'INVALID_COMMAND'; end if;
  if octet_length(p_command::text)>32768 then raise exception 'COMMAND_TOO_LARGE'; end if;
  case v_type
    when 'endGoal' then v_keys:=array['type','id'];
    when 'createGoal' then v_keys:=array['type','title','standards'];
    when 'editGoal' then v_keys:=array['type','id','title','standards'];
    when 'achieveGoal' then v_keys:=array['type','id'];
    when 'reorderGoals' then v_keys:=array['type','id','direction'];
    else raise exception 'INVALID_COMMAND';
  end case;
  if not(p_command ?& v_keys) or (p_command-v_keys-CASE v_type
      when 'createGoal' then array['categoryLabel'] when 'editGoal' then array['categoryLabel']
      when 'achieveGoal' then array['coefficient','reflection'] when 'reorderGoals' then array['targetId'] when 'endGoal' then array[]::text[] end)<>'{}'::jsonb
    then raise exception 'INVALID_COMMAND'; end if;
  if v_type in ('createGoal','editGoal') then
    if jsonb_typeof(p_command->'title') is distinct from 'string' or length(btrim(p_command->>'title'))=0
      or jsonb_typeof(p_command->'standards') is distinct from 'array' or jsonb_array_length(p_command->'standards')=0
      or exists(select 1 from jsonb_array_elements(p_command->'standards') item where jsonb_typeof(item) is distinct from 'string' or length(btrim(item #>> '{}'))=0)
      or (p_command ? 'categoryLabel' and jsonb_typeof(p_command->'categoryLabel') not in ('string','null'))
 then raise exception 'INVALID_COMMAND'; end if;
  end if;
  if v_type<>'createGoal' then
    if jsonb_typeof(p_command->'id') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
    perform (p_command->>'id')::uuid;
  end if;
  if v_type='achieveGoal' then
    if (p_command ? 'coefficient' and jsonb_typeof(p_command->'coefficient') is distinct from 'number')
      or (p_command ? 'reflection' and jsonb_typeof(p_command->'reflection') is distinct from 'string')
      then raise exception 'INVALID_COMMAND'; end if;
  elsif v_type='reorderGoals' then
    if jsonb_typeof(p_command->'direction') is distinct from 'string' or p_command->>'direction' not in ('up','down') then raise exception 'INVALID_COMMAND'; end if;
    if p_command ? 'targetId' then
      if jsonb_typeof(p_command->'targetId') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
      perform (p_command->>'targetId')::uuid;
    end if;
  end if;
  return;
exception when invalid_text_representation then raise exception 'INVALID_COMMAND';
end $$;

create function adventure_private.check_task_input(p_owner uuid, p_command jsonb, p_today date)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_type text := p_command->>'type';
  v_keys text[];
  v_day date;
begin
  if p_owner is null or p_today is null or jsonb_typeof(p_command) is distinct from 'object'
    then raise exception 'INVALID_COMMAND'; end if;
  if octet_length(p_command::text)>32768 then raise exception 'COMMAND_TOO_LARGE'; end if;
  if v_type is null or v_type not in ('createTask','editTask','completeTask','cancelTaskCompletion','deleteTask') then raise exception 'INVALID_COMMAND'; end if;
  case v_type
    when 'createTask' then v_keys:=array['type','title','description','plannedOn','destination'];
    when 'editTask' then v_keys:=array['type','id','title','description','plannedOn','destination'];
    when 'completeTask' then v_keys:=array['type','id'];
    when 'deleteTask' then v_keys:=array['type','id'];
    when 'cancelTaskCompletion' then v_keys:=array['type','completionId'];
    else raise exception 'INVALID_COMMAND';
  end case;
  if p_command-v_keys <> '{}'::jsonb or not(p_command ?& v_keys) then raise exception 'INVALID_COMMAND'; end if;
  if v_type in ('createTask','editTask') then
    if jsonb_typeof(p_command->'title') is distinct from 'string' or length(btrim(p_command->>'title'))=0
      or jsonb_typeof(p_command->'description') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
  end if;
  if v_type in ('createTask','editTask') then
    if jsonb_typeof(p_command->'plannedOn') is distinct from 'string' or p_command->>'plannedOn' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or jsonb_typeof(p_command->'destination') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
    v_day:=(p_command->>'plannedOn')::date;
    if v_day::text<>p_command->>'plannedOn' then raise exception 'INVALID_COMMAND'; end if;
    if p_command->>'destination'<>'' then perform (p_command->>'destination')::uuid; end if;
  end if;
  if p_command ? 'id' then
    if jsonb_typeof(p_command->'id') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
    perform (p_command->>'id')::uuid;
  end if;
  if p_command ? 'completionId' then
    if jsonb_typeof(p_command->'completionId') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
    perform (p_command->>'completionId')::uuid;
  end if;
  return;
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then raise exception 'INVALID_COMMAND';
end $$;

create function adventure_private.check_recurring_input(p_owner uuid,p_command jsonb,p_today date)
returns void language plpgsql security invoker set search_path='' as $$
declare typ text:=p_command->>'type'; keys text[]; optional text[]:='{}'; d date; v_period_type text;
begin
 if p_owner is null or p_today is null or jsonb_typeof(p_command) is distinct from 'object' then raise exception 'INVALID_COMMAND'; end if;
  if octet_length(p_command::text)>32768 then raise exception 'COMMAND_TOO_LARGE'; end if;
 case typ
 when 'createRecurringTask' then keys:=array['type','today','title','description','periodType','startOn','requiredCount','destination'];
 when 'editRecurringTask' then keys:=array['type','today','id','title','description','requiredCount'];optional:=array['startOn','destination'];
 when 'recordRecurringCompletion','endRecurringTask','deleteRecurringTask' then keys:=array['type','today','id'];
 when 'cancelRecurringCompletion' then keys:=array['type','today','completionId'];
 else raise exception 'INVALID_COMMAND'; end case;
 if not(p_command ?& keys) or p_command-keys-optional<>'{}'::jsonb then raise exception 'INVALID_COMMAND'; end if;
 if jsonb_typeof(p_command->'today') is distinct from 'string' or p_command->>'today' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'INVALID_COMMAND'; end if;
 d:=(p_command->>'today')::date;
 if d not between date '0001-01-01' and date '9999-12-31' then raise exception 'INVALID_COMMAND'; end if;
 if d<>p_today then raise exception 'PLANNING_DATE_CHANGED'; end if;
 if p_command ? 'requiredCount' and (jsonb_typeof(p_command->'requiredCount') is distinct from 'number' or (p_command->>'requiredCount')::numeric<>trunc((p_command->>'requiredCount')::numeric) or (p_command->>'requiredCount')::numeric not between 1 and 9007199254740991) then raise exception 'INVALID_COMMAND'; end if;
 if p_command ? 'title' and (jsonb_typeof(p_command->'title') is distinct from 'string' or length(btrim(p_command->>'title'))=0 or jsonb_typeof(p_command->'description') is distinct from 'string') then raise exception 'INVALID_COMMAND'; end if;
 if typ='createRecurringTask' and (jsonb_typeof(p_command->'periodType') is distinct from 'string' or p_command->>'periodType' not in ('week','month','quarter','year')) then raise exception 'INVALID_COMMAND'; end if;
 if p_command ? 'startOn' then
   if jsonb_typeof(p_command->'startOn') is distinct from 'string' or p_command->>'startOn' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'INVALID_COMMAND'; end if;
   d:=(p_command->>'startOn')::date;
   if d not between date '0001-01-01' and date '9999-12-31' then raise exception 'INVALID_COMMAND'; end if;
 end if;
 if p_command ? 'completionId' then
   if jsonb_typeof(p_command->'completionId') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
   perform (p_command->>'completionId')::uuid;
 end if;
 if p_command ? 'id' then
   if jsonb_typeof(p_command->'id') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
   perform (p_command->>'id')::uuid;
 end if;
 if p_command ? 'startOn' then
   v_period_type:=p_command->>'periodType';
   if v_period_type is null then select period_type into v_period_type from public.adventure_recurring_tasks where owner_id=p_owner and id=(p_command->>'id')::uuid; end if;
   -- A first complete period must be representable by the frozen history
   -- format. This is a storage precondition, not a start-date policy.
   perform public.adventure_recurring_period((p_command->>'startOn')::date,v_period_type,(p_command->>'startOn')::date);
 end if;
 if p_command ? 'destination' then
   if jsonb_typeof(p_command->'destination') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
   if p_command->>'destination'<>'' then perform (p_command->>'destination')::uuid; end if;
 end if;
 return;
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then raise exception 'INVALID_COMMAND';
end $$;

create or replace function public.adventure_growth_read(p_owner uuid,p_version bigint default null,p_cursor uuid default null)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare v_version bigint; v_xp bigint; v_total bigint; v_items jsonb; v_cursor_revision bigint; v_next uuid;
begin
  if p_owner is null or p_version<0 or (p_cursor is not null and p_version is null) then raise exception 'INVALID_COMMAND'; end if;
  select revision into v_version from public.adventure_accounts where owner_id=p_owner for share;
  if not found then
    if p_version is not null and p_version<>0 then raise exception 'VERSION_CONFLICT'; end if;
    if p_cursor is not null then raise exception 'NOT_FOUND'; end if;
    -- No account row exists to lock. Return one empty snapshot even if a first write races this read.
    return jsonb_build_object('version',0,'growth',public.adventure_growth_facts(null),'pageSize',10,'total',0,'items','[]'::jsonb,'nextCursor',null);
  end if;
  if p_version is not null and p_version<>v_version then raise exception 'VERSION_CONFLICT'; end if;
  select count(*),coalesce(sum(amount),0) into v_total,v_xp from public.adventure_events
    where owner_id=p_owner and kind in ('task_completed','goal_achieved') and invalidated_at is null;
  if v_xp<>coalesce((select total_xp from public.adventure_accounts where owner_id=p_owner),0) then raise exception 'INCONSISTENT_REWARDS'; end if;
  if p_cursor is not null then
    select applied_revision into v_cursor_revision from public.adventure_events where owner_id=p_owner and id=p_cursor
      and kind in ('task_completed','goal_achieved') and invalidated_at is null;
    if not found then raise exception 'NOT_FOUND'; end if;
  end if;
  select coalesce(jsonb_agg(public.adventure_reward_view(p_owner,id) order by applied_revision desc,id desc),'[]'::jsonb)
    into v_items from (select id,applied_revision from public.adventure_events
      where owner_id=p_owner and kind in ('task_completed','goal_achieved') and invalidated_at is null
      and (p_cursor is null or (applied_revision,id)<(v_cursor_revision,p_cursor))
      order by applied_revision desc,id desc limit 11) rewards;
  if jsonb_array_length(v_items)>10 then v_items:=v_items-10; v_next:=(v_items->9->>'id')::uuid; end if;
  return jsonb_build_object('version',v_version,'growth',public.adventure_growth_facts(p_owner),
    'pageSize',10,'total',v_total,'items',v_items,'nextCursor',v_next);
end $$;

create or replace function public.adventure_planning_read(p_owner uuid,p_page integer default 1,p_page_size integer default 20,p_include_terminal boolean default false)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare v_account public.adventure_accounts; v_result jsonb;
begin
  if p_owner is null or p_page is null or p_page not between 1 and 1000000 or p_page_size is null or p_page_size not between 1 and 50
    or p_include_terminal is null then raise exception 'INVALID_COMMAND'; end if;
  select * into v_account from public.adventure_accounts where owner_id=p_owner for share;
  if not found then
    -- Pin the absent-owner snapshot; later statements may see its first commit.
    return jsonb_build_object('version',0,'today',(clock_timestamp() at time zone 'Asia/Shanghai')::date,
      'page',p_page,'pageSize',p_page_size,'totalGoals',0,'goals','[]'::jsonb,'growth',public.adventure_growth_facts(null),
      'capabilities',jsonb_build_object('createGoal','{"allowed":true}'::jsonb,'createTask','{"allowed":true}'::jsonb,'growth','{"allowed":true}'::jsonb,'progress','{"allowed":true}'::jsonb));
  end if;
  if v_account.total_xp<>(select coalesce(sum(amount),0) from public.adventure_events where owner_id=p_owner and kind in ('task_completed','goal_achieved') and invalidated_at is null) then raise exception 'INCONSISTENT_REWARDS'; end if;
  select jsonb_build_object('version',v_account.revision,'today',(clock_timestamp() at time zone 'Asia/Shanghai')::date,
    'page',p_page,'pageSize',p_page_size,
    'totalGoals',(select count(*) from public.adventure_goals g where g.owner_id=p_owner and g.kind='real' and (g.status='active' or p_include_terminal)),
    'goals',coalesce((select jsonb_agg(item order by terminal_rank,sort_rank,terminated_at desc,id) from (
      select g.id,case when g.status='active' then 0 else 1 end terminal_rank,case when g.status='active' then g.sort_order end sort_rank,
        case when g.status<>'active' then g.terminated_at end terminated_at,public.adventure_goal_view(p_owner,g.id) item
      from public.adventure_goals g where g.owner_id=p_owner and g.kind='real' and (g.status='active' or p_include_terminal)
      order by terminal_rank,sort_rank,terminated_at desc,g.id limit p_page_size offset (p_page::bigint-1)*p_page_size) goals),'[]'::jsonb),
    'growth',public.adventure_growth_facts(p_owner),
    'capabilities',jsonb_build_object('createGoal','{"allowed":true}'::jsonb,'createTask','{"allowed":true}'::jsonb,'growth','{"allowed":true}'::jsonb,'progress','{"allowed":true}'::jsonb)) into v_result;
  if octet_length(v_result::text)>1000000 then raise exception 'CAPACITY_REACHED'; end if;
  return v_result;
end $$;

create or replace function public.adventure_goal_view(p_owner uuid,p_goal uuid)
returns jsonb language sql security invoker set search_path='' as $$
  select jsonb_build_object('id',g.id,'title',g.title,'standards',g.standards,'categoryLabel',g.category_label,
    'taskCount',(select count(*) from public.adventure_tasks t where t.owner_id=g.owner_id and t.goal_id=g.id and t.kind='once' and t.deleted_at is null and t.status in ('pending','completed'))+(select count(*) from public.adventure_recurring_tasks p where p.owner_id=g.owner_id and p.goal_id=g.id and p.status='active' and p.deleted_at is null),
    'focused',g.focused,'sortOrder',g.sort_order,'createdAt',g.created_at,'status',g.status,'terminatedAt',g.terminated_at,
    'achievement',(select jsonb_build_object('id',e.id,'occurredOn',e.occurred_on,'reflection',e.snapshot->>'reflection',
      'reward',jsonb_build_object('amount',e.amount,'calculation',e.calculation)) from public.adventure_events e
      where e.owner_id=g.owner_id and e.goal_id=g.id and e.kind='goal_achieved'),
    'progress',(select jsonb_build_object('completed',count(*) filter(where t.status='completed'),'total',count(*),
      'ratio',case when count(*)=0 then null else (count(*) filter(where t.status='completed'))::numeric/count(*) end)
      from public.adventure_tasks t where t.kind='once' and t.owner_id=g.owner_id and t.goal_id=g.id and t.deleted_at is null and t.status in ('pending','completed')),
    'policyFacts',adventure_private.goal_state_facts(p_owner,g.id))
  from public.adventure_goals g
  where g.owner_id=p_owner and g.id=p_goal and g.kind='real';
$$;

create or replace function public.adventure_task_view(p_owner uuid,p_task uuid,p_today date)
returns jsonb language sql security invoker set search_path = '' as $$
  select jsonb_build_object('id',t.id,'title',t.title,'description',t.description,'plannedOn',t.planned_on,
      'rescheduleMin',p_today,
      'arrangements',(select coalesce(jsonb_agg(jsonb_build_object('id',a->'id','kind',a->'kind','sourceEventId',a->'sourceEventId','oldPlannedOn',a->'oldPlannedOn','newPlannedOn',a->'newPlannedOn','occurredAt',a->'occurredAt')),'[]'::jsonb) from jsonb_array_elements(history.value->'items') a),'totalArrangements',history.value->'total',
      'status',t.status,'completedOn',t.completed_on,'completionId',e.id,
      'reward',case when e.id is not null then jsonb_build_object('amount',e.amount,'calculation',e.calculation) end,
      'completionOrigin',case when e.id is not null then jsonb_build_object('goalId',e.goal_id,'goalTitle',e.snapshot->>'goalTitle','categoryLabel',e.snapshot->'categoryLabel','title',e.snapshot->>'title','description',e.snapshot->>'description','plannedOn',e.snapshot->>'plannedOn','occurredOn',e.occurred_on) end,
      'goalId',case when g.kind='real' then g.id end,'goalTitle',case when g.kind='real' then g.title end,
      'independent',g.kind='inbox','overdue',t.status='pending' and t.planned_on<p_today,
      'progress',(select jsonb_build_object('completed',count(*) filter(where x.status='completed'),'total',count(*),
        'ratio',case when count(*)=0 then null else (count(*) filter(where x.status='completed'))::numeric/count(*) end)
        from public.adventure_tasks x where x.kind='once' and x.owner_id=t.owner_id and x.goal_id=t.goal_id and x.deleted_at is null and x.status in ('pending','completed')),
      'policyFacts',adventure_private.task_decision_facts(p_owner,t.id,e.id,case when g.kind='real' then g.id::text else '' end))
  from public.adventure_tasks t join public.adventure_goals g on (g.owner_id,g.id)=(t.owner_id,t.goal_id)
    left join public.adventure_events e on e.owner_id=t.owner_id and e.task_id=t.id and e.kind='task_completed' and e.invalidated_at is null
  cross join lateral (select public.adventure_task_history(p_owner,t.id,1) value) history
  where t.kind='once' and t.owner_id=p_owner and t.id=p_task and t.deleted_at is null;
$$;

create or replace function public.adventure_migration_options(p_owner uuid,p_kind text,p_id uuid,p_page integer default 1)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare v_revision bigint; v_options jsonb; v_total bigint; v_result jsonb;
begin
  if p_owner is null or p_id is null or p_kind is distinct from 'task' or p_page is null or p_page not between 1 and 1000000 then raise exception 'INVALID_COMMAND'; end if;
  select revision into v_revision from public.adventure_accounts where owner_id=p_owner for share;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not exists(select 1 from public.adventure_tasks where kind='once' and owner_id=p_owner and id=p_id and deleted_at is null) then raise exception 'NOT_FOUND'; end if;
  with candidates as materialized (
    select ''::text id,'独立任务'::text name,0 rank,null::text status
    union all select g.id::text,g.title::text,1,g.status from public.adventure_goals g where g.owner_id=p_owner and g.kind='real'
  ) select (select count(*) from candidates),
    (select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'status',status) order by rank,name,id),'[]')
      from (select * from candidates order by rank,name,id limit 20 offset (p_page::bigint-1)*20) page) into v_total,v_options;
  v_result:=jsonb_build_object('version',coalesce(v_revision,0),'kind',p_kind,'entityId',p_id,'page',p_page,'pageSize',20,'total',v_total,'options',v_options,'today',(clock_timestamp() at time zone 'Asia/Shanghai')::date,
    'policyFacts',adventure_private.task_decision_facts(p_owner,p_id,null,null));
  if octet_length(v_result::text)>1000000 then raise exception 'CAPACITY_REACHED'; end if;
  return v_result;
end $$;

create or replace function public.adventure_task_impact(p_owner uuid,p_command jsonb,p_today date)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v_task public.adventure_tasks;
  v_goal public.adventure_goals;
begin
  if p_command->>'type' is distinct from 'deleteTask' then raise exception 'INVALID_COMMAND'; end if;
  select * into strict v_task from public.adventure_tasks where kind='once' and owner_id=p_owner and id=(p_command->>'id')::uuid and deleted_at is null;
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=v_task.goal_id;
  return jsonb_build_object('operation',p_command->>'type','entityId',v_task.id,'title',v_task.title,
    'stoppingGoals','[]'::jsonb,
    'stoppingTasks','[]'::jsonb,
    'preservedCompletedTasks',case when v_task.status='completed' then 1 else 0 end,
    'preservedAchievedGoals',0,
    'historicalArrangements',(select count(*) from public.adventure_events where owner_id=p_owner and task_id=v_task.id
      and kind='task_rescheduled'),
    'goalId',case when v_goal.kind='real' then v_goal.id end,
    'plannedOn',v_task.planned_on);
end $$;

create or replace function public.adventure_lifecycle_impact(p_owner uuid,p_command jsonb,p_today date)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_goal public.adventure_goals;
begin
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=(p_command->>'id')::uuid;
  return jsonb_build_object('operation','endGoal','entityId',v_goal.id,'title',v_goal.title,'stoppingGoals','[]'::jsonb,'stoppingTasks','[]'::jsonb,
    'preservedCompletedTasks',(select count(*) from public.adventure_tasks where kind='once' and owner_id=p_owner and goal_id=v_goal.id and status='completed' and deleted_at is null),
    'preservedAchievedGoals',0);
end $$;

create or replace function public.adventure_recurring_parent_view(p_owner uuid,p_id uuid,p_today date)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare p public.adventure_recurring_tasks; g public.adventure_goals; facts jsonb;
begin
 select * into p from public.adventure_recurring_tasks where owner_id=p_owner and id=p_id and deleted_at is null;
 if not found then raise exception 'NOT_FOUND'; end if;
 select * into strict g from public.adventure_goals where owner_id=p_owner and id=p.goal_id;
 facts:=adventure_private.recurring_decision_facts(p_owner,p_id,null,null,p_today);
 return jsonb_build_object('kind','recurring','id',p.id,'title',p.title,'description',p.description,'periodType',p.period_type,'startOn',p.start_on,'requiredCount',p.required_count,
  'status',case when p.status='ended' then 'ended' when p.start_on>p_today then 'not_started' else 'active' end,'endedAt',p.ended_at,'endedOn',p.ended_on,
  'goalId',case when g.kind='real' then g.id end,'goalTitle',case when g.kind='real' then g.title end,'categoryLabel',case when g.kind='real' then g.category_label end,'independent',g.kind='inbox',
  'completedPeriods',p.completed_periods,'effectiveChildren',facts->'parent'->'effectiveChildren','policyFacts',facts);
end $$;

create or replace function public.adventure_recurring_child_view(p_owner uuid,p_id uuid,p_today date)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare e public.adventure_events;
begin
 select * into e from public.adventure_events where owner_id=p_owner and task_id=p_id and kind='task_completed' and recurring_parent_id is not null;
 if not found then raise exception 'NOT_FOUND'; end if;
 return jsonb_build_object('kind','recurring_child','id',p_id,'parentId',e.recurring_parent_id,'completionId',e.id,
  'status',case when e.invalidated_at is null then 'completed' else 'cancelled' end,'invalidatedAt',e.invalidated_at,
  'snapshot',e.snapshot->'recurring','reward',jsonb_build_object('amount',e.amount,'calculation',e.calculation),
  'policyFacts',adventure_private.recurring_decision_facts(p_owner,e.recurring_parent_id,e.id,null,p_today));
end $$;

create or replace function public.adventure_planning_preview(p_owner uuid, p_expected_version bigint, p_command jsonb)
returns jsonb language plpgsql security invoker set search_path = '' set lock_timeout = '3s' as $$
declare v_context jsonb;
begin
  v_context:=adventure_private.read_decision_context(p_owner,null,p_expected_version,p_command,null);
  if p_command->>'type' is distinct from 'createGoal' then raise exception 'INVALID_COMMAND'; end if;
  perform adventure_private.check_goal_input(p_owner,p_command);
  return jsonb_build_object('version',v_context->'version','today',v_context->'today',
    'allowed',true,'requiresConfirmation',false,'message','保存后更新规划，不改变目标状态或经验');
end $$;

create or replace function adventure_private.load_recurring(p_owner uuid,p_command jsonb,p_today date)
returns adventure_private.recurring_basis language plpgsql security invoker set search_path='' as $$
declare p public.adventure_recurring_tasks; q jsonb; n bigint:=0; c bigint:=0; v_parent uuid;
begin
  v_parent:=(p_command->>'id')::uuid;
  if p_command ? 'completionId' then select recurring_parent_id into strict v_parent from public.adventure_events
    where owner_id=p_owner and id=(p_command->>'completionId')::uuid and kind='task_completed'; end if;
  select * into strict p from public.adventure_recurring_tasks where owner_id=p_owner and id=v_parent and deleted_at is null;
  q:=public.adventure_recurring_state(p_owner,p.id,p_today)->'period';
  if q<>'null'::jsonb then n:=(q->>'number')::bigint;c:=(q->>'completed')::bigint; end if;
  return (p,q,n,c,case when n>0 and p.tracked_period_no=n then p.tracked_period_satisfied else false end)::adventure_private.recurring_basis;
end $$;

create function adventure_private.finish_task(
  p_owner uuid,p_request_id text,p_revision bigint,p_command jsonb,p_now timestamptz,
  v_task public.adventure_tasks,v_goal public.adventure_goals,v_before jsonb,v_done public.adventure_events,
  v_kind text,v_delta bigint,p_growth jsonb,v_impact jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v_type text:=p_command->>'type'; v_today date:=(p_now at time zone 'Asia/Shanghai')::date;
  v_event uuid:=gen_random_uuid(); v_group uuid:=gen_random_uuid();
  v_after jsonb; v_snapshot jsonb; v_reward jsonb; v_result jsonb;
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
  perform adventure_private.assert_growth(p_owner,p_growth,p_now,v_delta,'after');
  v_result:=jsonb_build_object('entityId',v_task.id,'message',p_growth->>'message',
    'completionId',case when v_type='completeTask' then v_event when v_type='cancelTaskCompletion' then v_done.id end,
    'reward',v_reward,'growthChange',p_growth->'change');
  update public.adventure_events set snapshot=snapshot||jsonb_build_object('result',v_result) where owner_id=p_owner and id=v_event;
  return jsonb_build_object('version',p_revision+1,'result',v_result);
end $$;

create function adventure_private.finish_recurring(
  p_owner uuid,p_request_id text,p_revision bigint,p_command jsonb,p_now timestamptz,
  p public.adventure_recurring_tasks,old_parent public.adventure_recurring_tasks,g public.adventure_goals,
  n bigint,c bigint,prior_satisfied boolean,event_kind text,event_id uuid,child_id uuid,done public.adventure_events,
  source jsonb,reward jsonb,delta bigint,p_growth jsonb,p_counter jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  typ text:=p_command->>'type'; today date:=(p_now at time zone 'Asia/Shanghai')::date;
  counter jsonb; v_period jsonb; snap jsonb; result jsonb; satisfied boolean; count_delta integer;

begin

 -- Consume only the fixed counter calculation, and protect the factual
 -- relationship between the persisted count and the actual event/period.
 if jsonb_typeof(p_counter) is distinct from 'object' or p_counter-array['period','completed','satisfied','delta']<>'{}'::jsonb
   or not(p_counter ?& array['period','completed','satisfied','delta'])
   or jsonb_typeof(p_counter->'completed') is distinct from 'number'
   or jsonb_typeof(p_counter->'satisfied') is distinct from 'boolean'
   or jsonb_typeof(p_counter->'delta') is distinct from 'number'
   then raise exception 'INVALID_COMMAND'; end if;
 v_period:=public.adventure_recurring_period(p.start_on,p.period_type,coalesce(p.ended_on,today));
 satisfied:=(p_counter->>'satisfied')::boolean;count_delta:=(p_counter->>'delta')::integer;
 if p_counter->'period' is distinct from coalesce(v_period,'null'::jsonb)
   or (p_counter->>'completed')::numeric is distinct from c::numeric
   or (p_counter->>'delta')::numeric is distinct from count_delta::numeric
   or n is distinct from coalesce((v_period->>'number')::bigint,0)
   or satisfied is distinct from (n>0 and c>=p.required_count)
   or count_delta is distinct from satisfied::integer-prior_satisfied::integer
   then raise exception 'VERSION_CONFLICT'; end if;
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
   encode(sha256(convert_to(p_command::text,'UTF8')),'hex'),typ,p_revision+1,case when typ='recordRecurringCompletion' then delta end,case when typ='recordRecurringCompletion' then reward->'calculation' end,snap,p_now);
 if typ='cancelRecurringCompletion' then
   update public.adventure_events set invalidated_at=p_now,invalidated_by_event_id=event_id where owner_id=p_owner and id=done.id and invalidated_at is null;
 end if;
 perform adventure_private.advance_account(p_owner,p_revision,p_now,delta);
 result:=jsonb_build_object('entityId',coalesce(child_id,p.id),'message',case typ when 'endRecurringTask' then '周期任务已结束' when 'deleteRecurringTask' then '未开始的周期任务已删除' else '已保存周期任务' end);
 if child_id is not null then
   perform adventure_private.assert_growth(p_owner,p_growth,p_now,delta,'after');
   result:=result||jsonb_build_object('message',p_growth->>'message','completionId',case when typ='recordRecurringCompletion' then event_id else done.id end,'reward',reward,'growthChange',p_growth->'change');
   if source is not null then result:=result||jsonb_build_object('source',source||jsonb_build_object('taskKind','recurring_child')); end if;
 end if;
 if octet_length(result::text)>1000000 then raise exception 'CAPACITY_REACHED'; end if;
 update public.adventure_events set snapshot=snapshot||jsonb_build_object('result',result) where owner_id=p_owner and id=event_id;
 return jsonb_build_object('version',p_revision+1,'result',result);
end $$;

create or replace function public.adventure_create_goal(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'createGoal',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_goal public.adventure_goals; v_order bigint;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_goal_input(p_owner,p_command);
  select coalesce(max(sort_order),-1)+1 into v_order from public.adventure_goals where owner_id=p_owner and kind='real' and status='active';
  if v_order>9007199254740991 then raise exception 'CAPACITY_REACHED'; end if;
  insert into public.adventure_goals(owner_id,title,standards,category_label,sort_order,created_at,updated_at)
    values(p_owner,btrim(p_command->>'title'),p_command->'standards',nullif(btrim(p_command->>'categoryLabel',U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'),''),v_order,p_now,p_now) returning * into v_goal;
    return adventure_private.finish_goal(p_owner,p_request_id,p_revision,p_command,p_now,v_goal.id,'goal_created',jsonb_build_object('before',null,'after',to_jsonb(v_goal)-'owner_id'),'已创建');
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_edit_goal(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_fingerprint text)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'editGoal',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_goal public.adventure_goals; v_before jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_goal_input(p_owner,p_command);
  perform adventure_private.assert_goal_basis(p_owner,p_command,p_fingerprint,false);
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=(p_command->>'id')::uuid;
  v_before:=to_jsonb(v_goal)-'owner_id';
  update public.adventure_goals set title=btrim(p_command->>'title'),standards=p_command->'standards',
    category_label=case when p_command ? 'categoryLabel' then nullif(btrim(p_command->>'categoryLabel',U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'),'') else category_label end,updated_at=p_now
    where owner_id=p_owner and id=v_goal.id returning * into v_goal;
    return adventure_private.finish_goal(p_owner,p_request_id,p_revision,p_command,p_now,v_goal.id,'goal_updated',jsonb_build_object('before',v_before,'after',to_jsonb(v_goal)-'owner_id'),'已保存');
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_reorder_goals(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_fingerprint text)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'reorderGoals',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_goal public.adventure_goals; v_before jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_goal_input(p_owner,p_command);
  perform adventure_private.assert_goal_basis(p_owner,p_command,p_fingerprint,false);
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

create function public.adventure_end_goal(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_fingerprint text)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'endGoal',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_today date:=(p_now at time zone 'Asia/Shanghai')::date;
  v_goal public.adventure_goals; v_before jsonb; v_impact jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_goal_input(p_owner,p_command);
  perform adventure_private.assert_goal_basis(p_owner,p_command,p_fingerprint,false);
  v_impact:=public.adventure_lifecycle_impact(p_owner,p_command,v_today);
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=(p_command->>'id')::uuid;
  v_before:=to_jsonb(v_goal)-'owner_id';
  update public.adventure_goals set status='ended',focused=false,terminated_at=p_now,termination_cause='ended',updated_at=p_now
    where owner_id=p_owner and id=v_goal.id returning * into v_goal;
  return adventure_private.finish_goal(p_owner,p_request_id,p_revision,p_command,p_now,v_goal.id,'goal_ended',jsonb_build_object('before',v_before,'after',to_jsonb(v_goal)-'owner_id','impact',v_impact),'目标已结束');
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_achieve_goal(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_growth jsonb,p_fingerprint text,p_reward jsonb)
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
  v_result jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_goal_input(p_owner,p_command);
  perform adventure_private.assert_goal_basis(p_owner,p_command,p_fingerprint,true);
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=(p_command->>'id')::uuid;
  v_plan:=adventure_private.goal_reward_facts(p_owner,v_goal.id);
  -- Validate persisted calculation shape, exact selected action IDs and
  -- current coefficient from the original envelope; the amount is a Worker
  -- domain decision, not recalculated in SQL.
  if not public.adventure_receipt_safe(p_reward,'reward')
    or p_reward->'calculation'->>'type' is distinct from 'goal_actions'
    or p_reward->'calculation'->'actionIds' is distinct from v_plan->'actionIds'
    or (p_reward->'calculation'->>'coefficient')::integer is distinct from coalesce((p_command->>'coefficient')::integer,1)
    then raise exception 'VERSION_CONFLICT'; end if;
  v_reward:=p_reward; v_amount:=(v_reward->>'amount')::bigint;
  if octet_length(jsonb_build_object('reward',v_reward,'actionSources',v_plan->'actionSources')::text)>900000
    then raise exception 'CAPACITY_REACHED'; end if;
  perform adventure_private.assert_growth(p_owner,p_growth,p_now,v_amount,'before');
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
  perform adventure_private.assert_growth(p_owner,p_growth,p_now,v_amount,'after');
  v_result:=jsonb_build_object('entityId',v_goal.id,'achievementId',v_event,'reward',v_reward,
    'message',p_growth->>'message','growthChange',p_growth->'change');
  if octet_length(v_result::text)>1000000 then raise exception 'CAPACITY_REACHED'; end if;
  update public.adventure_events set snapshot=snapshot||jsonb_build_object('result',v_result) where owner_id=p_owner and id=v_event;
  return jsonb_build_object('version',p_revision+1,'result',v_result);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_create_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_growth jsonb,p_fingerprint text)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'createTask',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_today date:=(p_now at time zone 'Asia/Shanghai')::date;
  v_task public.adventure_tasks; v_goal public.adventure_goals;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_task_input(p_owner,p_command,v_today);
  perform adventure_private.assert_task_basis(p_owner,p_command,p_fingerprint);
  perform adventure_private.assert_growth(p_owner,p_growth,p_now,0,'before');
  v_goal:=adventure_private.resolve_destination(p_owner,p_command->>'destination',p_now);
  insert into public.adventure_tasks(owner_id,goal_id,title,description,planned_on,created_at,updated_at)
    values(p_owner,v_goal.id,btrim(p_command->>'title'),btrim(p_command->>'description'),(p_command->>'plannedOn')::date,p_now,p_now) returning * into v_task;
  return adventure_private.finish_task(p_owner,p_request_id,p_revision,p_command,p_now,v_task,v_goal,null,null,'task_created',0,p_growth,null);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_edit_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_growth jsonb,p_fingerprint text)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'editTask',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_today date:=(p_now at time zone 'Asia/Shanghai')::date;
  v_task public.adventure_tasks; v_goal public.adventure_goals; v_before jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_task_input(p_owner,p_command,v_today);
  perform adventure_private.assert_task_basis(p_owner,p_command,p_fingerprint);
  perform adventure_private.assert_growth(p_owner,p_growth,p_now,0,'before');
  v_goal:=adventure_private.resolve_destination(p_owner,p_command->>'destination',p_now);
  select to_jsonb(t)-'owner_id' into v_before from public.adventure_tasks t where owner_id=p_owner and id=(p_command->>'id')::uuid;
  update public.adventure_tasks set goal_id=v_goal.id,title=btrim(p_command->>'title'),description=btrim(p_command->>'description'),planned_on=(p_command->>'plannedOn')::date,updated_at=p_now
    where owner_id=p_owner and id=(p_command->>'id')::uuid returning * into v_task;
  return adventure_private.finish_task(p_owner,p_request_id,p_revision,p_command,p_now,v_task,v_goal,v_before,null,case when (v_before->>'planned_on')::date<>v_task.planned_on then 'task_rescheduled' when (v_before->>'goal_id')::uuid<>v_task.goal_id then 'task_migrated' else 'task_updated' end,0,p_growth,null);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_complete_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_growth jsonb,p_fingerprint text)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'completeTask',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_today date:=(p_now at time zone 'Asia/Shanghai')::date;
  v_task public.adventure_tasks; v_goal public.adventure_goals; v_before jsonb; v_amount bigint;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_task_input(p_owner,p_command,v_today);
  perform adventure_private.assert_task_basis(p_owner,p_command,p_fingerprint);
  -- Fixed-task calculation has one action and coefficient one in the stable
  -- receipt/journal protocol. Consume the Worker delta, checking that recipe.
  if p_growth->'change'->'xpDelta' is distinct from '1'::jsonb then raise exception 'INVALID_COMMAND'; end if;
  v_amount:=(p_growth->'change'->>'xpDelta')::bigint;
  perform adventure_private.assert_growth(p_owner,p_growth,p_now,v_amount,'before');
  select * into strict v_task from public.adventure_tasks where owner_id=p_owner and id=(p_command->>'id')::uuid;
  v_before:=to_jsonb(v_task)-'owner_id';
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=v_task.goal_id;
  update public.adventure_tasks set status='completed',completed_at=p_now,completed_on=v_today,updated_at=p_now where owner_id=p_owner and id=v_task.id returning * into v_task;
  return adventure_private.finish_task(p_owner,p_request_id,p_revision,p_command,p_now,v_task,v_goal,v_before,null,'task_completed',v_amount,p_growth,null);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_cancel_task_completion(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_growth jsonb,p_fingerprint text)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'cancelTaskCompletion',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_today date:=(p_now at time zone 'Asia/Shanghai')::date;
  v_task public.adventure_tasks; v_goal public.adventure_goals; v_before jsonb; v_done public.adventure_events;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_task_input(p_owner,p_command,v_today);
  perform adventure_private.assert_task_basis(p_owner,p_command,p_fingerprint);
  select * into strict v_done from public.adventure_events where owner_id=p_owner and id=(p_command->>'completionId')::uuid;
  perform adventure_private.assert_growth(p_owner,p_growth,p_now,-v_done.amount,'before');
  select * into strict v_task from public.adventure_tasks where owner_id=p_owner and id=v_done.task_id;
  v_before:=to_jsonb(v_task)-'owner_id';
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=v_task.goal_id;
  update public.adventure_tasks set status='pending',completed_at=null,completed_on=null,updated_at=p_now where owner_id=p_owner and id=v_task.id returning * into v_task;
  return adventure_private.finish_task(p_owner,p_request_id,p_revision,p_command,p_now,v_task,v_goal,v_before,v_done,'task_completion_cancelled',-v_done.amount,p_growth,null);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_delete_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_growth jsonb,p_fingerprint text)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'deleteTask',false);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  v_today date:=(p_now at time zone 'Asia/Shanghai')::date;
  v_task public.adventure_tasks; v_goal public.adventure_goals; v_before jsonb; v_impact jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_task_input(p_owner,p_command,v_today);
  perform adventure_private.assert_task_basis(p_owner,p_command,p_fingerprint);
  perform adventure_private.assert_growth(p_owner,p_growth,p_now,0,'before');
  v_impact:=public.adventure_task_impact(p_owner,p_command,v_today);
  select * into strict v_task from public.adventure_tasks where owner_id=p_owner and id=(p_command->>'id')::uuid;
  v_before:=to_jsonb(v_task)-'owner_id';
  select * into strict v_goal from public.adventure_goals where owner_id=p_owner and id=v_task.goal_id;
  update public.adventure_tasks set deleted_at=p_now,updated_at=p_now where owner_id=p_owner and id=v_task.id returning * into v_task;
  return adventure_private.finish_task(p_owner,p_request_id,p_revision,p_command,p_now,v_task,v_goal,v_before,null,'task_deleted',0,p_growth,v_impact);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_create_recurring_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_fingerprint text,p_counter jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'createRecurringTask',true);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  p public.adventure_recurring_tasks; g public.adventure_goals; event_id uuid:=gen_random_uuid();
  today date:=(p_now at time zone 'Asia/Shanghai')::date; q jsonb; n bigint;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_recurring_input(p_owner,p_command,today);
  perform adventure_private.assert_recurring_basis(p_owner,p_command,today,p_fingerprint);
  g:=adventure_private.resolve_destination(p_owner,p_command->>'destination',p_now);
   insert into public.adventure_recurring_tasks(owner_id,goal_id,title,description,period_type,start_on,required_count,created_at,updated_at)
    values(p_owner,g.id,btrim(p_command->>'title'),btrim(p_command->>'description'),p_command->>'periodType',(p_command->>'startOn')::date,(p_command->>'requiredCount')::bigint,p_now,p_now) returning * into p;
   q:=public.adventure_recurring_period(p.start_on,p.period_type,today);n:=coalesce((q->>'number')::bigint,0);
  return adventure_private.finish_recurring(p_owner,p_request_id,p_revision,p_command,p_now,p,null,g,n,0,false,'recurring_created',event_id,null,null,null,null,0,null,p_counter);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_edit_recurring_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_fingerprint text,p_counter jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'editRecurringTask',true);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  p public.adventure_recurring_tasks; g public.adventure_goals; event_id uuid:=gen_random_uuid();
  today date:=(p_now at time zone 'Asia/Shanghai')::date; basis adventure_private.recurring_basis; q jsonb; n bigint;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_recurring_input(p_owner,p_command,today);
  perform adventure_private.assert_recurring_basis(p_owner,p_command,today,p_fingerprint);
  basis:=adventure_private.load_recurring(p_owner,p_command,today);
  p:=basis.parent;
  if p_command ? 'destination' then g:=adventure_private.resolve_destination(p_owner,p_command->>'destination',p_now);
  else select * into strict g from public.adventure_goals where owner_id=p_owner and id=p.goal_id; end if;
   update public.adventure_recurring_tasks set title=btrim(p_command->>'title'),description=btrim(p_command->>'description'),required_count=(p_command->>'requiredCount')::bigint,
     goal_id=g.id,start_on=case when p_command ? 'startOn' then (p_command->>'startOn')::date else start_on end,updated_at=p_now
     where owner_id=p_owner and id=p.id returning * into p;
   q:=public.adventure_recurring_period(p.start_on,p.period_type,today);n:=coalesce((q->>'number')::bigint,0);
  return adventure_private.finish_recurring(p_owner,p_request_id,p_revision,p_command,p_now,p,basis.parent,g,n,basis.completed,basis.prior_satisfied,'recurring_updated',event_id,null,null,null,null,0,null,p_counter);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_record_recurring_completion(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_growth jsonb,p_fingerprint text,p_counter jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'recordRecurringCompletion',true);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  p public.adventure_recurring_tasks; g public.adventure_goals; event_id uuid:=gen_random_uuid();
  today date:=(p_now at time zone 'Asia/Shanghai')::date; basis adventure_private.recurring_basis; child_id uuid; source jsonb; reward jsonb; n bigint; q jsonb; v_amount bigint;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_recurring_input(p_owner,p_command,today);
  perform adventure_private.assert_recurring_basis(p_owner,p_command,today,p_fingerprint);
  basis:=adventure_private.load_recurring(p_owner,p_command,today);
  p:=basis.parent;
  -- The unchanged history trigger checks the immutable fixed-task recipe.
  -- Consume the Worker amount; only validate representability before casting.
  if jsonb_typeof(p_growth->'change'->'xpDelta') is distinct from 'number'
    or (p_growth->'change'->>'xpDelta')::numeric not between 1 and 9007199254740991
    or (p_growth->'change'->>'xpDelta')::numeric<>trunc((p_growth->'change'->>'xpDelta')::numeric)
    then raise exception 'INVALID_COMMAND'; end if;
  v_amount:=(p_growth->'change'->>'xpDelta')::bigint;
  perform adventure_private.assert_growth(p_owner,p_growth,p_now,v_amount,'before');
  select * into strict g from public.adventure_goals where owner_id=p_owner and id=p.goal_id;
  n:=basis.period_no; q:=basis.period;
   child_id:=gen_random_uuid();
   insert into public.adventure_tasks(id,owner_id,goal_id,kind,recurring_parent_id,title,description,planned_on,status,completed_at,completed_on,created_at,updated_at)
    values(child_id,p_owner,p.goal_id,'recurring_child',p.id,p.title,p.description,today,'completed',p_now,today,p_now,p_now);
   source:=jsonb_build_object('parentId',p.id,'childId',child_id,'title',p.title,'description',p.description,'periodType',p.period_type,'anchorOn',p.start_on,
    'periodNumber',n,'periodStartOn',p_counter->'period'->>'startOn','periodEndOn',p_counter->'period'->>'endOn','requiredCount',p.required_count,'occurredAt',p_now,'occurredOn',today,
    'goalId',case when g.kind='real' then g.id end,'goalTitle',case when g.kind='real' then g.title end,'categoryLabel',case when g.kind='real' then g.category_label end);
   reward:=jsonb_build_object('amount',v_amount,'calculation',jsonb_build_object('type','fixed_task','completionId',event_id,'count',1,'coefficient',1));
  return adventure_private.finish_recurring(p_owner,p_request_id,p_revision,p_command,p_now,p,basis.parent,g,basis.period_no,basis.completed+1,basis.prior_satisfied,'task_completed',event_id,child_id,null,source,reward,v_amount,p_growth,p_counter);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_cancel_recurring_completion(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_growth jsonb,p_fingerprint text,p_counter jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'cancelRecurringCompletion',true);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  p public.adventure_recurring_tasks; g public.adventure_goals; event_id uuid:=gen_random_uuid();
  today date:=(p_now at time zone 'Asia/Shanghai')::date; basis adventure_private.recurring_basis; child_id uuid; done public.adventure_events; reward jsonb;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_recurring_input(p_owner,p_command,today);
  perform adventure_private.assert_recurring_basis(p_owner,p_command,today,p_fingerprint);
  basis:=adventure_private.load_recurring(p_owner,p_command,today);
  p:=basis.parent;
  select * into strict g from public.adventure_goals where owner_id=p_owner and id=p.goal_id;
   select * into strict done from public.adventure_events where owner_id=p_owner and id=(p_command->>'completionId')::uuid;
   perform adventure_private.assert_growth(p_owner,p_growth,p_now,-done.amount,'before');
   child_id:=done.task_id;
   reward:=jsonb_build_object('amount',done.amount,'calculation',done.calculation);
  return adventure_private.finish_recurring(p_owner,p_request_id,p_revision,p_command,p_now,p,basis.parent,g,basis.period_no,basis.completed-1,basis.prior_satisfied,'task_completion_cancelled',event_id,child_id,done,null,reward,-done.amount,p_growth,p_counter);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_end_recurring_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_fingerprint text,p_counter jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'endRecurringTask',true);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  p public.adventure_recurring_tasks; g public.adventure_goals; event_id uuid:=gen_random_uuid();
  today date:=(p_now at time zone 'Asia/Shanghai')::date; basis adventure_private.recurring_basis;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_recurring_input(p_owner,p_command,today);
  perform adventure_private.assert_recurring_basis(p_owner,p_command,today,p_fingerprint);
  basis:=adventure_private.load_recurring(p_owner,p_command,today);
  p:=basis.parent;
  select * into strict g from public.adventure_goals where owner_id=p_owner and id=p.goal_id;
   update public.adventure_recurring_tasks set status='ended',ended_at=p_now,ended_on=today,updated_at=p_now where owner_id=p_owner and id=p.id returning * into p;

  return adventure_private.finish_recurring(p_owner,p_request_id,p_revision,p_command,p_now,p,basis.parent,g,basis.period_no,basis.completed,basis.prior_satisfied,'recurring_ended',event_id,null,null,null,null,0,null,p_counter);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

create function public.adventure_delete_recurring_task(p_owner uuid,p_request_id text,p_expected_version bigint,p_payload jsonb,p_fingerprint text,p_counter jsonb)
returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='3s' as $$
declare
  ctx adventure_private.write_context:=adventure_private.begin_write(p_owner,p_request_id,p_expected_version,p_payload,'deleteRecurringTask',true);
  p_command jsonb:=ctx.command; p_revision bigint:=ctx.revision; p_now timestamptz:=ctx.occurred_at;
  p public.adventure_recurring_tasks; g public.adventure_goals; event_id uuid:=gen_random_uuid();
  today date:=(p_now at time zone 'Asia/Shanghai')::date; basis adventure_private.recurring_basis;
begin
  if ctx.receipt is not null then return ctx.receipt; end if;
  perform adventure_private.check_recurring_input(p_owner,p_command,today);
  perform adventure_private.assert_recurring_basis(p_owner,p_command,today,p_fingerprint);
  basis:=adventure_private.load_recurring(p_owner,p_command,today);
  p:=basis.parent;
  select * into strict g from public.adventure_goals where owner_id=p_owner and id=p.goal_id;
   update public.adventure_recurring_tasks set deleted_at=p_now,updated_at=p_now where owner_id=p_owner and id=p.id returning * into p;

  return adventure_private.finish_recurring(p_owner,p_request_id,p_revision,p_command,p_now,p,basis.parent,g,basis.period_no,basis.completed,basis.prior_satisfied,'recurring_deleted',event_id,null,null,null,null,0,null,p_counter);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'INVALID_COMMAND';
end $$;

drop function public.adventure_growth(uuid,bigint,integer);
drop function public.adventure_goal_reward(uuid,uuid,integer);
drop function public.adventure_lifecycle_capability(uuid,jsonb,date);
drop function public.adventure_lifecycle_check(uuid,jsonb,date);
drop function public.adventure_task_capability(uuid,jsonb,date);
drop function public.adventure_migration_capability(uuid,jsonb,boolean);
drop function public.adventure_migration_check(uuid,jsonb);
drop function public.adventure_recurring_capability(uuid,jsonb,date);
drop function public.adventure_planning_capability(uuid,jsonb);
drop function public.adventure_planning_check(uuid,jsonb);
drop function public.adventure_task_check(uuid,jsonb,date);
drop function public.adventure_recurring_check(uuid,jsonb,date);

revoke execute on function public.adventure_growth_facts(uuid) from public,anon,authenticated;
grant execute on function public.adventure_growth_facts(uuid) to service_role;

revoke execute on function adventure_private.read_decision_context(uuid,text,bigint,jsonb,date) from public,anon,authenticated;
grant execute on function adventure_private.read_decision_context(uuid,text,bigint,jsonb,date) to service_role;

revoke execute on function adventure_private.assert_growth(uuid,jsonb,timestamptz,bigint,text) from public,anon,authenticated;
grant execute on function adventure_private.assert_growth(uuid,jsonb,timestamptz,bigint,text) to service_role;

revoke execute on function adventure_private.goal_state_facts(uuid,uuid) from public,anon,authenticated;
grant execute on function adventure_private.goal_state_facts(uuid,uuid) to service_role;

revoke execute on function adventure_private.goal_reward_facts(uuid,uuid) from public,anon,authenticated;
grant execute on function adventure_private.goal_reward_facts(uuid,uuid) to service_role;

revoke execute on function adventure_private.goal_decision_facts(uuid,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function adventure_private.goal_decision_facts(uuid,uuid,uuid,boolean) to service_role;

revoke execute on function public.adventure_goal_decision_basis(uuid,uuid,uuid,boolean,bigint,text,jsonb) from public,anon,authenticated;
grant execute on function public.adventure_goal_decision_basis(uuid,uuid,uuid,boolean,bigint,text,jsonb) to service_role;

revoke execute on function adventure_private.assert_goal_basis(uuid,jsonb,text,boolean) from public,anon,authenticated;
grant execute on function adventure_private.assert_goal_basis(uuid,jsonb,text,boolean) to service_role;

revoke execute on function adventure_private.task_decision_facts(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function adventure_private.task_decision_facts(uuid,uuid,uuid,text) to service_role;

revoke execute on function public.adventure_task_decision_basis(uuid,uuid,uuid,text,bigint,text,jsonb) from public,anon,authenticated;
grant execute on function public.adventure_task_decision_basis(uuid,uuid,uuid,text,bigint,text,jsonb) to service_role;

revoke execute on function adventure_private.assert_task_basis(uuid,jsonb,text) from public,anon,authenticated;
grant execute on function adventure_private.assert_task_basis(uuid,jsonb,text) to service_role;

revoke execute on function adventure_private.recurring_decision_facts(uuid,uuid,uuid,text,date) from public,anon,authenticated;
grant execute on function adventure_private.recurring_decision_facts(uuid,uuid,uuid,text,date) to service_role;

revoke execute on function public.adventure_recurring_decision_basis(uuid,uuid,uuid,text,date,bigint,text,jsonb) from public,anon,authenticated;
grant execute on function public.adventure_recurring_decision_basis(uuid,uuid,uuid,text,date,bigint,text,jsonb) to service_role;

revoke execute on function adventure_private.assert_recurring_basis(uuid,jsonb,date,text) from public,anon,authenticated;
grant execute on function adventure_private.assert_recurring_basis(uuid,jsonb,date,text) to service_role;

revoke execute on function adventure_private.check_goal_input(uuid,jsonb) from public,anon,authenticated;
grant execute on function adventure_private.check_goal_input(uuid,jsonb) to service_role;

revoke execute on function adventure_private.check_task_input(uuid,jsonb,date) from public,anon,authenticated;
grant execute on function adventure_private.check_task_input(uuid,jsonb,date) to service_role;

revoke execute on function adventure_private.check_recurring_input(uuid,jsonb,date) from public,anon,authenticated;
grant execute on function adventure_private.check_recurring_input(uuid,jsonb,date) to service_role;

revoke execute on function public.adventure_growth_read(uuid,bigint,uuid) from public,anon,authenticated;
grant execute on function public.adventure_growth_read(uuid,bigint,uuid) to service_role;

revoke execute on function public.adventure_planning_read(uuid,integer,integer,boolean) from public,anon,authenticated;
grant execute on function public.adventure_planning_read(uuid,integer,integer,boolean) to service_role;

revoke execute on function public.adventure_goal_view(uuid,uuid) from public,anon,authenticated;
grant execute on function public.adventure_goal_view(uuid,uuid) to service_role;

revoke execute on function public.adventure_task_view(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.adventure_task_view(uuid,uuid,date) to service_role;

revoke execute on function public.adventure_migration_options(uuid,text,uuid,integer) from public,anon,authenticated;
grant execute on function public.adventure_migration_options(uuid,text,uuid,integer) to service_role;

revoke execute on function public.adventure_task_impact(uuid,jsonb,date) from public,anon,authenticated;
grant execute on function public.adventure_task_impact(uuid,jsonb,date) to service_role;

revoke execute on function public.adventure_lifecycle_impact(uuid,jsonb,date) from public,anon,authenticated;
grant execute on function public.adventure_lifecycle_impact(uuid,jsonb,date) to service_role;

revoke execute on function public.adventure_recurring_parent_view(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.adventure_recurring_parent_view(uuid,uuid,date) to service_role;

revoke execute on function public.adventure_recurring_child_view(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.adventure_recurring_child_view(uuid,uuid,date) to service_role;

revoke execute on function public.adventure_planning_preview(uuid,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.adventure_planning_preview(uuid,bigint,jsonb) to service_role;

revoke execute on function adventure_private.load_recurring(uuid,jsonb,date) from public,anon,authenticated;
grant execute on function adventure_private.load_recurring(uuid,jsonb,date) to service_role;

revoke execute on function adventure_private.finish_task(uuid,text,bigint,jsonb,timestamptz,public.adventure_tasks,public.adventure_goals,jsonb,public.adventure_events,text,bigint,jsonb,jsonb) from public,anon,authenticated;
grant execute on function adventure_private.finish_task(uuid,text,bigint,jsonb,timestamptz,public.adventure_tasks,public.adventure_goals,jsonb,public.adventure_events,text,bigint,jsonb,jsonb) to service_role;

revoke execute on function adventure_private.finish_recurring(uuid,text,bigint,jsonb,timestamptz,public.adventure_recurring_tasks,public.adventure_recurring_tasks,public.adventure_goals,bigint,bigint,boolean,text,uuid,uuid,public.adventure_events,jsonb,jsonb,bigint,jsonb,jsonb) from public,anon,authenticated;
grant execute on function adventure_private.finish_recurring(uuid,text,bigint,jsonb,timestamptz,public.adventure_recurring_tasks,public.adventure_recurring_tasks,public.adventure_goals,bigint,bigint,boolean,text,uuid,uuid,public.adventure_events,jsonb,jsonb,bigint,jsonb,jsonb) to service_role;

revoke execute on function public.adventure_create_goal(uuid,text,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.adventure_create_goal(uuid,text,bigint,jsonb) to service_role;

revoke execute on function public.adventure_edit_goal(uuid,text,bigint,jsonb,text) from public,anon,authenticated;
grant execute on function public.adventure_edit_goal(uuid,text,bigint,jsonb,text) to service_role;

revoke execute on function public.adventure_reorder_goals(uuid,text,bigint,jsonb,text) from public,anon,authenticated;
grant execute on function public.adventure_reorder_goals(uuid,text,bigint,jsonb,text) to service_role;

revoke execute on function public.adventure_end_goal(uuid,text,bigint,jsonb,text) from public,anon,authenticated;
grant execute on function public.adventure_end_goal(uuid,text,bigint,jsonb,text) to service_role;

revoke execute on function public.adventure_achieve_goal(uuid,text,bigint,jsonb,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.adventure_achieve_goal(uuid,text,bigint,jsonb,jsonb,text,jsonb) to service_role;

revoke execute on function public.adventure_create_task(uuid,text,bigint,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.adventure_create_task(uuid,text,bigint,jsonb,jsonb,text) to service_role;

revoke execute on function public.adventure_edit_task(uuid,text,bigint,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.adventure_edit_task(uuid,text,bigint,jsonb,jsonb,text) to service_role;

revoke execute on function public.adventure_complete_task(uuid,text,bigint,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.adventure_complete_task(uuid,text,bigint,jsonb,jsonb,text) to service_role;

revoke execute on function public.adventure_cancel_task_completion(uuid,text,bigint,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.adventure_cancel_task_completion(uuid,text,bigint,jsonb,jsonb,text) to service_role;

revoke execute on function public.adventure_delete_task(uuid,text,bigint,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.adventure_delete_task(uuid,text,bigint,jsonb,jsonb,text) to service_role;

revoke execute on function public.adventure_create_recurring_task(uuid,text,bigint,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.adventure_create_recurring_task(uuid,text,bigint,jsonb,text,jsonb) to service_role;

revoke execute on function public.adventure_edit_recurring_task(uuid,text,bigint,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.adventure_edit_recurring_task(uuid,text,bigint,jsonb,text,jsonb) to service_role;

revoke execute on function public.adventure_record_recurring_completion(uuid,text,bigint,jsonb,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.adventure_record_recurring_completion(uuid,text,bigint,jsonb,jsonb,text,jsonb) to service_role;

revoke execute on function public.adventure_cancel_recurring_completion(uuid,text,bigint,jsonb,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.adventure_cancel_recurring_completion(uuid,text,bigint,jsonb,jsonb,text,jsonb) to service_role;

revoke execute on function public.adventure_end_recurring_task(uuid,text,bigint,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.adventure_end_recurring_task(uuid,text,bigint,jsonb,text,jsonb) to service_role;

revoke execute on function public.adventure_delete_recurring_task(uuid,text,bigint,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.adventure_delete_recurring_task(uuid,text,bigint,jsonb,text,jsonb) to service_role;

-- Check the exact replacement contract and permission boundary before commit.
do $$
declare n text; f oid;
begin
  if (select count(*) from pg_namespace where nspname in ('public','adventure_private'))<>2
    or exists(select 1 from pg_namespace n where n.nspname in ('public','adventure_private')
      and (pg_has_role('anon',n.nspowner,'MEMBER') or pg_has_role('authenticated',n.nspowner,'MEMBER')
        or pg_has_role('service_role',n.nspowner,'MEMBER')))
    then raise exception 'ADVENTURE_BOUNDARY_UNSAFE_SCHEMA_OWNER'; end if;
  foreach n in array array['adventure_create_goal','adventure_edit_goal','adventure_reorder_goals','adventure_achieve_goal','adventure_end_goal','adventure_create_task','adventure_edit_task','adventure_complete_task','adventure_cancel_task_completion','adventure_delete_task','adventure_create_recurring_task','adventure_edit_recurring_task','adventure_record_recurring_completion','adventure_cancel_recurring_completion','adventure_end_recurring_task','adventure_delete_recurring_task'] loop
    case n
      when 'adventure_create_goal' then f:=to_regprocedure('public.adventure_create_goal(uuid,text,bigint,jsonb)');
      when 'adventure_edit_goal' then f:=to_regprocedure('public.adventure_edit_goal(uuid,text,bigint,jsonb,text)');
      when 'adventure_reorder_goals' then f:=to_regprocedure('public.adventure_reorder_goals(uuid,text,bigint,jsonb,text)');
      when 'adventure_end_goal' then f:=to_regprocedure('public.adventure_end_goal(uuid,text,bigint,jsonb,text)');
      when 'adventure_achieve_goal' then f:=to_regprocedure('public.adventure_achieve_goal(uuid,text,bigint,jsonb,jsonb,text,jsonb)');
      when 'adventure_create_task' then f:=to_regprocedure('public.adventure_create_task(uuid,text,bigint,jsonb,jsonb,text)');
      when 'adventure_edit_task' then f:=to_regprocedure('public.adventure_edit_task(uuid,text,bigint,jsonb,jsonb,text)');
      when 'adventure_complete_task' then f:=to_regprocedure('public.adventure_complete_task(uuid,text,bigint,jsonb,jsonb,text)');
      when 'adventure_cancel_task_completion' then f:=to_regprocedure('public.adventure_cancel_task_completion(uuid,text,bigint,jsonb,jsonb,text)');
      when 'adventure_delete_task' then f:=to_regprocedure('public.adventure_delete_task(uuid,text,bigint,jsonb,jsonb,text)');
      when 'adventure_create_recurring_task' then f:=to_regprocedure('public.adventure_create_recurring_task(uuid,text,bigint,jsonb,text,jsonb)');
      when 'adventure_edit_recurring_task' then f:=to_regprocedure('public.adventure_edit_recurring_task(uuid,text,bigint,jsonb,text,jsonb)');
      when 'adventure_record_recurring_completion' then f:=to_regprocedure('public.adventure_record_recurring_completion(uuid,text,bigint,jsonb,jsonb,text,jsonb)');
      when 'adventure_cancel_recurring_completion' then f:=to_regprocedure('public.adventure_cancel_recurring_completion(uuid,text,bigint,jsonb,jsonb,text,jsonb)');
      when 'adventure_end_recurring_task' then f:=to_regprocedure('public.adventure_end_recurring_task(uuid,text,bigint,jsonb,text,jsonb)');
      when 'adventure_delete_recurring_task' then f:=to_regprocedure('public.adventure_delete_recurring_task(uuid,text,bigint,jsonb,text,jsonb)');
    end case;
    if n<>'adventure_create_goal' and to_regprocedure('public.'||n||'(uuid,text,bigint,jsonb)') is not null then raise exception 'ADVENTURE_OLD_WRITE_PRESENT'; end if;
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
      (p.prosrc ~ 'adventure_(planning_command|task_apply|goal_apply|lifecycle_apply|recurring_apply|growth|goal_growth_basis|goal_reward|lifecycle_check|lifecycle_capability|task_growth_basis|task_capability|migration_capability|migration_check|recurring_growth_basis|recurring_capability|planning_check|task_check|recurring_check|planning_capability)\M'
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

end $$;
-- Reject unsafe inherited or default grants before exposing the new schema.
do $$
begin
  if exists(select 1 from pg_class c where c.relnamespace='public'::regnamespace
    and c.relname like 'adventure\_%' escape '\' and c.relkind='r'
    and (pg_has_role('anon',c.relowner,'MEMBER') or pg_has_role('authenticated',c.relowner,'MEMBER')
      or pg_has_role('service_role',c.relowner,'MEMBER')))
    or exists(select 1 from pg_proc p where ((p.pronamespace='public'::regnamespace and p.proname like 'adventure\_%' escape '\')
      or p.pronamespace='adventure_private'::regnamespace)
      and (pg_has_role('anon',p.proowner,'MEMBER') or pg_has_role('authenticated',p.proowner,'MEMBER') or pg_has_role('service_role',p.proowner,'MEMBER')))
    then raise exception 'ADVENTURE_BOUNDARY_UNSAFE_OWNER'; end if;
  if exists(select 1 from pg_class c where c.relnamespace='public'::regnamespace and c.relname like 'adventure\_%' escape '\'
    and c.relkind='r' and (not c.relrowsecurity or c.relforcerowsecurity or has_table_privilege('anon',c.oid,'select,insert,update,delete,truncate,references,trigger')
      or has_table_privilege('authenticated',c.oid,'select,insert,update,delete,truncate,references,trigger') or has_table_privilege('service_role',c.oid,'delete,truncate,references,trigger')
      or exists(select 1 from aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) acl where acl.grantee=0)
      or exists(select 1 from pg_roles role where
        ((pg_has_role('anon',role.oid,'MEMBER') or pg_has_role('authenticated',role.oid,'MEMBER'))
          and (has_table_privilege(role.oid,c.oid,'select,insert,update,delete,truncate,references,trigger')
            or case when current_setting('server_version_num')::integer>=170000 then has_table_privilege(role.oid,c.oid,'maintain') else false end))
        or (pg_has_role('service_role',role.oid,'MEMBER')
          and (has_table_privilege(role.oid,c.oid,'delete,truncate,references,trigger')
            or has_table_privilege(role.oid,c.oid,'select with grant option,insert with grant option,update with grant option')
            or case when current_setting('server_version_num')::integer>=170000 then has_table_privilege(role.oid,c.oid,'maintain') else false end)))
      or exists(select 1 from unnest(array['select','insert','update']) v where not has_table_privilege('service_role',c.oid,v))))
    or exists(select 1 from pg_class c join pg_attribute a on a.attrelid=c.oid where c.relnamespace='public'::regnamespace
      and c.relname like 'adventure\_%' escape '\' and c.relkind='r' and a.attnum>0 and not a.attisdropped
      and (has_column_privilege('anon',c.oid,a.attname,'select,insert,update,references') or has_column_privilege('authenticated',c.oid,a.attname,'select,insert,update,references')
        or has_column_privilege('service_role',c.oid,a.attname,'references')
        or exists(select 1 from aclexplode(a.attacl) acl where acl.grantee=0)
        or exists(select 1 from pg_roles role where
          ((pg_has_role('anon',role.oid,'MEMBER') or pg_has_role('authenticated',role.oid,'MEMBER'))
            and has_column_privilege(role.oid,c.oid,a.attname,'select,insert,update,references'))
          or (pg_has_role('service_role',role.oid,'MEMBER') and
            (has_column_privilege(role.oid,c.oid,a.attname,'references') or has_column_privilege(role.oid,c.oid,a.attname,'select with grant option,insert with grant option,update with grant option'))))))
    or exists(select 1 from pg_proc p where ((p.pronamespace='public'::regnamespace and p.proname like 'adventure\_%' escape '\') or p.pronamespace='adventure_private'::regnamespace)
      and (p.prosecdef or not exists(select 1 from unnest(coalesce(p.proconfig,array[]::text[])) c where c in ('search_path=""','search_path='))
        or has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute') or not has_function_privilege('service_role',p.oid,'execute')
        or exists(select 1 from pg_roles role where (pg_has_role('anon',role.oid,'MEMBER') or pg_has_role('authenticated',role.oid,'MEMBER'))
          and has_function_privilege(role.oid,p.oid,'execute'))
        or exists(select 1 from pg_roles role where pg_has_role('service_role',role.oid,'MEMBER') and has_function_privilege(role.oid,p.oid,'execute with grant option'))))
    or not has_schema_privilege('service_role','adventure_private','USAGE')
    or exists(select 1 from pg_roles role where
      ((pg_has_role('anon',role.oid,'MEMBER') or pg_has_role('authenticated',role.oid,'MEMBER'))
        and has_schema_privilege(role.oid,'adventure_private','USAGE,CREATE'))
      or (pg_has_role('service_role',role.oid,'MEMBER')
        and has_schema_privilege(role.oid,'adventure_private','CREATE,USAGE WITH GRANT OPTION')))
    or exists(select 1 from pg_type t where t.typnamespace='adventure_private'::regnamespace and t.typtype='c'
      and (not has_type_privilege('service_role',t.oid,'USAGE')
        or exists(select 1 from pg_roles role where
          ((pg_has_role('anon',role.oid,'MEMBER') or pg_has_role('authenticated',role.oid,'MEMBER'))
            and has_type_privilege(role.oid,t.oid,'USAGE'))
          or (pg_has_role('service_role',role.oid,'MEMBER') and has_type_privilege(role.oid,t.oid,'USAGE WITH GRANT OPTION')))))
    or has_schema_privilege('anon','public','create') or has_schema_privilege('authenticated','public','create')
    or exists(select 1 from pg_roles role where (pg_has_role('anon',role.oid,'MEMBER') or pg_has_role('authenticated',role.oid,'MEMBER')
      or pg_has_role('service_role',role.oid,'MEMBER')) and has_schema_privilege(role.oid,'public','create'))
    or not coalesce((select rolbypassrls from pg_roles where rolname='service_role'),false)
    or exists(select 1 from pg_roles role where (pg_has_role('anon',role.oid,'MEMBER') or pg_has_role('authenticated',role.oid,'MEMBER'))
      and (role.rolsuper or role.rolbypassrls or role.rolcreaterole or role.rolcreatedb or role.rolreplication))
    or exists(select 1 from pg_roles role where pg_has_role('service_role',role.oid,'MEMBER')
      and (role.rolsuper or role.rolcreaterole or role.rolcreatedb or role.rolreplication))
    then raise exception 'ADVENTURE_BOUNDARY_UNSAFE_SECURITY'; end if;
end $$;

-- Compare the installed definitions against the P1 schema, not only names.
-- Normalize catalog deparsing; matching is deliberately fail-closed on drift.
do $$
declare previous_path text:=current_setting('search_path');
begin
  perform set_config('search_path','pg_catalog,public',true);
  if exists(select 1 from unnest(array['adventure_accounts','adventure_goals','adventure_tasks','adventure_events','adventure_recurring_tasks']) relation
    where not exists(select 1 from pg_attribute where attrelid=to_regclass('public.'||relation)
      and attname='owner_id' and atttypid='uuid'::regtype and attnotnull and not attisdropped))
    then raise exception 'ADVENTURE_BOUNDARY_OWNER_COLUMNS'; end if;
  if exists(select 1 from (values
      ('adventure_accounts','adventure_accounts_pkey','PRIMARY KEY (owner_id)'),
      ('adventure_tasks','adventure_child_identity','UNIQUE (owner_id, id, recurring_parent_id)'),
      ('adventure_tasks','adventure_child_parent_fk','FOREIGN KEY (owner_id, recurring_parent_id) REFERENCES adventure_recurring_tasks(owner_id, id)'),
      ('adventure_events','adventure_event_child_fk','FOREIGN KEY (owner_id, task_id, recurring_parent_id) REFERENCES adventure_tasks(owner_id, id, recurring_parent_id)'),
      ('adventure_events','adventure_event_parent_fk','FOREIGN KEY (owner_id, recurring_parent_id) REFERENCES adventure_recurring_tasks(owner_id, id)'),
      ('adventure_events','adventure_events_owner_id_fkey','FOREIGN KEY (owner_id) REFERENCES adventure_accounts(owner_id)'),
      ('adventure_events','adventure_events_owner_id_goal_id_fkey','FOREIGN KEY (owner_id, goal_id) REFERENCES adventure_goals(owner_id, id)'),
      ('adventure_events','adventure_events_owner_id_id_key','UNIQUE (owner_id, id)'),
      ('adventure_events','adventure_events_owner_id_invalidated_by_event_id_fkey','FOREIGN KEY (owner_id, invalidated_by_event_id) REFERENCES adventure_events(owner_id, id)'),
      ('adventure_events','adventure_events_owner_id_task_id_fkey','FOREIGN KEY (owner_id, task_id) REFERENCES adventure_tasks(owner_id, id)'),
      ('adventure_events','adventure_events_pkey','PRIMARY KEY (id)'),
      ('adventure_goals','adventure_goals_owner_id_fkey','FOREIGN KEY (owner_id) REFERENCES adventure_accounts(owner_id)'),
      ('adventure_goals','adventure_goals_owner_id_id_key','UNIQUE (owner_id, id)'),
      ('adventure_goals','adventure_goals_pkey','PRIMARY KEY (id)'),
      ('adventure_recurring_tasks','adventure_recurring_tasks_owner_id_fkey','FOREIGN KEY (owner_id) REFERENCES adventure_accounts(owner_id)'),
      ('adventure_recurring_tasks','adventure_recurring_tasks_owner_id_goal_id_fkey','FOREIGN KEY (owner_id, goal_id) REFERENCES adventure_goals(owner_id, id)'),
      ('adventure_recurring_tasks','adventure_recurring_tasks_owner_id_id_key','UNIQUE (owner_id, id)'),
      ('adventure_recurring_tasks','adventure_recurring_tasks_pkey','PRIMARY KEY (id)'),
      ('adventure_tasks','adventure_tasks_owner_id_fkey','FOREIGN KEY (owner_id) REFERENCES adventure_accounts(owner_id)'),
      ('adventure_tasks','adventure_tasks_owner_id_goal_id_fkey','FOREIGN KEY (owner_id, goal_id) REFERENCES adventure_goals(owner_id, id)'),
      ('adventure_tasks','adventure_tasks_owner_id_id_key','UNIQUE (owner_id, id)'),
      ('adventure_tasks','adventure_tasks_pkey','PRIMARY KEY (id)')
    ) expected(relation,name,definition)
    where not exists(select 1 from pg_constraint c
      where c.conrelid=to_regclass('public.'||expected.relation)
        and c.conname=expected.name and c.convalidated
        and pg_get_constraintdef(c.oid)=expected.definition
        and (c.contype<>'f' or (select count(*)=4 and bool_and(t.tgenabled='O') from pg_trigger t where t.tgconstraint=c.oid and t.tgisinternal))))
    then raise exception 'ADVENTURE_BOUNDARY_OWNER_RELATIONS'; end if;
  if exists(select 1 from (values
      ('adventure_accounts_pkey','CREATE UNIQUE INDEX adventure_accounts_pkey ON public.adventure_accounts USING btree (owner_id)'),
      ('adventure_child_identity','CREATE UNIQUE INDEX adventure_child_identity ON public.adventure_tasks USING btree (owner_id, id, recurring_parent_id)'),
      ('adventure_child_parent','CREATE INDEX adventure_child_parent ON public.adventure_tasks USING btree (owner_id, recurring_parent_id)'),
      ('adventure_event_goal','CREATE INDEX adventure_event_goal ON public.adventure_events USING btree (owner_id, goal_id)'),
      ('adventure_event_group','CREATE INDEX adventure_event_group ON public.adventure_events USING btree (owner_id, event_group_id, id)'),
      ('adventure_event_invalidation','CREATE INDEX adventure_event_invalidation ON public.adventure_events USING btree (owner_id, invalidated_by_event_id)'),
      ('adventure_event_kind_time','CREATE INDEX adventure_event_kind_time ON public.adventure_events USING btree (owner_id, kind, occurred_at, id)'),
      ('adventure_event_request','CREATE UNIQUE INDEX adventure_event_request ON public.adventure_events USING btree (owner_id, request_id) WHERE (request_id IS NOT NULL)'),
      ('adventure_event_task','CREATE INDEX adventure_event_task ON public.adventure_events USING btree (owner_id, task_id)'),
      ('adventure_events_owner_id_id_key','CREATE UNIQUE INDEX adventure_events_owner_id_id_key ON public.adventure_events USING btree (owner_id, id)'),
      ('adventure_events_pkey','CREATE UNIQUE INDEX adventure_events_pkey ON public.adventure_events USING btree (id)'),
      ('adventure_goals_owner_id_id_key','CREATE UNIQUE INDEX adventure_goals_owner_id_id_key ON public.adventure_goals USING btree (owner_id, id)'),
      ('adventure_goals_owner_order','CREATE INDEX adventure_goals_owner_order ON public.adventure_goals USING btree (owner_id, kind, status, sort_order, id)'),
      ('adventure_goals_pkey','CREATE UNIQUE INDEX adventure_goals_pkey ON public.adventure_goals USING btree (id)'),
      ('adventure_one_goal_achievement','CREATE UNIQUE INDEX adventure_one_goal_achievement ON public.adventure_events USING btree (owner_id, goal_id) WHERE (kind = ''goal_achieved''::text)'),
      ('adventure_one_inbox','CREATE UNIQUE INDEX adventure_one_inbox ON public.adventure_goals USING btree (owner_id) WHERE (kind = ''inbox''::text)'),
      ('adventure_one_valid_completion','CREATE UNIQUE INDEX adventure_one_valid_completion ON public.adventure_events USING btree (owner_id, task_id) WHERE ((kind = ''task_completed''::text) AND (invalidated_at IS NULL))'),
      ('adventure_recurring_completions','CREATE INDEX adventure_recurring_completions ON public.adventure_events USING btree (owner_id, recurring_parent_id, occurred_on, occurred_at, id) WHERE ((kind = ''task_completed''::text) AND (invalidated_at IS NULL))'),
      ('adventure_recurring_end','CREATE INDEX adventure_recurring_end ON public.adventure_recurring_tasks USING btree (owner_id, ended_on)'),
      ('adventure_recurring_goal','CREATE INDEX adventure_recurring_goal ON public.adventure_recurring_tasks USING btree (owner_id, goal_id, status) WHERE (deleted_at IS NULL)'),
      ('adventure_recurring_start','CREATE INDEX adventure_recurring_start ON public.adventure_recurring_tasks USING btree (owner_id, start_on)'),
      ('adventure_recurring_tasks_owner_id_id_key','CREATE UNIQUE INDEX adventure_recurring_tasks_owner_id_id_key ON public.adventure_recurring_tasks USING btree (owner_id, id)'),
      ('adventure_recurring_tasks_pkey','CREATE UNIQUE INDEX adventure_recurring_tasks_pkey ON public.adventure_recurring_tasks USING btree (id)'),
      ('adventure_reward_journal','CREATE INDEX adventure_reward_journal ON public.adventure_events USING btree (owner_id, applied_revision DESC, id DESC) WHERE ((kind = ANY (ARRAY[''task_completed''::text, ''goal_achieved''::text])) AND (invalidated_at IS NULL))'),
      ('adventure_tasks_completed_list','CREATE INDEX adventure_tasks_completed_list ON public.adventure_tasks USING btree (owner_id, completed_on, planned_on, created_at, id) WHERE ((deleted_at IS NULL) AND (status = ''completed''::text))'),
      ('adventure_tasks_owner_goal','CREATE INDEX adventure_tasks_owner_goal ON public.adventure_tasks USING btree (owner_id, goal_id, status)'),
      ('adventure_tasks_owner_id_id_key','CREATE UNIQUE INDEX adventure_tasks_owner_id_id_key ON public.adventure_tasks USING btree (owner_id, id)'),
      ('adventure_tasks_pkey','CREATE UNIQUE INDEX adventure_tasks_pkey ON public.adventure_tasks USING btree (id)'),
      ('adventure_tasks_planned_list','CREATE INDEX adventure_tasks_planned_list ON public.adventure_tasks USING btree (owner_id, status, planned_on, created_at, id) WHERE (deleted_at IS NULL)')
    ) expected(name,definition)
    where not exists(select 1 from pg_index i where i.indexrelid=to_regclass('public.'||expected.name)
      and i.indisvalid and i.indisready and i.indislive and pg_get_indexdef(i.indexrelid)=expected.definition))
    then raise exception 'ADVENTURE_BOUNDARY_INDEXES'; end if;
  if exists(select 1 from (values
      ('adventure_tasks','adventure_child_immutable','CREATE TRIGGER adventure_child_immutable BEFORE UPDATE ON public.adventure_tasks FOR EACH ROW EXECUTE FUNCTION adventure_recurring_integrity()','O'),
      ('adventure_events','adventure_event_recurring_integrity','CREATE TRIGGER adventure_event_recurring_integrity BEFORE INSERT OR UPDATE ON public.adventure_events FOR EACH ROW EXECUTE FUNCTION adventure_recurring_integrity()','O')
    ) expected(relation,name,definition,enabled)
    where not exists(select 1 from pg_trigger t where t.tgrelid=to_regclass('public.'||expected.relation)
      and t.tgname=expected.name and not t.tgisinternal and t.tgenabled::text=expected.enabled
      and t.tgfoid=to_regprocedure('public.adventure_recurring_integrity()')
      and pg_get_triggerdef(t.oid)=expected.definition))
    -- Fixed P1 history trigger body and attributes, catalog fingerprint (not a security digest).
    or md5(pg_get_functiondef(to_regprocedure('public.adventure_recurring_integrity()'))) is distinct from '8fb090e04114e12bdb9404612a352433'
    or not exists(select 1 from pg_proc where oid=to_regprocedure('public.adventure_recurring_boundary(date,text,bigint)') and provolatile='i' and not prosecdef and md5(prosrc)='aab27eaa04efb6b86feecffe75593e1a')
    or not exists(select 1 from pg_proc where oid=to_regprocedure('public.adventure_recurring_period(date,text,date)') and provolatile='i' and not prosecdef and md5(prosrc)='cf0e33e42ccd8c39aa2fe1520d81f82e')
    then raise exception 'ADVENTURE_BOUNDARY_HISTORY_TRIGGERS'; end if;
  perform set_config('search_path',previous_path,true);
end $$;

notify pgrst,'reload schema';
commit;
