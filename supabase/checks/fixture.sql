-- One meeting with a published card, a hidden card and a recorded result.
-- Every check includes this inside a transaction it rolls back.

do $$
begin
  -- Databases built from bootstrap_county.sql have no jurisdictions table.
  if to_regclass('public.jurisdictions') is not null then
    insert into public.jurisdictions (slug, name, region_slug)
    values ('check-city', 'Check City', 'check');
  end if;
end;
$$;

insert into public.meetings
  (id, external_id, jurisdiction_slug, title, status, meeting_datetime, date_text, time_text, updated_at)
values
  ('00000000-0000-4000-8000-000000000001', 'check-1', 'check-city', 'City Council', 'Upcoming',
   '2030-01-15 02:00:00+00', 'January 14, 2030', '6:00 PM', '2020-01-01 00:00:00+00');

insert into public.summary_cards
  (id, meeting_id, jurisdiction_slug, agenda_item, what_is_happening, status, is_published)
values
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-000000000001', 'check-city',
   'Published item', E'First point.\n\n  Second   point.', 'Upcoming vote', true),
  ('00000000-0000-4000-8000-00000000000b', '00000000-0000-4000-8000-000000000001', 'check-city',
   'Hidden item', 'Only point.', 'Upcoming vote', false);

insert into public.decision_outcomes
  (summary_card_id, meeting_id, jurisdiction_slug, kind, headline, summary, decided_at, vote,
   source_url, source_hash, source_text, matched_item_key, match_method, match_score)
values
  ('00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-000000000001', 'check-city',
   'approved', 'Approved', 'The council approved it.', '2030-01-15 02:00:00+00', '5-0',
   'https://example.test/minutes', 'hash', 'Approved 5-0.', 'item-1', 'title', 1);
