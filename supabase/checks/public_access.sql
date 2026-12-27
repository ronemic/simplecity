-- What a visitor holding the public API key can and cannot reach.
begin;
\ir fixture.sql
insert into public.admins (email) values ('admin@example.test');

do $$
declare
  visitor text;
begin
  foreach visitor in array array['anon', 'authenticated'] loop
    assert has_column_privilege(visitor, 'public.summary_cards', 'agenda_item', 'select'),
      format('%s should read card text', visitor);
    assert not has_column_privilege(visitor, 'public.summary_cards', 'raw_llm_json', 'select'),
      format('%s must not read raw model output', visitor);
    assert not has_column_privilege(visitor, 'public.summary_card_translations', 'raw_llm_json', 'select'),
      format('%s must not read raw translation output', visitor);
    assert not has_column_privilege(visitor, 'public.meetings', 'llm_input_text', 'select'),
      format('%s must not read model input', visitor);
    assert not has_table_privilege(visitor, 'public.security_rate_limits', 'select'),
      format('%s must not read rate limits', visitor);
    assert not has_table_privilege(visitor, 'public.decision_interests', 'select'),
      format('%s must not read who is interested in a decision', visitor);
    assert not has_function_privilege(
      visitor, 'public.consume_security_rate_limit(text, integer, integer, integer)', 'execute'),
      format('%s must not spend rate limits', visitor);
    assert not has_function_privilege(visitor, 'public.reset_security_rate_limit(text)', 'execute'),
      format('%s must not reset rate limits', visitor);
  end loop;
end;
$$;

set local role anon;
do $$
begin
  assert (select array_agg(agenda_item) from public.summary_cards) = array['Published item'],
    'a visitor should see only the published card';
  assert (select count(distinct summary_card_id) from public.card_events) = 1,
    'a visitor should see history only for the published card';
end;
$$;

set local role authenticated;
set local request.jwt.claims = '{"email": "Admin@example.test"}';
do $$
begin
  assert (select count(*) from public.summary_cards) = 2, 'an admin should see hidden cards too';
end;
$$;

rollback;
