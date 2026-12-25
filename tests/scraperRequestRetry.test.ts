import assert from "node:assert/strict";
import test from "node:test";
import type { BrowserContext } from "playwright";
import { discoverPrimeGovAgendaAttachments } from "@/lib/scraper/primegov";
import { discoverAgendaOnlineAttachments, resolveDocumentStreams } from "@/lib/sources/agenda-online";
import type { PrimeGovMeeting } from "@/lib/types";

function meeting(documents: Array<{ type: string; url: string }>, meetingDetailsUrl?: string) {
  return {
    title: "City Council",
    meetingDetailsUrl,
    documents: documents.map((document) => ({ ...document, label: document.type }))
  } as PrimeGovMeeting;
}

/** A browser whose first page load is dropped and whose pages are empty. */
function contextWithOneDroppedLoad() {
  const state = { loads: 0 };
  const empty = { count: async () => 0, waitFor: async () => undefined, first: () => empty };
  const page = {
    goto: async () => {
      state.loads += 1;
      if (state.loads === 1) throw new Error("page.goto: net::ERR_EMPTY_RESPONSE");
      return { ok: () => true, status: () => 200 };
    },
    evaluate: async () => [],
    locator: () => empty,
    waitForTimeout: async () => undefined,
    waitForLoadState: async () => undefined,
    waitForSelector: async () => undefined,
    waitForFunction: async () => undefined,
    close: async () => undefined
  };
  return { state, context: { newPage: async () => page } as unknown as BrowserContext };
}

test("one dropped agenda page load does not end a PrimeGov run", async () => {
  const { state, context } = contextWithOneDroppedLoad();
  await discoverPrimeGovAgendaAttachments(context, meeting([
    { type: "HTML Agenda", url: "https://city.example/Portal/Meeting?meetingTemplateId=2" }
  ]));
  assert.equal(state.loads, 2);
});

test("one dropped agenda page load does not end an Agenda Online run", async () => {
  const { state, context } = contextWithOneDroppedLoad();
  await discoverAgendaOnlineAttachments(
    context,
    meeting([], "https://city.example/AgendaOnline/Meetings/ViewMeeting?id=2"),
    { log: () => undefined }
  );
  assert.equal(state.loads, 2);
});

test("one dropped document lookup does not end an Agenda Online run, and the minutes archive is not asked", async () => {
  const requests: string[] = [];
  const context = {
    request: {
      post: async (url: string) => {
        requests.push(new URL(url).hostname);
        if (requests.length === 1) throw new Error("apiRequestContext.post: socket hang up");
        return { ok: () => true, json: async () => ({ DocumentName: "Agenda.pdf", MeetingId: 2 }) };
      }
    }
  } as unknown as BrowserContext;
  const archived = "https://documents.redwoodcity.org/PublicWeblink/0/doc/528589/Page1.aspx";
  const scraped = meeting([
    { type: "Agenda", url: "https://city.example/AgendaOnline/Documents/Downloadfile/agenda.pdf?documentType=1&meetingId=2" },
    { type: "Minutes", url: archived }
  ]);

  await resolveDocumentStreams(context, [scraped]);

  assert.deepEqual(requests, ["city.example", "city.example"]);
  assert.match(scraped.documents[0].url, /ViewDocument\/Agenda\.pdf/);
  assert.equal(scraped.documents[1].url, archived);
});
