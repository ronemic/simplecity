import assert from "node:assert/strict";
import test from "node:test";
import { extractDecisionOutcome } from "@/lib/outcomes/extractDecisionOutcome";
import type { LlmReadyMeeting } from "@/lib/types";
import { civicCalendarDay, parseMeetingDate } from "@/lib/utils/date";

// GitHub's servers run in UTC and the maintainers' laptops in Pacific time, so
// each case has to give the same answer in both.
function inEachZone(t: { after: (fn: () => void) => void }, check: (zone: string) => void) {
  const original = process.env.TZ;
  t.after(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });
  for (const zone of ["UTC", "America/Los_Angeles", "Asia/Tokyo"]) {
    process.env.TZ = zone;
    check(zone);
  }
}

test("dates in labels do not depend on the machine's time zone", (t) => {
  inEachZone(t, (zone) => {
    assert.equal(parseMeetingDate("CC Minutes 9-8-2026"), "2026-09-08T07:00:00.000Z", zone);
    assert.equal(parseMeetingDate("CC Minutes 11-24-2026 6:00 PM"), "2026-11-25T02:00:00.000Z", zone);
    assert.equal(civicCalendarDay("CC Minutes 9-8-2026"), "2026-09-08", zone);
    // Not dates, although each ends like a time zone offset.
    assert.equal(parseMeetingDate("Work Plan 2026-2027"), null, zone);
    assert.equal(parseMeetingDate("File 12-3-45"), null, zone);
    // Real timestamps still parse.
    assert.equal(parseMeetingDate("2026-07-14T18:00:00-07:00"), "2026-07-15T01:00:00.000Z", zone);
    assert.equal(parseMeetingDate("2026-07-15T01:00:00.000Z"), "2026-07-15T01:00:00.000Z", zone);
  });
});

test("minutes labelled with a hyphenated date give their meeting's results everywhere", (t) => {
  const title = "Adopt the fiscal year 2026-27 appropriations limit";
  const meeting = {
    id: "meeting-1", title: "City Council Regular Meeting", meetingType: "City Council", status: "Past",
    jurisdictionSlug: "guadalupe", platform: "official-site", section: "Archived Meetings",
    dateText: "9/8/2026", timeText: "6:00 PM", rowText: "", sourceUrl: "https://city.example/agenda.pdf",
    items: [{
      externalId: "item-7", fileNumber: null, agendaNumber: "7", itemType: "Regular Business", title,
      action: null, result: null, sourceUrl: "https://city.example/agenda.pdf", rowText: `7. ${title}`
    }],
    documents: [{
      type: "Minutes", label: "CC Minutes 9-8-2026", url: "https://city.example/minutes.pdf",
      extractedText: `MINUTES\nCity Council Regular Meeting\n\n7. ${title}\nMotion by Council Member Furness, seconded by Council Member Ramirez.\nMotion passed 4-0.\n`
    }]
  } as unknown as LlmReadyMeeting;
  const card = { id: "card-1", source_item_id: "item-7", agenda_item: title, source_url: "https://city.example/agenda.pdf" };

  inEachZone(t, (zone) => {
    const outcome = extractDecisionOutcome(card as never, meeting);
    assert.equal(outcome?.kind, "approved", zone);
    assert.equal(outcome?.vote, "4–0", zone);
  });
});
