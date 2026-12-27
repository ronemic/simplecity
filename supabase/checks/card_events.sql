-- Triggers that write the history shown on a card and in followed decisions.
begin;
\ir fixture.sql

-- Everything here shares one transaction time, so events are compared by name.
create function pg_temp.take_events() returns text[] language sql as $$
  with taken as (
    delete from public.card_events
    where summary_card_id = '00000000-0000-4000-8000-00000000000a'
    returning kind, previous_value, new_value
  )
  select array_agg(concat_ws('|', kind, previous_value, new_value) order by kind) from taken;
$$;

do $$
declare
  published constant uuid := '00000000-0000-4000-8000-00000000000a';
  meeting constant uuid := '00000000-0000-4000-8000-000000000001';
  events text[];
begin
  events := pg_temp.take_events();
  assert events = array['outcome_recorded|approved', 'posted|Upcoming vote'],
    format('a new card with a result should log both, got %s', events);

  update public.summary_cards set status = 'Under discussion' where id = published;
  events := pg_temp.take_events();
  assert events is null, format('moving between pending labels is not news, got %s', events);

  update public.summary_cards set status = 'Passed' where id = published;
  events := pg_temp.take_events();
  assert events = array['status_changed|Under discussion|Passed'], format('settled status, got %s', events);

  update public.decision_outcomes
  set kind = 'amended', vote = '4-1', decided_at = '2030-01-16 02:00:00+00'
  where summary_card_id = published;
  events := pg_temp.take_events();
  assert events = array[
    'outcome_changed|approved|amended',
    'outcome_date_changed|2030-01-15T02:00:00Z|2030-01-16T02:00:00Z',
    'outcome_vote_changed|5-0|4-1'
  ], format('corrected result, got %s', events);

  update public.meetings set meeting_datetime = '2030-02-01 02:00:00+00' where id = meeting;
  events := pg_temp.take_events();
  assert events = array['meeting_rescheduled|2030-01-15T02:00:00Z|2030-02-01T02:00:00Z'],
    format('rescheduled meeting, got %s', events);

  update public.meetings set status = 'Cancelled' where id = meeting;
  events := pg_temp.take_events();
  assert events = array['meeting_cancelled|Upcoming|Cancelled'], format('cancelled meeting, got %s', events);

  update public.meetings set status = 'Upcoming' where id = meeting;
  events := pg_temp.take_events();
  assert events = array['meeting_reinstated|Cancelled|Upcoming'], format('reinstated meeting, got %s', events);
end;
$$;

rollback;
