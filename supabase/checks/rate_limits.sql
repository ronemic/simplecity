-- The subscribe form calls these through lib/security/rateLimit.ts.
begin;
set local role service_role;

do $$
declare
  test_key constant text := repeat('a', 64);
  result record;
begin
  for attempt in 1..3 loop
    select * into result from public.consume_security_rate_limit(test_key, 3, 60, 120);
    assert result.allowed, format('request %s of 3 should be allowed', attempt);
  end loop;

  select * into result from public.consume_security_rate_limit(test_key, 3, 60, 120);
  assert not result.allowed, 'the request over the limit should be refused';
  assert result.retry_after_seconds = 120, 'a new block should last the whole block time';

  select * into result from public.consume_security_rate_limit(test_key, 3, 60, 120);
  assert not result.allowed, 'a blocked key should stay blocked';
  assert result.retry_after_seconds between 1 and 120, 'a blocked key should be told how long is left';

  update public.security_rate_limits
  set window_started_at = clock_timestamp() - interval '5 minutes',
      blocked_until = clock_timestamp() - interval '1 minute'
  where key_hash = test_key;
  select * into result from public.consume_security_rate_limit(test_key, 3, 60, 120);
  assert result.allowed, 'a request after the block and window end should be allowed';
  assert (select request_count = 1 from public.security_rate_limits where key_hash = test_key),
    'a new window should count from one';

  perform public.reset_security_rate_limit(test_key);
  assert not exists (select 1 from public.security_rate_limits where key_hash = test_key),
    'a reset should forget the key';
end;
$$;

rollback;
