-- #256: ordinary text limits belong to the shared Worker write policy.
-- The five-table fact model, owner constraints, and bounded transport remain.
begin;
lock table public.adventure_accounts,public.adventure_goals,public.adventure_tasks,
 public.adventure_events,public.adventure_recurring_tasks in access exclusive mode;

-- These exact objects are shared by the current fresh-install and upgrade paths.
-- Refuse an unexpected schema rather than discovering/dropping arbitrary checks.
do $$
declare t text;
begin
  foreach t in array array['adventure_goals','adventure_tasks','adventure_recurring_tasks'] loop
    if not exists(select 1 from pg_attribute where attrelid=to_regclass('public.'||t)
      and attname='title' and atttypid='varchar'::regtype and atttypmod=204 and attnotnull and not attisdropped)
      then raise exception 'ADVENTURE_TEXT_WRONG_BASELINE'; end if;
  end loop;
  if to_regprocedure('public.adventure_create_goal(uuid,text,bigint,jsonb)') is null
     or to_regprocedure('public.adventure_planning_command(uuid,text,bigint,jsonb)') is not null
    then raise exception 'ADVENTURE_TEXT_WRONG_BASELINE'; end if;
end $$;

-- Text is already the semantic storage type. Transport and JSON projections
-- retain their byte bounds; do not confuse character limits with those bounds.
alter table public.adventure_goals
  alter column title type text,
  drop constraint adventure_goals_standards_check,
  add constraint adventure_goals_standards_check
    check (jsonb_typeof(standards)='array' and jsonb_array_length(standards)>0),
  drop constraint adventure_goals_category_label_check,
  add constraint adventure_goals_category_label_check check (category_label is null or
    (kind='real' and length(category_label)>0 and category_label=btrim(category_label,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')));

alter table public.adventure_tasks
  alter column title type text,
  drop constraint adventure_tasks_description_check;
alter table public.adventure_recurring_tasks
  alter column title type text,
  drop constraint adventure_recurring_tasks_title_check,
  add constraint adventure_recurring_tasks_title_check check(length(btrim(title))>0),
  drop constraint adventure_recurring_tasks_description_check;

create or replace function public.adventure_task_check(p_owner uuid, p_command jsonb, p_today date)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_type text := p_command->>'type';
  v_keys text[];
  v_task public.adventure_tasks;
  v_goal public.adventure_goals;
  v_done public.adventure_events;
  v_day date;
begin
  if p_owner is null or p_today is null or jsonb_typeof(p_command) is distinct from 'object'
    or pg_column_size(p_command)>32768 then raise exception 'INVALID_COMMAND'; end if;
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
  if v_type='createTask' then
    if jsonb_typeof(p_command->'plannedOn') is distinct from 'string' or p_command->>'plannedOn' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or jsonb_typeof(p_command->'destination') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
    v_day:=(p_command->>'plannedOn')::date;
    if v_day::text<>p_command->>'plannedOn' then raise exception 'INVALID_COMMAND'; end if;
    if v_day<p_today then raise exception 'RESCHEDULE_PAST'; end if;
    if coalesce(p_command->>'destination','')='' then return jsonb_build_object('allowed',true); end if;
    select * into v_goal from public.adventure_goals where owner_id=p_owner and id=(p_command->>'destination')::uuid and kind='real';
    if not found then raise exception 'NOT_FOUND'; end if;
  else
    if v_type='cancelTaskCompletion' then
      if jsonb_typeof(p_command->'completionId') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
      select * into v_done from public.adventure_events where owner_id=p_owner and id=(p_command->>'completionId')::uuid and kind='task_completed';
      if not found then raise exception 'NOT_FOUND'; end if;
      if v_done.invalidated_at is not null then raise exception 'COMPLETION_CHANGED'; end if;
      if v_done.occurred_on<>p_today then raise exception 'DATE_LOCKED'; end if;
      select * into v_task from public.adventure_tasks where kind='once' and owner_id=p_owner and id=v_done.task_id and deleted_at is null;
    else
      if jsonb_typeof(p_command->'id') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
      select * into v_task from public.adventure_tasks where kind='once' and owner_id=p_owner and id=(p_command->>'id')::uuid and deleted_at is null;
    end if;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_task.status='ended' then raise exception 'READ_ONLY'; end if;
    if v_type in ('editTask','completeTask') and v_task.status<>'pending' then raise exception 'TASK_NOT_PENDING'; end if;
    if v_type='editTask' then
      if jsonb_typeof(p_command->'plannedOn') is distinct from 'string' or p_command->>'plannedOn' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'INVALID_COMMAND'; end if;
      v_day:=(p_command->>'plannedOn')::date;
      if v_day::text<>p_command->>'plannedOn' then raise exception 'INVALID_COMMAND'; end if;
      if v_day<p_today and v_day<>v_task.planned_on then raise exception 'RESCHEDULE_PAST'; end if;
      if v_type='editTask' then
        if jsonb_typeof(p_command->'destination') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
        if p_command->>'destination'<>'' then
          select * into v_goal from public.adventure_goals where owner_id=p_owner and id=(p_command->>'destination')::uuid and kind='real';
          if not found then raise exception 'NOT_FOUND'; end if;
          if v_goal.status<>'active' then raise exception 'READ_ONLY'; end if;
        end if;
      end if;
    end if;
    if v_type='deleteTask' then
      if v_task.status<>'pending' then raise exception 'TASK_NOT_PENDING'; end if;
    end if;
    if v_type='cancelTaskCompletion' then
      if v_task.status<>'completed' or v_task.completed_on<>p_today or v_task.completed_at<>v_done.occurred_at then raise exception 'COMPLETION_CHANGED'; end if;
      if exists(select 1 from public.adventure_goals where owner_id=p_owner and id=v_done.goal_id and status<>'active') then raise exception 'READ_ONLY'; end if;
    end if;
    select * into v_goal from public.adventure_goals where owner_id=p_owner and id=v_task.goal_id;
  end if;
  if v_goal.status<>'active' then raise exception 'READ_ONLY'; end if;
  return jsonb_build_object('allowed',true,'taskId',v_task.id,'completionId',v_done.id);
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then raise exception 'INVALID_COMMAND';
end $$;

create or replace function public.adventure_recurring_check(p_owner uuid,p_command jsonb,p_today date)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare typ text:=p_command->>'type'; keys text[]; optional text[]:='{}'; p public.adventure_recurring_tasks; e public.adventure_events; s jsonb; d date; g public.adventure_goals;
begin
 if p_owner is null or p_today is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>32768 then raise exception 'INVALID_COMMAND'; end if;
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
 if typ='cancelRecurringCompletion' then
   if jsonb_typeof(p_command->'completionId') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
   select * into e from public.adventure_events where owner_id=p_owner and id=(p_command->>'completionId')::uuid and kind='task_completed' and recurring_parent_id is not null;
   if not found then raise exception 'NOT_FOUND'; end if;
   select * into p from public.adventure_recurring_tasks where owner_id=p_owner and id=e.recurring_parent_id and deleted_at is null;
 elsif typ<>'createRecurringTask' then
   if jsonb_typeof(p_command->'id') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
   select * into p from public.adventure_recurring_tasks where owner_id=p_owner and id=(p_command->>'id')::uuid and deleted_at is null;
 end if;
 if typ<>'createRecurringTask' then
   if p.id is null then raise exception 'NOT_FOUND'; end if;
   if p.status='ended' or exists(select 1 from public.adventure_goals where owner_id=p_owner and id=p.goal_id and status<>'active') or (e.goal_id is not null and exists(select 1 from public.adventure_goals where owner_id=p_owner and id=e.goal_id and status<>'active')) then raise exception 'READ_ONLY'; end if;
   if typ='cancelRecurringCompletion' then
     if e.invalidated_at is not null then raise exception 'COMPLETION_CHANGED'; end if;
     if e.occurred_on<>p_today then raise exception 'DATE_LOCKED'; end if;
   end if;
   if p.start_on>p_today and typ in ('recordRecurringCompletion','endRecurringTask') then raise exception 'RECURRING_NOT_STARTED'; end if;
   if p.start_on<=p_today and (typ='deleteRecurringTask' or p_command ? 'startOn') then raise exception 'RECURRING_ALREADY_STARTED'; end if;
   s:=public.adventure_recurring_state(p_owner,p.id,p_today);
   if typ='recordRecurringCompletion' and (s->'period'->>'satisfied')::boolean then raise exception 'PERIOD_FULL'; end if;
 end if;
 if p_command ? 'startOn' then
   if (p_command->>'startOn')::date<p_today then raise exception 'RECURRING_START_PAST'; end if;
   -- Reject anchors whose very first complete period cannot be represented.
   perform public.adventure_recurring_period((p_command->>'startOn')::date,coalesce(p.period_type,p_command->>'periodType'),(p_command->>'startOn')::date);
 end if;
 if p_command ? 'destination' then
   if jsonb_typeof(p_command->'destination') is distinct from 'string' then raise exception 'INVALID_COMMAND'; end if;
   if p_command->>'destination'<>'' then
     select * into g from public.adventure_goals where owner_id=p_owner and id=(p_command->>'destination')::uuid and kind='real';
     if not found then raise exception 'NOT_FOUND'; end if;
     if g.status<>'active' then raise exception 'READ_ONLY'; end if;
   end if;
 end if;
 return jsonb_build_object('allowed',true,'parentId',p.id,'childId',e.task_id,'completionId',e.id,'state',s);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then raise exception 'INVALID_COMMAND';
end $$;

create or replace function public.adventure_planning_check(p_owner uuid,p_command jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_type text:=p_command->>'type'; v_goal public.adventure_goals; v_keys text[];
begin
  if p_owner is null or jsonb_typeof(p_command) is distinct from 'object' or pg_column_size(p_command)>32768 or v_type is null then raise exception 'INVALID_COMMAND'; end if;
  if v_type in ('createTask','editTask','completeTask','cancelTaskCompletion','deleteTask') then
    return public.adventure_task_check(p_owner,p_command,(clock_timestamp() at time zone 'Asia/Shanghai')::date);
  end if;
  if v_type='endGoal' then return public.adventure_lifecycle_check(p_owner,p_command,(clock_timestamp() at time zone 'Asia/Shanghai')::date); end if;
  case v_type
    when 'createGoal' then v_keys:=array['type','title','standards'];
    when 'editGoal' then v_keys:=array['type','id','title','standards'];
    when 'achieveGoal' then v_keys:=array['type','id'];
    when 'reorderGoals' then v_keys:=array['type','id','direction'];
    else raise exception 'INVALID_COMMAND';
  end case;
  if not(p_command ?& v_keys) or (p_command-v_keys-CASE v_type
      when 'createGoal' then array['categoryLabel'] when 'editGoal' then array['categoryLabel']
      when 'achieveGoal' then array['coefficient','reflection'] when 'reorderGoals' then array['targetId'] end)<>'{}'::jsonb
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
    select * into v_goal from public.adventure_goals where owner_id=p_owner and id=(p_command->>'id')::uuid and kind='real';
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_goal.status<>'active' then raise exception 'READ_ONLY'; end if;
  end if;
  if v_type='achieveGoal' then
    if (p_command ? 'coefficient' and (jsonb_typeof(p_command->'coefficient') is distinct from 'number' or p_command->>'coefficient' not in ('1','2','3')))
      or (p_command ? 'reflection' and (jsonb_typeof(p_command->'reflection') is distinct from 'string')) then raise exception 'INVALID_COMMAND'; end if;
    if exists(select 1 from public.adventure_recurring_tasks where owner_id=p_owner and goal_id=v_goal.id and status='active' and deleted_at is null) then raise exception 'PENDING_RECURRING_TASKS'; end if;
  if exists(select 1 from public.adventure_tasks where owner_id=p_owner and goal_id=v_goal.id and status='pending' and deleted_at is null) then raise exception 'PENDING_TASKS'; end if;
  elsif v_type='reorderGoals' then
    if jsonb_typeof(p_command->'direction') is distinct from 'string' or p_command->>'direction' not in ('up','down') then raise exception 'INVALID_COMMAND'; end if;
    if p_command ? 'targetId' and (jsonb_typeof(p_command->'targetId') is distinct from 'string' or not exists(
      select 1 from public.adventure_goals where owner_id=p_owner and id=(p_command->>'targetId')::uuid and id<>v_goal.id and kind='real' and status='active')) then raise exception 'INVALID_COMMAND'; end if;
  end if;
  return '{"allowed":true}'::jsonb;
exception when invalid_text_representation then raise exception 'INVALID_COMMAND';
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
      'page',p_page,'pageSize',p_page_size,'totalGoals',0,'goals','[]'::jsonb,'growth',public.adventure_growth(null),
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
    'growth',public.adventure_growth(p_owner),
    'capabilities',jsonb_build_object('createGoal','{"allowed":true}'::jsonb,'createTask','{"allowed":true}'::jsonb,'growth','{"allowed":true}'::jsonb,'progress','{"allowed":true}'::jsonb)) into v_result;
  if octet_length(v_result::text)>1000000 then raise exception 'CAPACITY_REACHED'; end if;
  return v_result;
end $$;

-- Recheck the inherited role boundary and structural guarantees before commit.
-- Function ownership/ACL are unchanged by CREATE OR REPLACE.
do $$
declare t text; f oid; n text;
begin
  foreach t in array array['adventure_goals','adventure_tasks','adventure_recurring_tasks'] loop
    if not exists(select 1 from pg_attribute where attrelid=to_regclass('public.'||t)
      and attname='title' and atttypid='text'::regtype and attnotnull and not attisdropped)
      then raise exception 'ADVENTURE_TEXT_STRUCTURE'; end if;
  end loop;
  foreach n in array array['adventure_goals_standards_check','adventure_goals_category_label_check',
      'adventure_goals_title_check','adventure_tasks_title_check','adventure_recurring_tasks_title_check'] loop
    if not exists(select 1 from pg_constraint where connamespace='public'::regnamespace and conname=n and contype='c' and convalidated)
      then raise exception 'ADVENTURE_TEXT_STRUCTURE'; end if;
  end loop;
  foreach f in array array['public.adventure_task_check(uuid,jsonb,date)'::regprocedure,
      'public.adventure_planning_check(uuid,jsonb)'::regprocedure,'public.adventure_recurring_check(uuid,jsonb,date)'::regprocedure,
      'public.adventure_planning_read(uuid,integer,integer,boolean)'::regprocedure]::oid[] loop
    if not exists(select 1 from pg_proc where oid=f and not prosecdef
      and exists(select 1 from unnest(proconfig) config where config in ('search_path=""','search_path=')))
      or not has_function_privilege('service_role',f,'EXECUTE')
      or exists(select 1 from pg_roles r where (pg_has_role('anon',r.oid,'MEMBER') or pg_has_role('authenticated',r.oid,'MEMBER'))
        and has_function_privilege(r.oid,f,'EXECUTE'))
      then raise exception 'ADVENTURE_TEXT_FUNCTION_BOUNDARY'; end if;
  end loop;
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
  if (select count(*) from pg_namespace where nspname in ('public','adventure_private'))<>2
    or exists(select 1 from pg_namespace n where n.nspname in ('public','adventure_private')
      and (pg_has_role('anon',n.nspowner,'MEMBER') or pg_has_role('authenticated',n.nspowner,'MEMBER')
        or pg_has_role('service_role',n.nspowner,'MEMBER')))
    then raise exception 'ADVENTURE_BOUNDARY_UNSAFE_SCHEMA_OWNER'; end if;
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
