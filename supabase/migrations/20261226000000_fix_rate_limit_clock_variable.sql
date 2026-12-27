-- The rate limiter kept the time in a variable named current_time. Inside a query
-- Postgres reads that name as its own time of day, not the variable, so every call
-- failed. Only the variable's name changes here; access to the function is kept.

create or replace function public.consume_security_rate_limit(
  p_key_hash text,
  p_limit integer,
  p_window_seconds integer,
  p_block_seconds integer
)
returns table (allowed boolean, retry_after_seconds integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  checked_at timestamptz := clock_timestamp();
  current_row public.security_rate_limits%rowtype;
  retry_after integer := 0;
begin
  if p_key_hash is null or length(p_key_hash) < 16 then
    raise exception 'A valid rate-limit key is required.';
  end if;
  if p_limit < 1 or p_window_seconds < 1 or p_block_seconds < 1 then
    raise exception 'Rate-limit values must be positive.';
  end if;

  insert into public.security_rate_limits (key_hash, request_count)
  values (p_key_hash, 0)
  on conflict (key_hash) do nothing;

  select * into current_row
  from public.security_rate_limits
  where key_hash = p_key_hash
  for update;

  if current_row.blocked_until is not null and current_row.blocked_until > checked_at then
    retry_after := greatest(1, ceil(extract(epoch from (current_row.blocked_until - checked_at)))::integer);
    return query select false, retry_after;
    return;
  end if;

  if current_row.window_started_at + make_interval(secs => p_window_seconds) <= checked_at then
    update public.security_rate_limits
    set window_started_at = checked_at,
        request_count = 1,
        blocked_until = null,
        updated_at = checked_at
    where key_hash = p_key_hash;
    return query select true, 0;
    return;
  end if;

  if current_row.request_count >= p_limit then
    update public.security_rate_limits
    set blocked_until = checked_at + make_interval(secs => p_block_seconds),
        updated_at = checked_at
    where key_hash = p_key_hash;
    return query select false, p_block_seconds;
    return;
  end if;

  update public.security_rate_limits
  set request_count = request_count + 1,
      blocked_until = null,
      updated_at = checked_at
  where key_hash = p_key_hash;

  return query select true, 0;
end;
$$;
