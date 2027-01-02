import assert from "node:assert/strict";
import test from "node:test";
import { withCorrectionLog } from "./support/correctionLog";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getJurisdictionBySlug } from "@/lib/config/jurisdictions";
import {
  adoptLegistarIdentities,
  attachSfgovMinutesToSavedMeetings,
  loadStoredSanFranciscoMeetings
} from "@/lib/db/sanFranciscoMeetings";
import { reconcileDecisionOutcomesForMeeting } from "@/lib/db/upsertDecisionOutcomes";
import { extractDecisionOutcome } from "@/lib/outcomes/extractDecisionOutcome";
import { isCancellationNoticeText } from "@/lib/scraper/prepareLlmInput";
import { scrapeSanFranciscoMeetings } from "@/lib/sources/san-francisco";
import {
  applySfgovMinutesActions,
  enrichSfgovAgendaItems,
  foldRecessedSessions,
  listSfgovMeetingEvents,
  pairSanFranciscoMeetings,
  parseSanFranciscoAgendaItems,
  parseSanFranciscoMinutesActions,
  parseSfgovMeetingDocuments,
  parseSfgovPageProps,
  recessedMeetingDay,
  scrapeMissingSfgovMeetings,
  sfgovEventToMeeting,
  SFGOV_USER_AGENT,
  type SfgovEvent
} from "@/lib/sources/sfgov";
import { agendaItemInputHash, selectAgendaItemsForGeneration, withAgendaItemInputHash } from "@/lib/llm/agendaItemReuse";
import { formatAgendaItemContexts } from "@/lib/scraper/agendaItemContext";
import type { LlmReadyMeeting, PrimeGovMeeting, ScrapePortalResult } from "@/lib/types";
import { resultsComeOnlyFromOwnItem } from "@/lib/utils/sourceItemIdentity";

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
  return { fetchImpl, requests, now: NOW, jurisdiction, monthsBack: 1, monthsForward: 1 };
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

test("an unreadable page's error says what sf.gov sent", async () => {
  const failure = (response: () => Response) => scrapeMissingSfgovMeetings({
    ...fakeSite([], []),
    fetchImpl: (async () => response()) as typeof fetch,
    legistarMeetings: [],
    storedMeetings: []
  }).then(() => assert.fail("expected an error"), (error: Error) => error.message);

  const challenge = await failure(() => new Response(
    "<html><head><title>Checking</title><script>var secretScript = 1;</script></head><body>Verify you are not a robot.</body></html>",
    { status: 202, headers: { "content-type": "text/html", "x-amzn-waf-action": "challenge", "set-cookie": "session=abc" } }
  ));
  assert.match(challenge, /requires bot verification; approved automated access is needed\. Received HTTP 202; content-type: text\/html; x-amzn-waf-action: challenge; \d+ bytes; page text: "Checking Verify you are not a robot\."\.$/);
  assert.doesNotMatch(challenge, /secretScript|session=abc/);

  assert.match(await failure(() => new Response("", { status: 202 })), /Received HTTP 202; .*0 bytes; no page text\.$/);

  const long = await failure(() => new Response(`<p>${"word ".repeat(5000)}</p>`));
  assert.ok(long.length < 600, "a full page must not be copied into the log");

  const cutOff = await failure(() => new Response('<script id="__NEXT_DATA__" type="application/json">{"props":</script>'));
  assert.match(cutOff, /JSON.*Received HTTP 200; .*no page text\.$/);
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
  const { missing: added } = await scrapeMissingSfgovMeetings({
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
  const { missing: added } = await scrapeMissingSfgovMeetings({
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
    scrapeMissingSfgovMeetings: async () => ({ missing: [fromSfgov], savedMeetingMinutes: [] })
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
    scrapeMissingSfgovMeetings: async () => ({ missing: [fromSfgov], savedMeetingMinutes: [] })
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
    scrapeMissingSfgovMeetings: async () => { calls += 1; return { missing: [], savedMeetingMinutes: [] }; }
  };
  const result = await scrapeSanFranciscoMeetings(
    { ...runOptions, loadStoredMeetings: async () => { throw new Error("no database"); } },
    sources
  );
  assert.deepEqual(result.errors, ["San Francisco sf.gov source failed: no database"]);
  await scrapeSanFranciscoMeetings({ ...runOptions, limit: 1 }, sources);
  assert.equal(calls, 0);
});

/** Holds rows in memory and supports just the calls San Francisco's saved meetings need. */
function fakeSupabase(tables: Record<string, Array<Record<string, unknown>>>) {
  const client = {
    from(table: string) {
      const filters: Array<(row: Record<string, unknown>) => boolean> = [];
      const rows = () => tables[table].filter((row) => filters.every((filter) => filter(row)));
      const query = {
        select: () => query,
        order: () => query,
        eq(column: string, value: unknown) { filters.push((row) => row[column] === value); return query; },
        in(column: string, values: unknown[]) { filters.push((row) => values.includes(row[column])); return query; },
        gt(column: string, value: number) { filters.push((row) => Number(row[column]) > value); return query; },
        gte(column: string, value: string) { filters.push((row) => String(row[column]) >= value); return query; },
        then: (resolve: (value: unknown) => unknown) => resolve({ data: rows(), error: null }),
        upsert: async (added: Array<Record<string, unknown>>) => { tables[table].push(...added); return { error: null }; },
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
    documents: [],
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
  assert.deepEqual(await adoptLegistarIdentities(supabase, jurisdiction, [recovered as LlmReadyMeeting]), { meetings: 1, cards: 0 });
  recovered.items = parseSanFranciscoAgendaItems(AGENDA_TEXT, "u", "5").items
    .slice(0, 1).map((item) => ({ ...item, externalId: "legistar-item-1" }));
  assert.deepEqual(await adoptLegistarIdentities(supabase, jurisdiction, [recovered as LlmReadyMeeting]), { meetings: 0, cards: 1 });

  assert.deepEqual(tables.meetings.map((row) => row.external_id), ["legistar:77", "san-francisco:sfgov-meeting:6"]);
  assert.deepEqual(tables.summary_cards.map((row) => row.source_item_id), [
    "legistar-item-1", "sfgov-item-5-261002", "sfgov-item-6-261001"
  ]);
});

test("a card handed over to Legistar is not summarized again for the same item", async () => {
  const sfgov = { ...enrichedMeeting(), extractionNotes: [], llmInputText: AGENDA_TEXT } as unknown as LlmReadyMeeting;
  const [item, other] = parseSanFranciscoAgendaItems(AGENDA_TEXT, "u", "5").items;
  const storedCard = (id: string, source: typeof item, title = source.title) => ({
    id, meeting_id: "m1", jurisdiction_slug: "san-francisco", source_item_id: source.externalId,
    why_it_matters: "Residents are affected.",
    model_input_text: formatAgendaItemContexts([{ ...source, title }]),
    raw_llm_json: withAgendaItemInputHash(null, agendaItemInputHash(sfgov, source)) as unknown
  });
  const tables = {
    documents: [],
    meetings: [{ id: "m1", jurisdiction_slug: "san-francisco", external_id: "legistar:77", meeting_type: "Board of Supervisors", date_text: "12/15/2026", time_text: "2:00 PM" }],
    summary_cards: [storedCard("c1", item), storedCard("c2", other, "A different title for this file")]
  };
  const recovered = {
    ...sfgov,
    ...legistarMeeting("legistar:77", "Board of Supervisors", "12/15/2026", "2:00 PM"),
    items: [item, other].map((entry, index) => ({ ...entry, externalId: `legistar-item-${index + 1}` }))
  } as LlmReadyMeeting;

  await adoptLegistarIdentities(fakeSupabase(tables), jurisdiction, [recovered]);
  const selection = selectAgendaItemsForGeneration(recovered, tables.summary_cards);
  assert.deepEqual(selection.retainedItemIds, ["legistar-item-1"]);
  // Legistar describes this file differently, so its card is written again.
  assert.deepEqual(selection.meeting.items!.map((entry) => entry.externalId), ["legistar-item-2"]);
});

const MINUTES_OVERVIEW = `${AGENDA_OVERVIEW}
  <a href="/documents/901/rls120726_minutes.pdf">Minutes (PDF)</a>
  <a href="/documents/902/item.pdf">Item 1 - 261001 - Settlement</a>`;

function legistarMeetingWithAgenda() {
  const meeting = legistarMeeting("legistar:7", "Rules Committee", "12/7/2026", "10:00 AM");
  meeting.documents = [{ type: "Agenda", label: "Agenda", url: "https://sfgov.legistar.com/View.ashx?M=A&ID=7" }];
  meeting.items = ["261001", "261002", "261003"].map((fileNumber, index) => ({
    externalId: `legistar-item-${index + 1}`,
    fileNumber,
    agendaNumber: null,
    itemType: "Ordinance",
    title: "Ordinance authorizing settlement of the lawsuit filed by Jane Doe against the City",
    action: null,
    result: "Not available",
    sourceUrl: `https://sfgov.legistar.com/LegislationDetail.aspx?ID=${index + 1}`,
    rowText: `${fileNumber} Ordinance authorizing settlement`
  }));
  return meeting;
}

test("a Legistar meeting with an agenda but no minutes gains only sf.gov's minutes", async () => {
  const listed = legistarMeetingWithAgenda();
  const items = structuredClone(listed.items);
  const past = [event(20, "Rules Committee", "2026-12-07", "10:00:00")];
  const result = await scrapeMissingSfgovMeetings({
    ...fakeSite([], past, MINUTES_OVERVIEW),
    legistarMeetings: [listed],
    // Its saved record is the same meeting, not a second one to fill.
    storedMeetings: [{ id: "m7", hasMinutes: false, externalId: "legistar:7", meetingType: "Rules Committee", dateText: "12/7/2026", timeText: "10:00 AM" }]
  });
  assert.deepEqual(result, { missing: [], savedMeetingMinutes: [] });
  assert.equal(listed.externalId, "legistar:7");
  assert.deepEqual(listed.items, items);
  assert.deepEqual(listed.documents.map((document) => [document.type, document.url]), [
    ["Agenda", "https://sfgov.legistar.com/View.ashx?M=A&ID=7"],
    ["Minutes", "https://www.sf.gov/documents/901/rls120726_minutes.pdf"]
  ]);

  const complete = fakeSite([], past, MINUTES_OVERVIEW);
  await scrapeMissingSfgovMeetings({ ...complete, legistarMeetings: [listed], storedMeetings: [] });
  assert.ok(!complete.requests.some((request) => request.path === "/meeting-20"));
});

test("a saved meeting Legistar dropped gains minutes under its own id", async () => {
  const past = [
    event(20, "Rules Committee", "2026-12-07", "10:00:00"),
    event(21, "Land Use and Transportation Committee", "2026-12-07", "13:30:00")
  ];
  const site = fakeSite([], past, MINUTES_OVERVIEW);
  const result = await scrapeMissingSfgovMeetings({
    ...site,
    legistarMeetings: [],
    storedMeetings: [
      { id: "m7", hasMinutes: false, externalId: "legistar:7", meetingType: "Rules Committee", dateText: "12/7/2026", timeText: "10:00 AM" },
      { id: "m8", hasMinutes: true, externalId: "legistar:8", meetingType: "Land Use and Transportation Committee", dateText: "12/7/2026", timeText: "1:30 PM" }
    ]
  });
  assert.deepEqual(result.missing, []);
  assert.deepEqual(
    result.savedMeetingMinutes.map(({ meetingId, meeting }) => [meetingId, meeting.documents.map((document) => document.type)]),
    [["m7", ["Minutes"]]]
  );
  assert.ok(!site.requests.some((request) => request.path === "/meeting-21"));
});

const sfgovMinutes = (extractedText: string) => ({
  type: "Minutes" as const, label: "Minutes", url: "https://www.sf.gov/documents/901/rls120726_minutes.pdf", extractedText
});

test("sf.gov minutes fill Legistar items by file number and keep recorded results", () => {
  const meeting = legistarMeetingWithAgenda();
  Object.assign(meeting.items![1], { action: "TABLED", result: "Pass" });
  meeting.documents.push(sfgovMinutes(MINUTES_TEXT));
  assert.equal(applySfgovMinutesActions(meeting), 1);
  assert.deepEqual(meeting.items!.map((item) => [item.externalId, item.action, item.result]), [
    ["legistar-item-1", "FINALLY PASSED", "Pass"],
    ["legistar-item-2", "TABLED", "Pass"],
    ["legistar-item-3", null, "Not available"]
  ]);
});

const LEGISTAR_MINUTES_URL = "https://sfgov.legistar.com/View.ashx?M=M&ID=7";

// Legistar's row and the minutes for file 261167, December 2, 2026, shortened.
test("minutes fill a hearing whose Legistar result is only the Action details link", () => {
  const meeting = { ...legistarMeetingWithAgenda(), id: "legistar:7", dateText: "12/2/2026" } as LlmReadyMeeting;
  Object.assign(meeting.items![0], { fileNumber: "261167", action: "HEARD AND FILED", result: "Action details" });
  meeting.documents.push({
    ...sfgovMinutes(`261167
Hearing to consider the release of reserved funds to the Department of Elections
Chair Dorsey moved to release reserved funds to the Department of Elections in the amount
of $145,000 and that this Hearing be HEARD AND FILED. The motion carried by the
following vote:`),
    url: LEGISTAR_MINUTES_URL
  });
  applySfgovMinutesActions(meeting);
  const outcome = extractDecisionOutcome({
    id: "card", source_item_id: "legistar-item-1", agenda_item: "Release Elections reserve funds", source_url: null
  } as unknown as Parameters<typeof extractDecisionOutcome>[0], meeting);
  assert.equal(outcome?.headline, "Heard and filed");
});

test("minutes hosted on Legistar fill its unrecorded items by file number only", () => {
  const meeting = { ...legistarMeetingWithAgenda(), id: "legistar:7" } as LlmReadyMeeting;
  Object.assign(meeting.items![1], { action: "TABLED", result: "Pass" });
  meeting.items![2].agendaNumber = "3";
  meeting.documents.push({
    ...sfgovMinutes(`${MINUTES_TEXT}\n3. Settlement of Lawsuit\nMotion approved by the following vote:\nAyes: 3 - Chan`),
    url: LEGISTAR_MINUTES_URL
  });
  assert.equal(applySfgovMinutesActions(meeting), 1);
  assert.deepEqual(meeting.items!.map((item) => [item.action, item.result]), [
    ["FINALLY PASSED", "Pass"], ["TABLED", "Pass"], [null, "Not available"]
  ]);

  const outcome = (index: number) => extractDecisionOutcome({
    id: "card", source_item_id: meeting.items![index].externalId, agenda_item: meeting.items![index].title, source_url: null
  } as unknown as Parameters<typeof extractDecisionOutcome>[0], meeting);
  assert.equal(outcome(0)?.sourceUrl, LEGISTAR_MINUTES_URL);
  assert.equal(outcome(1)?.kind, "continued");
  assert.equal(outcome(2), null);
});

test("minutes attached to an item, or from another city, are not the meeting's own", () => {
  for (const document of [
    { ...sfgovMinutes(MINUTES_TEXT), url: LEGISTAR_MINUTES_URL, isAgendaItemAttachment: true },
    { ...sfgovMinutes(MINUTES_TEXT), url: "https://mountainview.legistar.com/View.ashx?M=M&ID=7" }
  ]) {
    const meeting = legistarMeetingWithAgenda();
    meeting.documents.push(document);
    assert.equal(applySfgovMinutesActions(meeting), 0);
    assert.equal(resultsComeOnlyFromOwnItem(meeting), false);
  }
});

test("an urgency ordinance passed on its only reading has a recorded action", () => {
  assert.deepEqual([...parseSanFranciscoMinutesActions(
    "261175\nUrgency Ordinance approving an extension.\nIMMEDIATELY PASSED ON FIRST READING by the following vote:\nAyes: 11 - Chan"
  )], [["261175", { action: "IMMEDIATELY PASSED ON FIRST READING", result: "Pass" }]]);
});

test("minutes that record another day are not applied", () => {
  const meeting = legistarMeetingWithAgenda();
  meeting.documents.push(sfgovMinutes(`Rules Committee\nMeeting Minutes\nMonday, November 30, 2026\n${MINUTES_TEXT}`));
  assert.equal(applySfgovMinutesActions(meeting), 0);
});

test("a Legistar item never takes another item's result from sf.gov minutes", async () => {
  const meeting = { ...legistarMeetingWithAgenda(), id: "legistar:7" } as LlmReadyMeeting;
  // Agenda number 3 also opens a line of the minutes, above another item's vote.
  meeting.items![2].agendaNumber = "3";
  meeting.documents.push(sfgovMinutes(`${MINUTES_TEXT}\n3. Settlement of Lawsuit\nMotion approved by the following vote:\nAyes: 3 - Chan`));
  applySfgovMinutesActions(meeting);

  const card = (id: string, sourceItemId: string | null) => ({
    id, meeting_id: "m7", is_published: true, created_at: "2026-12-05T00:00:00Z",
    source_item_id: sourceItemId, agenda_item: meeting.items![2].title, source_url: meeting.sourceUrl
  });
  const cards = [card("c1", "legistar-item-1"), card("c3", "legistar-item-3"), card("c4", null)];
  const outcomes = cards.map((row) =>
    extractDecisionOutcome(row as unknown as Parameters<typeof extractDecisionOutcome>[0], meeting)
  );
  assert.equal(outcomes[0]?.matchMethod, "source_item_id");
  assert.equal(outcomes[0]?.sourceUrl, "https://www.sf.gov/documents/901/rls120726_minutes.pdf");
  assert.deepEqual(outcomes.slice(1), [null, null]);

  // Cards without a recorded action are not reported as missing results.
  const report = await reconcileDecisionOutcomesForMeeting(
    withCorrectionLog(fakeSupabase({ summary_cards: cards })), "m7", meeting, jurisdiction, { persist: false }
  );
  assert.deepEqual([report.outcomesFound, report.resultCardsFound, report.complete], [1, 1, true]);
});

test("a hearing filed together with a release of funds has a recorded action", () => {
  assert.deepEqual([...parseSanFranciscoMinutesActions(`261237
Hearing to consider the release of reserved funds.
Chair Dorsey moved to release $2,043,084 of the requested $2,214,592 of reserved funds to
the Police Department and that this Hearing be HEARD AND FILED. The motion carried by
the following vote:`)], [["261237", { action: "HEARD AND FILED", result: "Pass" }]]);
});

test("minutes for a saved meeting add a document and leave its record alone", async () => {
  const raw = legistarMeetingWithAgenda();
  const tables: Record<string, Array<Record<string, unknown>>> = {
    meetings: [{
      id: "m7", jurisdiction_slug: "san-francisco", external_id: "legistar:7", title: "Rules Committee",
      meeting_type: "Rules Committee", date_text: "12/7/2026", time_text: "10:00 AM", status: "Past",
      meeting_datetime: new Date().toISOString(), raw
    }],
    documents: []
  };
  const before = structuredClone(tables.meetings);
  const supabase = fakeSupabase(tables);
  assert.equal((await loadStoredSanFranciscoMeetings(supabase, jurisdiction))[0].hasMinutes, false);

  const found = (text: string) => [{ meetingId: "m7", meeting: { ...raw, documents: [sfgovMinutes(text)] } }];
  // Neither may be saved: the meeting would count as having minutes and never be retried.
  for (const text of ["", `Meeting Minutes\nMonday, November 30, 2026\n${MINUTES_TEXT}`]) {
    assert.deepEqual(await attachSfgovMinutesToSavedMeetings(supabase, jurisdiction, found(text)), []);
  }
  assert.equal(tables.documents.length, 0);

  const [gained] = await attachSfgovMinutesToSavedMeetings(supabase, jurisdiction, found(MINUTES_TEXT));
  assert.equal(gained.id, "m7");
  assert.equal(gained.items![0].action, "FINALLY PASSED");
  assert.deepEqual(tables.meetings, before);
  assert.deepEqual(tables.documents.map((row) => [row.meeting_id, row.type]), [["m7", "Minutes"]]);
  assert.equal((await loadStoredSanFranciscoMeetings(supabase, jurisdiction))[0].hasMinutes, true);
});

const RECESSED_HISTORY = "12/01/2026; PASSED, ON FIRST READING.\n12/08/2026; MEETING RECESSED.\n";
const RECESSED_AGENDA = `BOARD OF SUPERVISORS\nThursday, December 10, 2026 - 3:00 PM\nRecessed Meeting\nAGENDA\n${AGENDA_TEXT}\n${RECESSED_HISTORY}`;
const RECESSED_MINUTES = `Recessed Meeting\nThursday, December 10, 2026 - 3:00 PM\nMEETING MINUTES - DRAFT\n${MINUTES_TEXT}`;
const RECESSED_LABEL = "Minutes of recessed session 12/10/2026 3:00 PM";

function boardMeeting(id: number, day: string, documents: Array<["Agenda" | "Minutes", string | null]>, title = "Full Board Meeting") {
  const meeting = sfgovEventToMeeting(event(id, "Board of Supervisors", day, "15:00:00", { title }), jurisdiction, NOW)!;
  meeting.documents = documents.map(([type, extractedText]) => ({
    type, label: type, url: `https://www.sf.gov/documents/${id}/${type.toLowerCase()}.pdf`, extractedText
  }));
  return meeting;
}

const recessedSession = (minutes = RECESSED_MINUTES) =>
  boardMeeting(60, "2026-12-10", [["Agenda", RECESSED_AGENDA], ["Minutes", minutes]], "Full Board Meeting (Recessed)");

function boardLegistarMeeting() {
  return { ...legistarMeetingWithAgenda(), externalId: "legistar:8", title: "Board of Supervisors", meetingType: "Board of Supervisors", bodyName: "Board of Supervisors", dateText: "12/8/2026", timeText: "2:00 PM" };
}
const storedBoardMeeting = {
  id: "m8", hasMinutes: false, recessedMinutesLabels: [] as string[], externalId: "legistar:8",
  meetingType: "Board of Supervisors", dateText: "12/8/2026", timeText: "2:00 PM"
};

test("only an agenda headed Recessed Meeting resumes another day's meeting", () => {
  assert.equal(recessedMeetingDay(RECESSED_AGENDA), "2026-12-08");
  // The history line follows a file to the next ordinary meeting.
  assert.equal(recessedMeetingDay(`Regular Meeting\n${AGENDA_TEXT}\n${RECESSED_HISTORY}`), null);
  assert.equal(recessedMeetingDay(`Recessed Meeting\n${AGENDA_TEXT}`), null);
  assert.equal(recessedMeetingDay(null), null);
});

test("a recessed session gives its results to the meeting it resumes, dated by the session", () => {
  const legistar = boardLegistarMeeting();
  // Legistar flags the recess as a passed motion; it is not the item's result.
  Object.assign(legistar.items![0], { action: "MEETING RECESSED", result: "Pass" });
  assert.deepEqual(foldRecessedSessions([recessedSession()], [legistar], [], []), []);
  assert.equal(applySfgovMinutesActions(legistar), 2);
  assert.deepEqual(legistar.items!.map((item) => [item.action, item.recordedIn?.dateText]), [
    ["FINALLY PASSED", "12/10/2026 3:00 PM"], ["CONTINUED AS AMENDED", "12/10/2026 3:00 PM"], [null, undefined]
  ]);

  const outcome = (item: number) => extractDecisionOutcome({
    id: "card", source_item_id: legistar.items![item].externalId, agenda_item: legistar.items![item].title, source_url: null
  } as unknown as Parameters<typeof extractDecisionOutcome>[0], legistar as LlmReadyMeeting);
  assert.equal(outcome(0)?.kind, "approved");
  assert.equal(outcome(0)?.decidedAt, "2026-12-10T23:00:00.000Z");
  assert.equal(outcome(0)?.sourceUrl, "https://www.sf.gov/documents/60/minutes.pdf");
  assert.equal(outcome(2), null);
});

test("a session that recessed again leads back to the first meeting", () => {
  const first = boardMeeting(58, "2026-12-08", [["Agenda", `Regular Meeting\n${AGENDA_TEXT}`]]);
  const second = recessedSession();
  const third = boardMeeting(61, "2026-12-11", [["Agenda", `${RECESSED_AGENDA}12/10/2026; MEETING RECESSED.\n`], ["Minutes", ""]]);
  assert.deepEqual(foldRecessedSessions([third, second, first], [], [], []), [first]);
  assert.deepEqual(first.documents.map((document) => document.label), [
    "Agenda", RECESSED_LABEL, "Minutes of recessed session 12/11/2026 3:00 PM"
  ]);
  // Its items come from its own agenda, with results only from the session that recorded them.
  assert.equal(enrichSfgovAgendaItems([first]), 4);
  assert.equal(first.items![0].action, null);
  assert.equal(applySfgovMinutesActions(first), 2);
  assert.equal(first.items![0].recordedIn?.dateText, "12/10/2026 3:00 PM");
});

test("a recessed session is kept or held back when the meeting it resumes is unclear", () => {
  const session = recessedSession();
  const otherDay = { ...storedBoardMeeting, dateText: "12/1/2026" };
  const otherBody = { ...storedBoardMeeting, meetingType: "Rules Committee" };
  assert.deepEqual(foldRecessedSessions([session], [], [otherDay, otherBody], []), [session]);

  const logs: string[] = [];
  const unread = boardMeeting(60, "2026-12-10", [["Agenda", null]], "Full Board Meeting (Recessed)");
  assert.deepEqual(foldRecessedSessions([unread], [], [storedBoardMeeting], [], (line) => logs.push(line)), []);
  assert.match(logs[0], /Held back/);
});

test("a recessed session's minutes must name its own day", () => {
  for (const minutes of [MINUTES_TEXT, RECESSED_MINUTES.replace("Thursday, December 10", "Tuesday, December 8")]) {
    const legistar = boardLegistarMeeting();
    foldRecessedSessions([recessedSession(minutes)], [legistar], [], []);
    assert.equal(applySfgovMinutesActions(legistar), 0);
  }
});

test("a saved meeting gains a recessed session's minutes once, apart from its own", async () => {
  const raw = boardLegistarMeeting();
  const tables: Record<string, Array<Record<string, unknown>>> = {
    meetings: [{
      id: "m8", jurisdiction_slug: "san-francisco", external_id: "legistar:8", title: "Board of Supervisors",
      meeting_type: "Board of Supervisors", date_text: "12/8/2026", time_text: "2:00 PM", status: "Past",
      meeting_datetime: new Date().toISOString(), raw
    }],
    documents: []
  };
  const before = structuredClone(tables.meetings);
  const supabase = fakeSupabase(tables);

  // Its own minutes, found in the same run, share the entry: a meeting is reconciled once per run.
  const own = { ...raw, documents: [sfgovMinutes(`Meeting Minutes\nTuesday, December 8, 2026\n`)] };
  const found = [{ meetingId: "m8", meeting: own }];
  assert.deepEqual(
    foldRecessedSessions([recessedSession()], [], await loadStoredSanFranciscoMeetings(supabase, jurisdiction), found), []
  );
  assert.deepEqual(found.map(({ meeting }) => meeting.documents.map((document) => document.label)), [["Minutes", RECESSED_LABEL]]);

  own.documents.shift();
  const [gained] = await attachSfgovMinutesToSavedMeetings(supabase, jurisdiction, found);
  assert.equal(gained.items![0].recordedIn?.dateText, "12/10/2026 3:00 PM");
  assert.deepEqual(tables.meetings, before);
  assert.deepEqual(tables.documents.map((row) => [row.meeting_id, row.label]), [["m8", RECESSED_LABEL]]);

  const stored = await loadStoredSanFranciscoMeetings(supabase, jurisdiction);
  assert.deepEqual([stored[0].hasMinutes, stored[0].recessedMinutesLabels], [false, [RECESSED_LABEL]]);
  const again: typeof found = [];
  assert.deepEqual(foldRecessedSessions([recessedSession()], [], stored, again), []);
  assert.deepEqual(again, []);
});


test("embedded meeting data accepts normal HTML attribute ordering and quoting", () => {
  const props = { events: [{ id: 12 }], total: 1 };
  const json = JSON.stringify({ props: { pageProps: props } });
  for (const attributes of [
    'type="application/json" id="__NEXT_DATA__"',
    "type='application/json' id='__NEXT_DATA__'",
    'nonce="example" id = "__NEXT_DATA__" type="application/json"'
  ]) {
    assert.deepEqual(parseSfgovPageProps(`<script ${attributes}>${json}</script>`), props);
  }
  assert.throws(() => parseSfgovPageProps(`<script data-id="__NEXT_DATA__">${json}</script>`));
});


test("sf.gov archive pagination retains read meetings when a later page is 404", async () => {
  const listed = event(123, "Rules Committee", "2026-12-14", "10:00:00");
  const requested: string[] = [];
  const result = await listSfgovMeetingEvents({ jurisdiction, now: NOW, fetchImpl: async (input) => {
    const url = new URL(String(input));
    requested.push(url.pathname + url.search);
    if (url.pathname.endsWith("/upcoming")) return new Response(pageHtml({ events: [], total: 0 }));
    if (url.searchParams.get("page") === "1") return new Response(pageHtml({ events: [listed], total: 100 }));
    return new Response("Not found", { status: 404 });
  } });
  assert.deepEqual(result, [listed]);
  assert.equal(requested.length, 3);
});

test("sf.gov missing first pages, access denials and outages remain failures", async () => {
  for (const [status, onFirstPage] of [[404, true], [403, false], [500, false]] as const) {
    await assert.rejects(listSfgovMeetingEvents({ jurisdiction, now: NOW, fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (onFirstPage || url.searchParams.get("page") !== "1") return new Response("Unavailable", { status });
      return new Response(pageHtml({ events: [event(123, "Rules Committee", "2026-12-14", "10:00:00")], total: 100 }));
    } }), new RegExp(`HTTP ${status}`));
  }
});


test("explicit sf.gov bot challenges stop after one request and remain source failures", async () => {
  for (const action of ["challenge", "captcha"]) {
    let requests = 0;
    await assert.rejects(listSfgovMeetingEvents({ jurisdiction, now: NOW, fetchImpl: async () => {
      requests++;
      return new Response("<p>Verify you are not a robot</p>", {
        status: 202, headers: { "x-amzn-waf-action": action }
      });
    } }), /requires bot verification; approved automated access is needed/);
    assert.equal(requests, 1);
  }
});
