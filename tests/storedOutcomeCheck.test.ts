import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { getJurisdictionBySlug } from "@/lib/config/jurisdictions";
import { findStoredOutcomeDifferences, readOnlyClient } from "@/lib/db/storedOutcomeCheck";
import type { LlmReadyMeeting } from "@/lib/types";

type Row = Record<string, unknown>;
const jurisdiction = getJurisdictionBySlug("mountain-view")!;

const TITLES: Record<string, string> = {
  paving: "Adopt the Castro Street paving contract",
  playground: "Award the Rengstorff Park playground contract",
  roof: "Approve the library roof repair agreement",
  fees: "Set the community garden plot fees",
  hidden: "Purchase replacement street sweepers"
};
const OFFICIAL: Array<[id: string, number: string, action: string | null]> = [
  ["paving", "4.1", "APPROVED"], ["playground", "4.2", "CONTINUED"],
  ["roof", "4.3", "APPROVED"], ["fees", "4.4", null], ["hidden", "4.5", "APPROVED"]
];
const meeting = {
  id: "meeting-1", title: "City Council", meetingType: "City Council", status: "Past",
  jurisdictionSlug: "mountain-view", platform: "legistar", section: "Past Meetings",
  dateText: "July 14, 2026", timeText: "7:00 PM", rowText: "", documents: [],
  sourceUrl: "https://example.com/meeting", meetingDetailsUrl: "https://example.com/meeting",
  items: OFFICIAL.map(([id, agendaNumber, action]) => ({
    externalId: id, fileNumber: null, agendaNumber, itemType: "Contract", title: TITLES[id],
    action, result: action ? "Pass" : null, sourceUrl: `https://example.com/${id}`, rowText: `${agendaNumber} ${TITLES[id]}`
  }))
} as unknown as LlmReadyMeeting;

function fakeDatabase(outcomes: Row[]) {
  const methods: string[] = [];
  const cards: Row[] = Object.keys(TITLES).map((id) => ({
    id, source_item_id: id, agenda_item: TITLES[id], source_url: "https://example.com/agenda.pdf",
    created_at: "2026-07-01T00:00:00Z", is_published: id !== "hidden"
  }));
  const client = createClient("http://database.invalid", "test", {
    global: {
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        methods.push(init?.method || "GET");
        const url = new URL(String(input));
        const table = url.pathname.split("/").pop();
        const publishedOnly = url.searchParams.get("is_published") === "eq.true";
        return Response.json(table === "summary_cards"
          ? cards.filter((card) => !publishedOnly || card.is_published)
          : outcomes);
      }) as typeof fetch
    }
  });
  return { client, methods };
}

function stored(id: string, overrides: Row = {}): Row {
  return {
    summary_card_id: id, kind: "approved", headline: "Approved", vote: null,
    decided_at: "2026-07-15T02:00:00+00:00", source_text: "APPROVED | Pass",
    match_method: "source_item_id", match_score: 1, ...overrides
  };
}

test("lists only results whose recorded facts differ, without writing", async () => {
  const { client, methods } = fakeDatabase([
    stored("paving"),
    stored("playground"),
    stored("fees"),
    stored("hidden", { kind: "rejected", headline: "Denied" })
  ]);
  const differences = await findStoredOutcomeDifferences(client as never, meeting, jurisdiction);

  // "paving" matches the record, and nobody can see the unpublished card.
  assert.deepEqual(
    differences.map(({ cardId, type }) => [cardId, type]),
    [["playground", "result"], ["roof", "missing"], ["fees", "unsupported"]]
  );
  assert.equal(differences[0].stored?.kind, "approved");
  assert.equal(differences[0].official?.kind, "continued");
  assert.equal(differences[1].stored, null);
  assert.equal(differences[2].official, null);
  assert.ok(methods.length > 0);
  assert.deepEqual([...new Set(methods)], ["GET"]);
});

test("the same decision with another date is a detail, not a different result", async () => {
  const { client } = fakeDatabase([
    stored("paving", { decided_at: "2026-07-08T02:00:00+00:00" }),
    stored("playground", { kind: "continued", headline: "Continued" }),
    stored("roof")
  ]);
  const differences = await findStoredOutcomeDifferences(client as never, meeting, jurisdiction);
  assert.deepEqual(differences.map(({ cardId, type }) => [cardId, type]), [["paving", "details"]]);
});

test("the check's database client refuses every kind of write", () => {
  const { client, methods } = fakeDatabase([]);
  const db = readOnlyClient(client as never);
  for (const write of ["insert", "update", "upsert", "delete"] as const) {
    assert.throws(() => (db.from("decision_outcomes")[write] as (value: unknown) => unknown)({}), /read-only/);
  }
  assert.throws(() => db.rpc("anything"));
  assert.deepEqual(methods, []);
});
