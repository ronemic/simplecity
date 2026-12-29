import assert from "node:assert/strict";
import test from "node:test";
import { getJurisdictionBySlug } from "@/lib/config/jurisdictions";
import {
  classifyEscribeDocument,
  normalizeEscribeMeetingRecords,
  publicCommentEmailFor,
  escribeHtmlAgendaFallback,
  fillHiddenEmails,
  shouldDownloadEscribeAgendaFallback,
  shouldDownloadEscribeDocument,
  type EscribeMeetingRecord
} from "@/lib/sources/escribe";

test("classifies eSCRIBE meeting packages and supplemental documents", () => {
  assert.equal(
    classifyEscribeDocument({ Title: "Agenda Full Package (HTML)", Type: "Agenda", Format: "HTML" }),
    "HTML Agenda"
  );
  assert.equal(
    classifyEscribeDocument({ Title: "Agenda Full Package (PDF)", Type: "Agenda", Format: ".pdf" }),
    "Agenda Packet"
  );
  assert.equal(
    classifyEscribeDocument({ Title: "Agenda (PDF)", Type: "AgendaCover", Format: ".pdf" }),
    "Agenda"
  );
  assert.equal(
    classifyEscribeDocument({ Title: "Public Comments", Type: "AdditionalDocuments", Format: ".pdf" }),
    "Public Comments"
  );
  assert.equal(
    classifyEscribeDocument({ Title: "TRC Meeting Cancellation.pdf", Type: "AdditionalDocuments", Format: ".pdf" }),
    "Notice of Cancellation"
  );
});

test("downloads an official PDF agenda when a meeting has no readable HTML agenda", () => {
  const jurisdiction = getJurisdictionBySlug("santa-maria");
  assert.ok(jurisdiction);
  const portal = jurisdiction.escribeUrl!;
  const [meeting] = normalizeEscribeMeetingRecords([{
    Id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    MeetingType: "City Council Meeting",
    FormattedStart: "Tuesday, November 17, 2026 @ 5:30 PM",
    MeetingLinks: [{ Title: "Agenda - Spanish.pdf", Type: "AdditionalDocuments", Url: "/FileStream.ashx?DocumentId=15337" }],
    section: "Upcoming Meetings"
  }], jurisdiction);
  const agenda = meeting.documents[0];
  assert.equal(shouldDownloadEscribeAgendaFallback(agenda, meeting, portal), true);
  const html = escribeHtmlAgendaFallback(meeting, portal);
  assert.ok(html);
  assert.equal(new URL(html.url).searchParams.get("Agenda"), "Agenda");
  assert.equal(new URL(html.url).searchParams.get("Id"), "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.equal(escribeHtmlAgendaFallback({ ...meeting, status: "Cancelled" }, portal), null);
  assert.equal(shouldDownloadEscribeAgendaFallback({ ...agenda, type: "Public Comments" }, meeting, portal), false);
  assert.equal(shouldDownloadEscribeAgendaFallback({ ...agenda, url: "https://example.com/FileStream.ashx" }, meeting, portal), false);
  assert.equal(shouldDownloadEscribeAgendaFallback(agenda, { ...meeting, status: "Cancelled" }, portal), false);
  assert.equal(shouldDownloadEscribeAgendaFallback(agenda, { ...meeting, htmlAgendaText: `Agenda\nCall to order\n${"Business item ".repeat(50)}` }, portal), false);
});

test("normalizes stable eSCRIBE IDs, official links, and cancellation status", () => {
  const jurisdiction = getJurisdictionBySlug("foster-city");
  assert.ok(jurisdiction);
  const records: EscribeMeetingRecord[] = [{
    Id: "57a5243e-a00a-40db-a118-521d38d0e673",
    MeetingType: "City Council Regular Meeting ",
    DateLong: "August 17, 2026",
    MeetingTime: "6:30 PM",
    LocationName: "FOSTER CITY COUNCIL CHAMBERS",
    Cancelled: false,
    MeetingLinks: [
      {
        Title: "Agenda Full Package (HTML)",
        Type: "Agenda",
        Format: "HTML",
        Url: "/Meeting.aspx?Id=57a5243e-a00a-40db-a118-521d38d0e673&Agenda=Agenda&lang=English"
      },
      {
        Title: "Agenda Full Package (PDF)",
        Type: "Agenda",
        Format: ".pdf",
        Url: "/FileStream.ashx?DocumentId=245"
      }
    ],
    section: "Past Meetings"
  }, {
    Id: "9eab6424-471b-44ee-b616-713463caa520",
    MeetingType: "Traffic Review Committee Regular Meeting",
    FormattedStart: "Thursday, August 27, 2026 @ 1:00 PM",
    Cancelled: true,
    MeetingLinks: [{
      Title: "TRC Meeting Cancellation.pdf",
      Type: "AdditionalDocuments",
      Format: ".pdf",
      Url: "/FileStream.ashx?DocumentId=350"
    }],
    section: "Upcoming Meetings"
  }];

  const meetings = normalizeEscribeMeetingRecords(records, jurisdiction);
  assert.equal(meetings.length, 2);
  const council = meetings.find((meeting) => meeting.meetingType === "City Council Regular Meeting");
  const cancelled = meetings.find((meeting) => meeting.status === "Cancelled");
  assert.equal(
    council?.externalId,
    "foster-city:escribe-meeting:57a5243e-a00a-40db-a118-521d38d0e673"
  );
  assert.equal(council?.platform, "escribe");
  assert.equal(council?.documents[0].type, "HTML Agenda");
  assert.equal(council?.documents[1].type, "Agenda Packet");
  assert.equal(cancelled?.documents[0].type, "Notice of Cancellation");
  assert.match(cancelled?.sourceUrl || "", /Meeting\.aspx\?Id=9eab6424/);
});

test("deduplicates an upcoming meeting over the same past API record", () => {
  const jurisdiction = getJurisdictionBySlug("foster-city");
  assert.ok(jurisdiction);
  const base = {
    Id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    MeetingType: "Planning Commission Regular Meeting",
    FormattedStart: "Thursday, August 20, 2026 @ 7:00 PM",
    MeetingLinks: []
  };

  const meetings = normalizeEscribeMeetingRecords([
    { ...base, section: "Past Meetings" },
    { ...base, section: "Upcoming Meetings" }
  ], jurisdiction);
  assert.equal(meetings.length, 1);
  assert.equal(meetings[0].section, "Upcoming Meetings");
  assert.equal(meetings[0].status, "Upcoming");
});

test("keeps submitted comments linked without downloading their bodies", () => {
  const portalUrl = "https://pub-fostercity.escribemeetings.com/";
  assert.equal(
    shouldDownloadEscribeDocument({
      type: "Public Comments",
      url: `${portalUrl}FileStream.ashx?DocumentId=338`
    }, portalUrl),
    false
  );
  assert.equal(
    shouldDownloadEscribeDocument({
      type: "Agenda",
      url: `${portalUrl}FileStream.ashx?DocumentId=244`
    }, portalUrl),
    true
  );
});

test("gives the city's comment address only where the agenda asks for comments", () => {
  const address = getJurisdictionBySlug("foster-city")?.publicCommentEmail;
  assert.equal(address, "publiccomment@fostercity.org");
  // Sentences from Foster City and Santa Maria agendas; pages use a no-break space.
  const comments =
    "Written public comments for the record may be submitted in advance by 4:00 p.m. the day of the meeting by email to: [email\u00a0protected] and will be made part of the written record.";
  assert.match(fillHiddenEmails(comments, address), /by email to: publiccomment@fostercity\.org and will/);
  for (const other of [
    "contact the City Clerk’s Department at (650) 286-3250 or [email protected] at least 72 hours in advance",
    "Public comments are welcome. Project Planner: Helen Telfer, Senior Planner, (650) \u00ad286-\u00ad3245 or [email protected]",
    "Public comments are welcome.\nFor accommodations contact the Management Analyst at [email protected]"
  ]) {
    const filled = fillHiddenEmails(other, address);
    assert.doesNotMatch(filled, /publiccomment@|protected/);
    assert.match(filled, /the email address listed on the official agenda/);
  }
  // A city whose address is not set keeps a true instruction instead of the placeholder.
  assert.equal(
    fillHiddenEmails("to submit a public comment on any item may do so by emailing [email protected] or mailing"),
    "to submit a public comment on any item may do so by emailing the email address listed on the official agenda or mailing"
  );
});

test("uses the comment address of the body that is meeting", () => {
  const santaMaria = getJurisdictionBySlug("santa-maria")!;
  for (const [title, address] of [
    ["City Council Meeting", "cityclerk@cityofsantamaria.org"],
    ["Special City Council Meeting", "cityclerk@cityofsantamaria.org"],
    ["Planning Commission", "deady@cityofsantamaria.org"],
    ["Recreation and Parks Commission", "RP-Clerk@cityofsantamaria.org"],
    ["Block Grants Advisory Committee", "communityprograms@cityofsantamaria.org"],
    // A body nobody has looked up must not get another body's address.
    ["Library Board of Trustees", undefined]
  ] as const) assert.equal(publicCommentEmailFor(santaMaria, title), address);
  assert.equal(
    publicCommentEmailFor(getJurisdictionBySlug("foster-city")!, "Planning Commission Regular Meeting"),
    "publiccomment@fostercity.org"
  );
});
