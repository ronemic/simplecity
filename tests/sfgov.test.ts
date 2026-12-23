import assert from "node:assert/strict";
import test from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getJurisdictionBySlug } from "@/lib/config/jurisdictions";
import { adoptLegistarIdentities } from "@/lib/db/sanFranciscoMeetings";
import { extractDecisionOutcome } from "@/lib/outcomes/extractDecisionOutcome";
import { isCancellationNoticeText } from "@/lib/scraper/prepareLlmInput";
import { scrapeSanFranciscoMeetings } from "@/lib/sources/san-francisco";
import {
  enrichSfgovAgendaItems,
  pairSanFranciscoMeetings,
  parseSanFranciscoAgendaItems,
  parseSanFranciscoMinutesActions,
  parseSfgovMeetingDocuments,
  parseSfgovPageProps,
  scrapeMissingSfgovMeetings,
  sfgovEventToMeeting,
  SFGOV_USER_AGENT,
  type SfgovEvent
} from "@/lib/sources/sfgov";
import type { LlmReadyMeeting, PrimeGovMeeting, ScrapePortalResult } from "@/lib/types";

const jurisdiction = getJurisdictionBySlug("san-francisco")!;
const NOW = new Date("2026-12-22T20:00:00Z");

function event(id: number, agency: string, day: string, time: string | null, extra: Partial<SfgovEvent> = {}): SfgovEvent {
  return {
    id,
    title: `${agency} Meeting`,
    live: true,
    cancelled: false,
    meta: { slug: `meeting-${id}` },
    date_time: [{ value: { is_all_day: false, start_date: day, start_time: time } }],
    primary_agency: { title: agency },
    ...extra
  };
}

function legistarMeeting(externalId: string, body: string, dateText: string, timeText: string | null): PrimeGovMeeting {
  return {
    ...sfgovEventToMeeting(event(1, "Rules Committee", "2026-12-14", "10:00:00"), jurisdiction, NOW)!,
    externalId,
    title: body,
    meetingType: body,
    bodyName: body,
    dateText,
    timeText,
    documents: []
  };
}

function pageHtml(pageProps: unknown) {
  return `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps } })}</script></html>`;
}

const AGENDA_OVERVIEW = '<p><a href="/documents/900/agenda.pdf">Agenda (PDF)</a></p>';

/** Serves the two event lists and one page per event, recording each request. */
function fakeSite(upcoming: SfgovEvent[], past: SfgovEvent[], overview = AGENDA_OVERVIEW) {
  const requests: Array<{ path: string; userAgent: string | null }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({ path: url.pathname, userAgent: new Headers(init?.headers).get("user-agent") });
    if (url.pathname.endsWith("/upcoming")) return new Response(pageHtml({ events: upcoming, total: upcoming.length }));
    if (url.pathname.endsWith("/past")) return new Response(pageHtml({ events: past, total: past.length }));
    return new Response(pageHtml({ page: { overview } }));
  }) as typeof fetch;
  return { fetchImpl, requests, sleep: async () => undefined, now: NOW, jurisdiction, monthsBack: 1, monthsForward: 1 };
}

test("sf.gov events become meetings only for bodies already covered", () => {
  const rules = sfgovEventToMeeting(event(5, "Rules Committee", "2026-12-14", "10:00:00"), jurisdiction, NOW)!;
  assert.equal(rules.externalId, "san-francisco:sfgov-meeting:5");
  assert.equal(rules.dateText, "12/14/2026");
  assert.equal(rules.timeText, "10:00 AM");
  assert.equal(rules.status, "Past");
  assert.equal(rules.sourceUrl, "https://www.sf.gov/meeting-5");

  for (const agency of ["Assessment Appeals Board", "Sunshine Ordinance Task Force", "Youth Commission Rules Committee"]) {
    assert.equal(sfgovEventToMeeting(event(6, agency, "2026-12-14", "10:00:00"), jurisdiction, NOW), null, agency);
  }
});

test("sf.gov's midnight placeholder is not a start time", () => {
  assert.equal(
    sfgovEventToMeeting(event(5, "Rules Committee", "2026-12-14", "00:00:00"), jurisdiction, NOW)!.timeText,
    null
  );
  assert.equal(
    sfgovEventToMeeting(event(5, "Board of Supervisors", "2026-12-15", "12:30:00"), jurisdiction, NOW)!.timeText,
    "12:30 PM"
  );
});

test("a page without its embedded data is an error, not an empty calendar", () => {
  assert.throws(() => parseSfgovPageProps("<html>maintenance</html>"), /did not contain its meeting data/);
});

test("meeting page links are sorted into agenda, minutes and item attachments", () => {
  const documents = parseSfgovMeetingDocuments(`
    <a href="/documents/1/bag121526_agenda.pdf">Agenda (PDF)</a>
    <a class="x" href="/documents/2/bag121526_minutes.pdf">Meeting (PDF)</a>
    <a href="/documents/3/item.pdf">Item 01 - 261266 - Grant &amp; Budget</a>
    <a href="https://example.com/documents/4/agenda.pdf">Agenda (PDF)</a>
    <a href="/public-comment">Agenda help</a>`);
  assert.deepEqual(documents.map((document) => [document.type === "Agenda" || document.type === "Minutes" ? document.type : "item", document.url]), [
    ["Agenda", "https://www.sf.gov/documents/1/bag121526_agenda.pdf"],
    ["Minutes", "https://www.sf.gov/documents/2/bag121526_minutes.pdf"],
    ["item", "https://www.sf.gov/documents/3/item.pdf"]
  ]);
  assert.equal(documents[2].agendaItemNumber, "1");
  assert.equal(documents[2].label, "Item 01 - 261266 - Grant & Budget");
});

test("meetings pair by body and day, closest time first", () => {
  const slot = (body: string, dateText: string, timeText: string | null) => ({ bodyName: body, meetingType: body, dateText, timeText });
  const moved = slot("Rules Committee", "12/14/2026", "10:00 AM");
  assert.equal(pairSanFranciscoMeetings([moved], [slot("Rules Committee", "12/14/2026", "1:00 PM")]).size, 1);
  assert.equal(pairSanFranciscoMeetings([moved], [slot("Rules Committee", "12/14/2026", null)]).size, 1);
  assert.equal(pairSanFranciscoMeetings([moved], [slot("Rules Committee", "12/15/2026", "10:00 AM")]).size, 0);
  assert.equal(pairSanFranciscoMeetings([moved], [slot("Budget and Finance Committee", "12/14/2026", "10:00 AM")]).size, 0);

  const morning = slot("Board of Supervisors", "12/15/2026", "10:00 AM");
  const afternoon = slot("Board of Supervisors", "12/15/2026", "2:00 PM");
  const known = slot("Board of Supervisors", "12/15/2026", "2:00 PM");
  const pairs = pairSanFranciscoMeetings([morning, afternoon], [known]);
  assert.equal(pairs.get(afternoon), known);
  assert.equal(pairs.has(morning), false);

  const joint = "Joint Special Meeting - Public Safety and Neighborhood Services Committee and Commission on the Environment";
  assert.equal(pairSanFranciscoMeetings(
    [slot("Public Safety and Neighborhood Services Committee", "12/10/2026", "10:00 AM")],
    [slot(joint, "12/10/2026", "10:00 AM")]
  ).size, 1);
});

test("only meetings missing from both Legistar and saved records are added", async () => {
  const site = fakeSite(
    [event(30, "Rules Committee", "2027-01-11", "10:00:00", { cancelled: true })],
    [
      event(10, "Board of Supervisors", "2026-12-08", "14:00:00"),
      event(11, "Rules Committee", "2026-12-14", "10:00:00"),
      event(12, "Budget and Finance Committee", "2026-12-16", "10:00:00"),
      event(13, "Land Use and Transportation Committee", "2026-12-14", "13:30:00", { cancelled: true }),
      event(14, "Assessment Appeals Board", "2026-12-16", "09:30:00")
    ]
  );
  const added = await scrapeMissingSfgovMeetings({
    ...site,
    legistarMeetings: [{ ...legistarMeeting("legistar:1", "Board of Supervisors", "12/8/2026", "2:00 PM"), items: [], status: "Cancelled" }],
    storedMeetings: [
      { externalId: "legistar:2", meetingType: "Rules Committee", dateText: "12/14/2026", timeText: "10:00 AM" },
      // Its own earlier record must not hide the meeting from the next refresh.
      { externalId: "san-francisco:sfgov-meeting:12", meetingType: "Budget and Finance Committee", dateText: "12/16/2026", timeText: "10:00 AM" }
    ]
  });
  assert.deepEqual(added.map((meeting) => [meeting.externalId, meeting.status]), [
    ["san-francisco:sfgov-meeting:12", "Past"],
    ["san-francisco:sfgov-meeting:30", "Cancelled"]
  ]);
  assert.deepEqual(added[0].documents.map((document) => document.type), ["Agenda"]);
  assert.ok(site.requests.every((request) => request.userAgent === SFGOV_USER_AGENT));
});

test("a Legistar meeting without an agenda keeps its identity and gains sf.gov documents", async () => {
  const listed = legistarMeeting("legistar:9", "Rules Committee", "12/14/2026", "10:00 AM");
  const added = await scrapeMissingSfgovMeetings({
    ...fakeSite([], [event(11, "Rules Committee", "2026-12-14", "10:00:00")]),
    legistarMeetings: [listed],
    storedMeetings: []
  });
  assert.deepEqual(added, []);
  assert.equal(listed.externalId, "legistar:9");
  assert.deepEqual(listed.documents.map((document) => document.url), ["https://www.sf.gov/documents/900/agenda.pdf"]);
});

test("a refusal from sf.gov is not retried, an outage is", async () => {
  for (const [status, expected] of [[403, 1], [503, 3]] as const) {
    let calls = 0;
    const site = fakeSite([], []);
    await assert.rejects(scrapeMissingSfgovMeetings({
      ...site,
      fetchImpl: (async () => { calls += 1; return new Response("", { status }); }) as typeof fetch,
      legistarMeetings: [],
      storedMeetings: []
    }), new RegExp(`HTTP ${status}`));
    assert.equal(calls, expected);
  }
});

const AGENDA_TEXT = `
Board of Supervisors Meeting Agenda
CONSENT AGENDA
1.
261001
2.
261002
[Settlement of Lawsuit - Jane Doe -
$400,000]
Sponsor: Chan
Ordinance authorizing settlement of the lawsuit.
Page 2 Printed at 4:51 pm on 12/16/26
City and County of San Francisco
[Street Name Change - Avery Street]
Resolution renaming Avery Street.
ROLL CALL FOR INTRODUCTIONS
3.
Resolution(s), if any, introduced at roll call.
LEGISLATION INTRODUCED AT ROLL CALL
261003
[Biannual Surveillance Report - Library]
Motion approving the report.
LEGISLATION UNDER THE 30-DAY RULE
261004
[Building Code - Inspection Fees]
Ordinance amending the Building Code.
Agenda Item Information
261999 is explained here.
`;

test("agenda items pair queued file numbers with the titles that follow", () => {
  const { items, unreadFileNumbers } = parseSanFranciscoAgendaItems(AGENDA_TEXT, "https://www.sf.gov/meeting-5", "5");
  assert.deepEqual(unreadFileNumbers, []);
  assert.deepEqual(items.map((item) => [item.agendaNumber, item.fileNumber, item.title]), [
    ["1", "261001", "Settlement of Lawsuit - Jane Doe - $400,000"],
    ["2", "261002", "Street Name Change - Avery Street"],
    // Item 3 has no file; its number must not move to the next file.
    [null, "261003", "Biannual Surveillance Report - Library"],
    [null, "261004", "Building Code - Inspection Fees"]
  ]);
  assert.equal(items[0].externalId, "sfgov-item-5-261001");
  assert.equal(items[0].itemType, "Ordinance");
  assert.doesNotMatch(items[0].rowText, /Printed at/);
  assert.match(items[3].rowText, /will not be considered at this meeting/);
  assert.doesNotMatch(items[3].rowText, /261999/);
});

test("a file number without a title is reported", () => {
  assert.deepEqual(parseSanFranciscoAgendaItems("1.\n261001\n", "u", "5").unreadFileNumbers, ["261001"]);
});

const MINUTES_TEXT = `
261001
[Settlement of Lawsuit - Jane Doe - $400,000]
FINALLY PASSED by the following vote:
Ayes: 11 - Chan, Chen
261002
[Street Name Change - Avery Street]
Supervisor Chan moved that this Resolution be AMENDED, AN AMENDMENT OF THE WHOLE. The motion
carried by the following vote:
Supervisor Chen moved that this Resolution be CONTINUED AS AMENDED to January 12, 2027. The
motion carried by the following vote:
261003
[Biannual Surveillance Report - Library]
(This item was not sent as a committee report.)
`;

test("minutes give each file its last recorded action", () => {
  assert.deepEqual([...parseSanFranciscoMinutesActions(MINUTES_TEXT)], [
    ["261001", { action: "FINALLY PASSED", result: "Pass" }],
    ["261002", { action: "CONTINUED AS AMENDED", result: "Pass" }]
  ]);
});

function enrichedMeeting() {
  const meeting = sfgovEventToMeeting(event(5, "Board of Supervisors", "2026-12-15", "14:00:00"), jurisdiction, NOW)!;
  const base = { jurisdictionName: "San Francisco", jurisdictionSlug: "san-francisco", platform: meeting.platform };
  meeting.documents = [
    { ...base, type: "Agenda", label: "Agenda (PDF)", url: "https://www.sf.gov/documents/900/agenda.pdf", extractedText: AGENDA_TEXT },
    { ...base, type: "Minutes", label: "Minutes", url: "https://www.sf.gov/documents/901/minutes.pdf", extractedText: MINUTES_TEXT },
    // The page kept its old numbering; the file number decides.
    { ...base, type: "Attachment", label: "Item 7 - 261002 - Street Name Change", url: "https://www.sf.gov/documents/902/x.pdf", isAgendaItemAttachment: true, agendaItemNumber: "7" }
  ];
  assert.equal(enrichSfgovAgendaItems([meeting]), 4);
  return meeting;
}

test("items carry their minutes action and attachments", () => {
  const meeting = enrichedMeeting();
  assert.equal(meeting.agendaItemInventoryComplete, true);
  assert.equal(meeting.items![0].action, "FINALLY PASSED");
  assert.equal(meeting.items![1].attachments?.[0].agendaItemNumber, "2");
  assert.equal(meeting.items![2].result, null);
});

test("an sf.gov item without a recorded action never borrows a similar item's result", () => {
  const meeting = enrichedMeeting() as LlmReadyMeeting;
  meeting.items![2].title = meeting.items![0].title;
  const outcome = (item: number) => extractDecisionOutcome({
    id: "card",
    source_item_id: meeting.items![item].externalId,
    agenda_item: meeting.items![item].title!,
    source_url: meeting.sourceUrl
  } as Parameters<typeof extractDecisionOutcome>[0], meeting);
  assert.equal(outcome(0)?.matchMethod, "source_item_id");
  assert.equal(outcome(2), null);
});

test("a cancelled meeting mentioned deep in an agenda does not cancel this one", () => {
  assert.equal(isCancellationNoticeText("CANCELLATION NOTICE\nThe regular meeting has been cancelled."), true);
  assert.equal(
    isCancellationNoticeText(`${"Ordinance amending the Planning Code. ".repeat(100)} From the Youth Commission, a cancellation notice.`),
    false
  );
});

function legistarResult(meetings: PrimeGovMeeting[]): ScrapePortalResult {
  return {
    source: "https://sfgov.legistar.com/Calendar.aspx",
    scrapedAt: NOW.toISOString(),
    totalMeetingCount: meetings.length,
    currentAndUpcomingCount: 0,
    archivedCount: meetings.length,
    meetings
  } as ScrapePortalResult;
}

const runOptions = { jurisdiction, portalUrl: jurisdiction.sourceUrl };

test("either San Francisco source can fail without losing the other", async () => {
  const fromLegistar = legistarMeeting("legistar:1", "Rules Committee", "12/7/2026", "10:00 AM");
  const fromSfgov = sfgovEventToMeeting(event(11, "Rules Committee", "2026-12-14", "10:00:00"), jurisdiction, NOW)!;
  const down = async () => { throw new Error("down"); };

  const both = await scrapeSanFranciscoMeetings(runOptions, {
    scrapeLegistarMeetings: async () => legistarResult([fromLegistar]),
    scrapeMissingSfgovMeetings: async () => [fromSfgov]
  });
  assert.deepEqual(both.meetings, [fromLegistar, fromSfgov]);
  assert.deepEqual(both.errors, []);

  const noSfgov = await scrapeSanFranciscoMeetings(runOptions, {
    scrapeLegistarMeetings: async () => legistarResult([fromLegistar]),
    scrapeMissingSfgovMeetings: down
  });
  assert.deepEqual(noSfgov.meetings, [fromLegistar]);
  assert.deepEqual(noSfgov.errors, ["San Francisco sf.gov source failed: down"]);

  const noLegistar = await scrapeSanFranciscoMeetings(runOptions, {
    scrapeLegistarMeetings: down,
    scrapeMissingSfgovMeetings: async () => [fromSfgov]
  });
  assert.deepEqual(noLegistar.meetings, [fromSfgov]);
  assert.deepEqual(noLegistar.errors, ["San Francisco Legistar source failed: down"]);

  await assert.rejects(scrapeSanFranciscoMeetings(runOptions, {
    scrapeLegistarMeetings: down,
    scrapeMissingSfgovMeetings: down
  }), /down/);
});

test("sf.gov is skipped when saved meetings cannot be read or the run is limited", async () => {
  let calls = 0;
  const sources = {
    scrapeLegistarMeetings: async () => legistarResult([]),
    scrapeMissingSfgovMeetings: async () => { calls += 1; return []; }
  };
  const result = await scrapeSanFranciscoMeetings(
    { ...runOptions, loadStoredMeetings: async () => { throw new Error("no database"); } },
    sources
  );
  assert.deepEqual(result.errors, ["San Francisco sf.gov source failed: no database"]);
  await scrapeSanFranciscoMeetings({ ...runOptions, limit: 1 }, sources);
  assert.equal(calls, 0);
});

/** Holds rows in memory and supports just the calls the handover makes. */
function fakeSupabase(tables: Record<string, Array<Record<string, unknown>>>) {
  const client = {
    from(table: string) {
      const filters: Array<(row: Record<string, unknown>) => boolean> = [];
      const rows = () => tables[table].filter((row) => filters.every((filter) => filter(row)));
      const query = {
        select: () => query,
        order: () => query,
        eq(column: string, value: unknown) { filters.push((row) => row[column] === value); return query; },
        like(column: string, pattern: string) {
          filters.push((row) => String(row[column]).startsWith(pattern.replace(/%$/, "")));
          return query;
        },
        range: async (from: number, to: number) => ({ data: rows().slice(from, to + 1).map((row) => ({ ...row })), error: null }),
        update: (values: Record<string, unknown>) => ({
          eq: async (column: string, value: unknown) => {
            for (const row of tables[table]) if (row[column] === value) Object.assign(row, values);
            return { error: null };
          }
        })
      };
      return query;
    }
  };
  return client as unknown as SupabaseClient;
}

test("when Legistar recovers, the saved sf.gov meeting and cards take its ids", async () => {
  const tables = {
    meetings: [
      { id: "m1", jurisdiction_slug: "san-francisco", external_id: "san-francisco:sfgov-meeting:5", meeting_type: "Board of Supervisors", date_text: "12/15/2026", time_text: "2:00 PM" },
      { id: "m2", jurisdiction_slug: "san-francisco", external_id: "san-francisco:sfgov-meeting:6", meeting_type: "Rules Committee", date_text: "12/14/2026", time_text: "10:00 AM" }
    ],
    summary_cards: [
      { id: "c1", meeting_id: "m1", jurisdiction_slug: "san-francisco", source_item_id: "sfgov-item-5-261001" },
      { id: "c2", meeting_id: "m1", jurisdiction_slug: "san-francisco", source_item_id: "sfgov-item-5-261002" },
      { id: "c3", meeting_id: "m2", jurisdiction_slug: "san-francisco", source_item_id: "sfgov-item-6-261001" }
    ]
  };
  const supabase = fakeSupabase(tables);
  const recovered = legistarMeeting("legistar:77", "Board of Supervisors", "12/15/2026", "2:00 PM");

  // Legistar can list the meeting before its items.
  assert.deepEqual(await adoptLegistarIdentities(supabase, jurisdiction, [recovered]), { meetings: 1, cards: 0 });
  recovered.items = parseSanFranciscoAgendaItems(AGENDA_TEXT, "u", "5").items
    .slice(0, 1).map((item) => ({ ...item, externalId: "legistar-item-1" }));
  assert.deepEqual(await adoptLegistarIdentities(supabase, jurisdiction, [recovered]), { meetings: 0, cards: 1 });

  assert.deepEqual(tables.meetings.map((row) => row.external_id), ["legistar:77", "san-francisco:sfgov-meeting:6"]);
  assert.deepEqual(tables.summary_cards.map((row) => row.source_item_id), [
    "legistar-item-1", "sfgov-item-5-261002", "sfgov-item-6-261001"
  ]);
});
