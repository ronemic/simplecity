import assert from "node:assert/strict";
import test from "node:test";
import { getJurisdictionBySlug, getJurisdictionDisplayLabel, isSchoolDistrictJurisdiction } from "@/lib/config/jurisdictions";
import { icBoardItem, icBoardPrintUrl, normalizeIcBoardRows, type IcBoardRow } from "@/lib/sources/ic-board";
import { categoryTagsForMeeting } from "@/lib/llm/topicPolicy";

const district = getJurisdictionBySlug("mvla-school-district")!;
const row: IcBoardRow = {
  url: "https://mvlapub.ic-board.com/public_agendaview.aspx?mtgId=978&CS=No",
  date: "December 14, 2026", time: "7:00 pm", title: "Regular Board Meeting",
  location: "MVLA District Office Board Room, 1299 Bryant Avenue, Mountain View, CA 94040"
};

test("MVLA is a separate school district with school topics and Santa Clara routing", () => {
  assert.equal(district.regionSlug, "santa-clara");
  assert.equal(district.platform, "ic-board");
  assert.equal(isSchoolDistrictJurisdiction(district.slug), true);
  assert.equal(getJurisdictionDisplayLabel(district.slug), "MVLA High School District");
  assert.match(getJurisdictionDisplayLabel(district.slug, "es"), /Distrito/);
  assert.deepEqual(categoryTagsForMeeting({ jurisdictionSlug: district.slug }, ["Parks & Environment"], "Repair classrooms and campus grounds"), ["School Buildings & Grounds"]);
});

test("ic-Board de-duplicates overlapping published/past lists using the official meeting ID", () => {
  const meetings = normalizeIcBoardRows([row, { ...row, url: row.url.replace("&CS=No", "") }], district, Date.parse("2026-12-14T18:00:00Z"));
  assert.equal(meetings.length, 1);
  assert.equal(meetings[0].externalId, "mvla-school-district-ic-board-meeting-978");
  assert.equal(meetings[0].status, "Upcoming");
  assert.equal(meetings[0].sourceUrl, "https://mvlapub.ic-board.com/public_agendaview.aspx?mtgId=978");
  assert.equal(meetings[0].timeText, "7:00 pm");
  assert.equal(meetings[0].location, row.location);
});

test("ic-Board rejects invalid identifiers, dates and links to other hosts", () => {
  assert.deepEqual(normalizeIcBoardRows([
    { ...row, url: row.url.replace("978", "bad") },
    { ...row, date: "not a date" },
    { ...row, url: row.url.replace("mvlapub.ic-board.com", "example.org") }
  ], district), []);
});

test("ic-Board keeps cancelled/past status and never treats an Action item as a recorded vote", () => {
  const meeting = normalizeIcBoardRows([{ ...row, title: "Cancelled Regular Board Meeting" }], district)[0];
  assert.equal(meeting.status, "Cancelled");
  assert.equal(normalizeIcBoardRows([row], district, Date.parse("2026-12-16T00:00:00Z"))[0].status, "Past");
  const item = icBoardItem(meeting, { url: "https://mvlapub.ic-board.com/public_itemview.aspx?ItemId=+X4cQOGtftg=&mtgId=71rUMYYMRqU=", title: "Approve course proposal", number: "13.2", type: "Action" });
  assert.equal(item.result, null);
  assert.equal(item.action, null);
  assert.equal(item.agendaNumber, "13.2");
  assert.match(item.sourceUrl, /ItemId=\+X4c/);
  assert.equal(item.externalId, icBoardItem(meeting, { url: item.sourceUrl, title: "Revised course proposal", number: "13.2", type: "Action" }).externalId);
});

test("detailed print links preserve encrypted identifiers and normalize ASP.NET backslashes", () => {
  assert.equal(
    icBoardPrintUrl("\\com\\agenda_print.aspx?mtgId=978&eMgtId=+abc/def=&view=c", district.sourceUrl),
    "https://mvlapub.ic-board.com/com/agenda_print.aspx?mtgId=978&eMgtId=+abc/def=&view=d"
  );
  assert.match(icBoardPrintUrl("/com/agenda_print.aspx?mtgId=978&eMgtId=a%2Bb", district.sourceUrl), /eMgtId=a%2Bb&view=d$/);
  assert.throws(() => icBoardPrintUrl("https://example.org/com/agenda_print.aspx", district.sourceUrl), /official agenda endpoint/);
  assert.throws(() => icBoardPrintUrl("/some-other-endpoint", district.sourceUrl), /official agenda endpoint/);
});
