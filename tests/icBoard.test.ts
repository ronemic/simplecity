import assert from "node:assert/strict";
import test from "node:test";
import { getJurisdictionBySlug, getJurisdictionDisplayLabel, isSchoolDistrictJurisdiction } from "@/lib/config/jurisdictions";
import { filterResultsCoverageErrors } from "@/lib/pipeline";
import { icBoardAgendaSkippedError, icBoardItem, icBoardMinutesMeeting, icBoardPrintUrl, isPulledIcBoardItemTitle, normalizeIcBoardRows, orderIcBoardItemAttachments, type IcBoardRow } from "@/lib/sources/ic-board";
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

test("items staff pulled from the agenda are recognized", () => {
  assert.equal(isPulledIcBoardItemTitle("PULLED BY STAFF:  Minutes for the Board of Trustees Closed, Special, and Regular Meetings Conducted on November 16, 2026."), true);
  assert.equal(isPulledIcBoardItemTitle("Withdrawn - Amended Agreement, Emit Learning LLC."), true);
  assert.equal(isPulledIcBoardItemTitle("(Pulled) Gifts And Donations"), true);
  assert.equal(isPulledIcBoardItemTitle("Pulled Pork Fundraiser Agreement"), false);
  assert.equal(isPulledIcBoardItemTitle("Minutes for the Board of Trustees Regular Meeting"), false);
});

test("an item's own summary reaches its prompt context", () => {
  const meeting = normalizeIcBoardRows([row], district)[0];
  const item = icBoardItem(meeting, {
    url: "https://mvlapub.ic-board.com/public_itemview.aspx?ItemId=AmdUGYOnok0=&mtgId=71rUMYYMRqU=",
    number: "13.2", title: "2027-28 New Class Proposal - Second Reading", type: "Action",
    summary: "Summary: Cybersecurity, Plant and Soil Science II and French 4H.",
    funding: "Funding: None.", recommendation: "Recommendation:  For approval"
  });
  assert.match(item.rowText, /^13\.2 2027-28 New Class Proposal - Second Reading Action\nSummary: Cybersecurity/);
  assert.match(item.rowText, /Funding: None\./);
  assert.equal(item.recommendedAction, "For approval");
  assert.match(item.legislationText || "", /Recommendation:\s+For approval$/);
});

test("a document attached to several items is listed after each item's own documents", () => {
  const meeting = normalizeIcBoardRows([row], district)[0];
  const item = (number: string, title: string, attachments: Array<[string, string]>) => ({
    ...icBoardItem(meeting, { url: `https://mvlapub.ic-board.com/public_itemview.aspx?ItemId=${number}`, number, title, type: "Action" }),
    attachments: attachments.map(([label, guid]) => ({ type: "Attachment" as const, label, url: `https://mvlapub.ic-board.com/Attachments/${guid}.pdf` }))
  });
  const classes = item("13.2", "New Class Proposal", [["New and Revised Courses for 2027–28 Board Mtg.pdf", "a"], ["French 4H Course Proposal.pdf", "b"]]);
  const finance = item("15.3", "Personal Finance", [["New and Revised Courses for 2027–28  Board Mtg.pdf", "c"], ["Personal Finance  Course Proposal.pdf", "d"]]);
  const single = item("13.4", "Investment Report", [["Cover memo.pdf", "e"], ["Report.pdf", "f"]]);
  orderIcBoardItemAttachments([classes, finance, single]);
  assert.deepEqual(classes.attachments!.map((doc) => doc.label), ["French 4H Course Proposal.pdf", "New and Revised Courses for 2027–28 Board Mtg.pdf"]);
  assert.deepEqual(finance.attachments!.map((doc) => doc.label), ["Personal Finance  Course Proposal.pdf", "New and Revised Courses for 2027–28  Board Mtg.pdf"]);
  assert.deepEqual(single.attachments!.map((doc) => doc.label), ["Cover memo.pdf", "Report.pdf"]);
});

test("minutes attach only to the one meeting their row records", () => {
  const meeting = (id: string, title: string, time = "7:00 pm", date = "August 3, 2026") =>
    normalizeIcBoardRows([{ ...row, url: row.url.replace("978", id), date, time, title }], district)[0];
  const study = meeting("901", "Study Session", "5:00 pm");
  const regular = meeting("902", "Regular Board Meeting");
  const closed = meeting("903", "Special Closed Session Meeting", "6:00 pm");
  const special = meeting("904", "Special Board Meeting", "7:00 pm", "August 20, 2026");
  const specialClosed = meeting("905", "Special Closed Session Meeting", "5:00 pm", "August 20, 2026");
  const all = [regular, closed, study, special, specialClosed];
  const minutes = (rowText: string, date: string) => ({ date, rowText, special: /\bspecial\b/i.test(rowText), url: "https://files.smartsites.parentsquare.com/10942/m.pdf" });

  assert.equal(icBoardMinutesMeeting(all, minutes("Board of Trustees Study Session & Meeting: August 3, 2026", "August 3, 2026")), regular);
  assert.equal(icBoardMinutesMeeting(all, minutes("Board of Trustees Study Session: August 3, 2026", "August 3, 2026")), study);
  assert.equal(icBoardMinutesMeeting(all, minutes("Board of Trustees Special Session August 20, 2026", "August 20, 2026")), special);
  assert.equal(icBoardMinutesMeeting(all, minutes("Board of Trustees Meeting August 17, 2026", "August 17, 2026")), null);
  // Two regular meetings on one day cannot be told apart, so nothing is attached.
  const twin = meeting("906", "Regular Board Meeting", "8:00 pm");
  assert.equal(icBoardMinutesMeeting([regular, twin], minutes("Board of Trustees Meeting: August 3, 2026", "August 3, 2026")), null);
});

test("a skipped agenda still fails a run gated on results coverage", () => {
  const meeting = normalizeIcBoardRows([row], district)[0];
  const error = icBoardAgendaSkippedError(meeting, "the agenda item inventory is missing.");
  assert.deepEqual(filterResultsCoverageErrors([error], { persist: true, summarize: true }), [error]);
});
