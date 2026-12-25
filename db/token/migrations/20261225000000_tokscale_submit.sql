begin;

create table token_private.tokscale_devices (
  device_id text primary key check (btrim(device_id) <> ''),
  device_name text,
  cli_version text,
  last_submitted_at timestamptz not null,
  last_time_metrics jsonb check (jsonb_typeof(last_time_metrics) = 'object'),
  created_at timestamptz not null default now()
);

create table token_private.tokscale_daily_clients (
  device_id text references token_private.tokscale_devices,
  date date not null check (isfinite(date)),
  client text not null check (btrim(client) <> ''),
  models jsonb not null check (jsonb_typeof(models) = 'array' and jsonb_array_length(models) > 0),
  submitted_at timestamptz not null,
  content_updated_at timestamptz not null,
  primary key (device_id, date, client)
);

create table token_private.tokscale_daily_activity (
  device_id text references token_private.tokscale_devices,
  date date not null check (isfinite(date)),
  active_time_ms bigint check (active_time_ms between 0 and 9007199254740991),
  submitted_at timestamptz not null,
  content_updated_at timestamptz not null,
  primary key (device_id, date)
);

alter table token_private.tokscale_devices enable row level security;
alter table token_private.tokscale_daily_clients enable row level security;
alter table token_private.tokscale_daily_activity enable row level security;
revoke all on token_private.tokscale_devices, token_private.tokscale_daily_clients,
  token_private.tokscale_daily_activity from public, anon, authenticated;

create function public.tokscale_submit_upsert(
  p_device_id text, p_device_name text, p_cli_version text, p_time_metrics jsonb,
  p_clients jsonb, p_activity jsonb
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if jsonb_typeof(p_clients) is distinct from 'array'
    or jsonb_typeof(p_activity) is distinct from 'array' then
    raise exception 'Expected daily arrays' using errcode = '22023';
  end if;

  insert into token_private.tokscale_devices
    (device_id, device_name, cli_version, last_submitted_at, last_time_metrics)
  values (p_device_id, p_device_name, p_cli_version, now(), p_time_metrics)
  on conflict (device_id) do update set
    device_name = excluded.device_name, cli_version = excluded.cli_version,
    last_submitted_at = excluded.last_submitted_at, last_time_metrics = excluded.last_time_metrics;

  insert into token_private.tokscale_daily_clients as daily
    (device_id, date, client, models, submitted_at, content_updated_at)
  select p_device_id, date, client, models, now(), now()
  from jsonb_to_recordset(p_clients) as rows(date date, client text, models jsonb)
  on conflict (device_id, date, client) do update set
    models = excluded.models, submitted_at = excluded.submitted_at,
    content_updated_at = excluded.content_updated_at
  where daily.models is distinct from excluded.models;

  insert into token_private.tokscale_daily_activity as daily
    (device_id, date, active_time_ms, submitted_at, content_updated_at)
  select p_device_id, date, active_time_ms, now(), now()
  from jsonb_to_recordset(p_activity) as rows(date date, active_time_ms bigint)
  on conflict (device_id, date) do update set
    active_time_ms = excluded.active_time_ms, submitted_at = excluded.submitted_at,
    content_updated_at = excluded.content_updated_at
  where daily.active_time_ms is distinct from excluded.active_time_ms;

  return true;
end;
$$;

revoke all on function public.tokscale_submit_upsert(text,text,text,jsonb,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.tokscale_submit_upsert(text,text,text,jsonb,jsonb,jsonb) to service_role;

commit;
