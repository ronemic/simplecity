-- Triggers that keep a card's points, sort date and jurisdiction in step.
begin;
\ir fixture.sql

do $$
declare
  published constant uuid := '00000000-0000-4000-8000-00000000000a';
  meeting constant uuid := '00000000-0000-4000-8000-000000000001';
  card public.summary_cards%rowtype;
begin
  select * into card from public.summary_cards where id = published;
  assert card.what_is_happening_points = array['First point.', 'Second point.'],
    format('text should be split into points, got %s', card.what_is_happening_points);
  assert card.decision_sort_at = '2030-01-15 02:00:00+00', 'a card should sort by its meeting date';

  update public.summary_cards set what_is_happening_points = array[' New   point. ', ''] where id = published;
  select * into card from public.summary_cards where id = published;
  assert card.what_is_happening_points = array['New point.'], 'saved points should be cleaned up';
  assert card.what_is_happening = 'New point.', 'the text should follow the points';

  update public.meetings set meeting_datetime = '2030-02-01 02:00:00+00' where id = meeting;
  assert (select decision_sort_at = '2030-02-01 02:00:00+00' from public.summary_cards where id = published),
    'moving a meeting should move its cards';
  assert (select updated_at = now() from public.meetings where id = meeting),
    'an update should refresh updated_at';

  if to_regclass('public.jurisdictions') is not null then
    assert (select jurisdiction_id is not null from public.summary_cards where id = published),
      'a card should be linked to its jurisdiction';
    begin
      insert into public.meetings (title, jurisdiction_slug) values ('Unknown', 'no-such-city');
      assert false, 'an unknown jurisdiction should be refused';
    exception when raise_exception then null;
    end;
  end if;
end;
$$;

rollback;
