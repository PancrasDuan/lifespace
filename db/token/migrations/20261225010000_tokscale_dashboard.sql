begin;

create function public.tokscale_dashboard_read() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'serverTime', now(),
    'devices', coalesce((select jsonb_agg(d order by last_submitted_at desc) from token_private.tokscale_devices d), '[]'),
    'dailyClients', coalesce((select jsonb_agg(c order by date, device_id, client) from token_private.tokscale_daily_clients c), '[]'),
    'dailyActivity', coalesce((select jsonb_agg(a order by date, device_id) from token_private.tokscale_daily_activity a), '[]')
  )
$$;
revoke all on function public.tokscale_dashboard_read() from public, anon, authenticated;
grant execute on function public.tokscale_dashboard_read() to service_role;

drop function public.token_usage_upload, public.token_usage_heartbeat,
  public.token_registration_start, public.token_registration_inspect,
  public.token_registration_decide, public.token_registration_claim,
  public.token_device_disable, public.token_dashboard_query,
  public.token_dashboard_summary, public.token_devices_query;

drop function token_private.authenticate;

drop table token_private.models, token_private.rollups, token_private.registrations,
  token_private.rate_limits, token_private.devices;

drop function token_private.snapshot, token_private.summary,
  token_private.rate, token_private.canonical, token_private.utf16, token_private.content,
  token_private.sum_metrics, token_private.sum_cost, token_private.money,
  token_private.cost, token_private.metrics, token_private.object,
  token_private.string_length, token_private.require;


commit;
