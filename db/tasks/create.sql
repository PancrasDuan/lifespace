begin;
create schema tasks_v1;
set local search_path = tasks_v1, pg_catalog;

create table task_groups (
  owner_id uuid not null,
  id uuid not null default gen_random_uuid(),
  name text not null,
  name_key text not null,
  color text,
  primary key (owner_id,id),
  unique (owner_id,name_key)
);

create table task_tags (like task_groups including all);

create table tasks (
  owner_id uuid not null,
  id uuid not null default gen_random_uuid(),
  kind text not null,
  title text not null,
  description text not null default '',
  group_id uuid,
  priority smallint not null default 0,
  pinned boolean not null default false,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (owner_id,id),
  foreign key (owner_id,group_id) references task_groups(owner_id,id) on delete set null (group_id)
);
create index tasks_group on tasks(owner_id,group_id) where group_id is not null;
create index tasks_list on tasks(owner_id,status,pinned desc,created_at desc,id) where deleted_at is null;

create table task_tag_links (
  owner_id uuid not null,
  task_id uuid not null,
  tag_id uuid not null,
  primary key (owner_id,task_id,tag_id),
  foreign key (owner_id,task_id) references tasks(owner_id,id),
  foreign key (owner_id,tag_id) references task_tags(owner_id,id) on delete cascade
);
create index task_tag_reverse on task_tag_links(owner_id,tag_id);

create table task_plans (
  owner_id uuid not null,
  id uuid not null default gen_random_uuid(),
  task_id uuid not null,
  effective_from date,
  start_on date,
  start_time time(0),
  month_day text,
  date_purpose text,
  frequency text,
  interval_count integer check (interval_count>0),
  weekdays smallint[],
  repeat_basis text,
  advance_mode text,
  ends_on date,
  completion_mode text not null,
  target_amount numeric(14,2) check (target_amount>0 and target_amount<'Infinity'::numeric),
  unit text,
  primary key (owner_id,id),
  foreign key (owner_id,task_id) references tasks(owner_id,id),
  unique nulls not distinct (owner_id,task_id,effective_from),
  check (month_day is null or (start_on is null and month_day ~ '^[0-9]{2}-[0-9]{2}$')),
  check (start_time is null or start_on is not null)
);

create table task_occurrences (
  owner_id uuid not null,
  id uuid not null default gen_random_uuid(),
  plan_id uuid not null,
  anchor_on date,
  scheduled_on date,
  scheduled_time time(0),
  period_start date,
  period_end date,
  skipped_at timestamptz,
  primary key (owner_id,id),
  foreign key (owner_id,plan_id) references task_plans(owner_id,id),
  unique nulls not distinct (owner_id,plan_id,anchor_on),
  check ((period_start is null)=(period_end is null) and
         (period_start is null or (period_start<period_end and anchor_on is not distinct from period_start))),
  check (scheduled_time is null or scheduled_on is not null)
);

create table task_activities (
  owner_id uuid not null,
  id uuid not null default gen_random_uuid(),
  occurrence_id uuid not null,
  amount numeric(14,2) not null check (amount>0 and amount<'Infinity'::numeric),
  occurred_on date not null,
  occurred_at timestamptz,
  recorded_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (owner_id,id),
  foreign key (owner_id,occurrence_id) references task_occurrences(owner_id,id),
  check (revoked_at is null or revoked_at>=recorded_at)
);
create index task_activity_history on task_activities(owner_id,occurrence_id,occurred_on,recorded_at,id);
create index task_activity_days on task_activities(owner_id,occurred_on) where revoked_at is null;

alter table tasks enable row level security;
alter table task_groups enable row level security;
alter table task_tags enable row level security;
alter table task_tag_links enable row level security;
alter table task_plans enable row level security;
alter table task_occurrences enable row level security;
alter table task_activities enable row level security;

create table task_accounts (
  owner_id uuid primary key,
  revision bigint not null default 0
);
create table task_request_receipts (
  owner_id uuid references task_accounts,
  request_id uuid,
  command_digest text not null,
  result jsonb not null,
  primary key(owner_id,request_id)
);
alter table task_accounts enable row level security;
alter table task_request_receipts enable row level security;
revoke all on schema tasks_v1 from public, anon, authenticated, service_role;
revoke all on all tables in schema tasks_v1 from public, anon, authenticated, service_role;

create function public.tasks_snapshot(p_owner uuid,p_request uuid)
returns jsonb language sql stable security definer set search_path = pg_catalog,tasks_v1,pg_temp as $$
  select jsonb_build_object(
    'version',coalesce((select revision::text from task_accounts where owner_id=p_owner),'0'),
    'planningDate',(statement_timestamp() at time zone 'Asia/Shanghai')::date,
    'receipt',(select jsonb_build_object('digest',command_digest,'result',result)
      from task_request_receipts where owner_id=p_owner and request_id=p_request),
    'groups',array(select to_jsonb(g)-'owner_id' from task_groups g where owner_id=p_owner order by name),
    'tags',array(select to_jsonb(g)-'owner_id' from task_tags g where owner_id=p_owner order by name),
    'tasks',array(select to_jsonb(t)-'owner_id'||jsonb_build_object(
      'tags',array(select tag_id from task_tag_links where owner_id=p_owner and task_id=t.id),
      'plans',array(select to_jsonb(p)-'owner_id'||jsonb_build_object(
        'target_amount',p.target_amount::text,
        'occurrences',array(select to_jsonb(o)-'owner_id'||jsonb_build_object(
          'has_activity',exists(select 1 from task_activities where owner_id=p_owner and occurrence_id=o.id),
          'records',array(select jsonb_build_object('id',a.id,'date',occurred_on,'amount',amount::text,'recorded',recorded_at)
            from task_activities a where owner_id=p_owner and occurrence_id=o.id and revoked_at is null
            order by occurred_on,recorded_at,a.id))
          from task_occurrences o where owner_id=p_owner and plan_id=p.id order by anchor_on))
        from task_plans p where owner_id=p_owner and task_id=t.id order by effective_from nulls last))
      from tasks t where owner_id=p_owner and deleted_at is null order by created_at desc,id))
$$;

create function public.tasks_commit(p_owner uuid,p_request uuid,p_digest text,p_version bigint,p_day date,
                                    p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog,tasks_v1,pg_temp as $$
declare
  rev bigint;
  receipt task_request_receipts;
  tid uuid := p_data->>'taskId';
  oid_ uuid := p_data->>'occurrenceId';
  aid uuid := p_data->>'activityId';
  plan task_plans;
  output jsonb;
  org jsonb;
  gid uuid;
  tag uuid;
  org_id uuid := p_data->>'orgId';
begin
  insert into task_accounts(owner_id) values(p_owner) on conflict do nothing;
  select revision into strict rev from task_accounts where owner_id=p_owner for update;
  select * into receipt from task_request_receipts where owner_id=p_owner and request_id=p_request;
  if found then
    if receipt.command_digest=p_digest then return receipt.result; end if;
    return '{"error":"REQUEST_ID_REUSED"}';
  end if;
  if rev<>p_version then return '{"error":"STALE_VERSION"}'; end if;
  if p_day is not null and p_day<>(clock_timestamp() at time zone 'Asia/Shanghai')::date then
    return '{"error":"DAY_CHANGED"}';
  end if;

  if p_action in ('group','tag') then
    if p_action='group' then
      if p_data->>'operation'='delete' then
        delete from task_groups where owner_id=p_owner and id=org_id;
      else
        insert into task_groups values(p_owner,org_id,p_data->>'name',p_data->>'key',p_data->>'color')
        on conflict(owner_id,id) do update set name=excluded.name,name_key=excluded.name_key,color=excluded.color;
      end if;
    else
      if p_data->>'operation'='delete' then
        delete from task_tags where owner_id=p_owner and id=org_id;
      else
        insert into task_tags values(p_owner,org_id,p_data->>'name',p_data->>'key',p_data->>'color')
        on conflict(owner_id,id) do update set name=excluded.name,name_key=excluded.name_key,color=excluded.color;
      end if;
    end if;
  else
    if p_action='create' then
      insert into tasks(owner_id,id,kind,title) values(p_owner,tid,p_data->>'kind',p_data->>'title');
    else
      perform 1 from tasks where owner_id=p_owner and id=tid and deleted_at is null;
      if not found then raise exception 'missing task'; end if;
    end if;

    if p_action in ('create','edit') then
      org:=p_data->'group';
      if org->>'name' is not null then
        insert into task_groups(owner_id,name,name_key) values(p_owner,org->>'name',org->>'key')
          on conflict(owner_id,name_key) do update set name=task_groups.name returning id into gid;
      end if;
      update tasks set title=p_data->>'title',description=p_data->>'note',group_id=gid,
        priority=(p_data->>'priority')::smallint,pinned=(p_data->>'pinned')::boolean,updated_at=now()
        where owner_id=p_owner and id=tid;
      delete from task_tag_links where owner_id=p_owner and task_id=tid;
      for org in select value from jsonb_array_elements(p_data->'tags') loop
        insert into task_tags(owner_id,name,name_key) values(p_owner,org->>'name',org->>'key')
          on conflict(owner_id,name_key) do update set name=task_tags.name returning id into tag;
        insert into task_tag_links values(p_owner,tid,tag);
      end loop;
    elsif p_action='pin' then
      update tasks set pinned=(p_data->>'pinned')::boolean where owner_id=p_owner and id=tid;
    elsif p_action='delete' then
      update tasks set deleted_at=now() where owner_id=p_owner and id=tid;
    elsif p_action in ('archive','abandon','restore') then
      update tasks set status=p_data->>'status' where owner_id=p_owner and id=tid;
    elsif p_action='revoke' then
      update task_activities a set revoked_at=clock_timestamp()
        from task_occurrences o join task_plans p on p.owner_id=o.owner_id and p.id=o.plan_id
        where a.owner_id=p_owner and a.id=aid and a.revoked_at is null and o.owner_id=p_owner
          and o.id=a.occurrence_id and p.task_id=tid;
      if not found then raise exception 'missing activity'; end if;
    elsif p_action not in ('stop','record','skip','reschedule') then
      raise exception 'unknown action';
    end if;

    if p_action in ('edit','stop') and p_data ? 'removePlan' then
      delete from task_plans where owner_id=p_owner and task_id=tid and id=(p_data->>'removePlan')::uuid;
      if not found then raise exception 'missing plan'; end if;
    end if;
    if p_action in ('create','edit','stop','record','skip','revoke') and p_data ? 'plan' then
      plan := jsonb_populate_record(null::task_plans,p_data->'plan');
      plan.owner_id:=p_owner;
      plan.task_id:=tid;
      insert into task_plans as existing select plan.*
        on conflict(owner_id,id) do update set
          effective_from=excluded.effective_from, start_on=excluded.start_on,start_time=excluded.start_time,
          month_day=excluded.month_day,date_purpose=excluded.date_purpose,frequency=excluded.frequency,
          interval_count=excluded.interval_count,weekdays=excluded.weekdays,repeat_basis=excluded.repeat_basis,
          advance_mode=excluded.advance_mode,ends_on=excluded.ends_on,completion_mode=excluded.completion_mode,
          target_amount=excluded.target_amount,unit=excluded.unit where existing.task_id=tid;
      if not found then raise exception 'plan mismatch'; end if;
    end if;
    if p_action in ('record','skip','reschedule','edit') and oid_ is not null then
      insert into task_occurrences(owner_id,id,plan_id,anchor_on,scheduled_on,scheduled_time,period_start,period_end,skipped_at)
        select p_owner,oid_,id,(p_data->>'anchor')::date,(p_data->>'date')::date,(p_data->>'time')::time,
          (p_data->>'start')::date,(p_data->>'end')::date,case when p_action='skip' then clock_timestamp() end
        from task_plans where owner_id=p_owner and task_id=tid and id=(p_data->>'planId')::uuid
        on conflict(owner_id,plan_id,anchor_on) do update set scheduled_on=excluded.scheduled_on,
          scheduled_time=excluded.scheduled_time,skipped_at=excluded.skipped_at
        returning id into strict oid_;
      if p_action='record' then
        insert into task_activities(owner_id,id,occurrence_id,amount,occurred_on)
          values(p_owner,aid,oid_,(p_data->>'amount')::numeric,(p_data->>'occurredOn')::date);
      end if;
    end if;
  end if;
  update task_accounts set revision=revision+1 where owner_id=p_owner returning revision into rev;
  output:=jsonb_strip_nulls(jsonb_build_object('version',rev::text,'taskId',tid,'activityId',aid,'occurrenceId',oid_));
  insert into task_request_receipts values(p_owner,p_request,p_digest,output);
  return output;
end $$;
revoke all on function public.tasks_snapshot(uuid,uuid),public.tasks_commit(uuid,uuid,text,bigint,date,text,jsonb)
  from public,anon,authenticated;
grant execute on function public.tasks_snapshot(uuid,uuid),public.tasks_commit(uuid,uuid,text,bigint,date,text,jsonb)
  to service_role;
do $$
declare
  role_name text;
begin
  if (select count(*) from pg_tables where schemaname='tasks_v1' and rowsecurity) <> 9 then
    raise exception 'Tasks RLS verification failed';
  end if;
  foreach role_name in array array['anon','authenticated','service_role'] loop
    if has_schema_privilege(role_name,'tasks_v1','usage')
      or has_function_privilege(role_name,'public.tasks_snapshot(uuid,uuid)','execute') <> (role_name='service_role')
      or has_function_privilege(role_name,'public.tasks_commit(uuid,uuid,text,bigint,date,text,jsonb)','execute') <> (role_name='service_role') then
      raise exception 'Tasks access verification failed';
    end if;
  end loop;
end $$;
commit;
