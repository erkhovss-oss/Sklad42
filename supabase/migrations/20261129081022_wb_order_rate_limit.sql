create table public.wb_order_rate_limits (
  client_id text primary key,
  retry_at timestamptz not null
);

alter table public.wb_order_rate_limits enable row level security;
revoke all on public.wb_order_rate_limits from public, anon, authenticated;
grant select, insert, update on public.wb_order_rate_limits to service_role;

create function public.record_wb_order_rate_limit(p_client_id text, p_retry_seconds integer)
returns timestamptz
language sql
set search_path to 'public', 'pg_temp'
as $$
  insert into public.wb_order_rate_limits (client_id, retry_at)
  values (p_client_id, now() + make_interval(secs => greatest(1, p_retry_seconds)))
  on conflict (client_id) do update
    set retry_at = greatest(wb_order_rate_limits.retry_at, excluded.retry_at)
  returning retry_at;
$$;

revoke all on function public.record_wb_order_rate_limit(text, integer) from public, anon, authenticated;
grant execute on function public.record_wb_order_rate_limit(text, integer) to service_role;
