import assert from "node:assert/strict";
import test from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getJurisdictionBySlug } from "../lib/config/jurisdictions";
import { reconcileEastPaloAltoMeetingIds } from "../lib/db/eastPaloAltoMeetings";
import { eastPaloAltoMeetingExternalId } from "../lib/sources/east-palo-alto";

type Stored = { id: string; name: string; date: string; cards: number };

/** Records the deletes and renames a run would make to these stored meetings. */
async function reconcile(meetings: Stored[]) {
  const deleted: string[] = [];
  const renamed: Array<[string, string]> = [];
  const cardItems: Record<string, string | null> = {};
  const rows = meetings.map(({ id, name, date, cards }) => ({
    id,
    external_id: eastPaloAltoMeetingExternalId(name, date, "06:00 PM"),
    title: name,
    body: name,
    date_text: date,
    time_text: "06:00 PM",
    created_at: "2026-11-22T00:00:00Z",
    summary_cards: [{ count: cards }],
    decision_outcomes: [{ count: 0 }],
    documents: []
  }));
  const cardsOf = (meetingId: string) => {
    const meeting = rows.find((row) => row.id === meetingId);
    assert.ok(meeting);
    return [
      { id: `${meetingId}-card-1`, source_item_id: `${meeting.external_id}-item-3-1` },
      { id: `${meetingId}-card-2`, source_item_id: `${meeting.external_id}-3-2` },
      { id: `${meetingId}-card-3`, source_item_id: null }
    ];
  };
  const supabase = {
    from: (table: string) => table === "summary_cards" ? {
      select: () => ({ eq: async (_column: string, id: string) => ({ data: cardsOf(id), error: null }) }),
      update: ({ source_item_id }: { source_item_id: string }) => ({
        eq: async (_column: string, id: string) => { cardItems[id] = source_item_id; return { error: null }; }
      })
    } : ({
      select: () => ({ eq: () => ({ order: () => ({ range: async () => ({ data: rows, error: null }) }) }) }),
      delete: () => ({ in: async (_column: string, ids: string[]) => { deleted.push(...ids); return { error: null }; } }),
      update: ({ external_id }: { external_id: string }) => ({
        eq: async (_column: string, id: string) => { renamed.push([id, external_id]); return { error: null }; }
      })
    })
  } as unknown as SupabaseClient;
  const jurisdiction = getJurisdictionBySlug("east-palo-alto");
  assert.ok(jurisdiction);
  return { ...(await reconcileEastPaloAltoMeetingIds(supabase, jurisdiction)), deletedIds: deleted, renamed, cardItems };
}

const plainId = (date: string) => eastPaloAltoMeetingExternalId("City Council", date, "06:00 PM");

test("a meeting stored under the listing's column label gets the id the scraper now uses", async () => {
  // Otherwise the next scrape would store a second copy next to it.
  const result = await reconcile([{ id: "labelled", name: "Name, City Council", date: "Jan 5, 2027", cards: 4 }]);
  assert.deepEqual(result.renamed, [["labelled", plainId("Jan 5, 2027")]]);
  assert.deepEqual(result.deletedIds, []);
  // Its cards follow, so the next run updates them instead of adding a second set.
  assert.deepEqual(result.cardItems, {
    "labelled-card-1": `${plainId("Jan 5, 2027")}-item-3-1`,
    "labelled-card-2": `${plainId("Jan 5, 2027")}-3-2`
  });
});

test("an empty copy of a labelled meeting is merged, and copies that both have cards are left alone", async () => {
  const oneEmpty = await reconcile([
    { id: "labelled", name: "Name, City Council", date: "Dec 8, 2026", cards: 3 },
    { id: "plain", name: "City Council", date: "Dec 8, 2026", cards: 0 }
  ]);
  assert.deepEqual(oneEmpty.deletedIds, ["plain"]);
  assert.deepEqual(oneEmpty.renamed, [["labelled", plainId("Dec 8, 2026")]]);

  const bothFull = await reconcile([
    { id: "labelled", name: "Name, City Council", date: "Dec 1, 2026", cards: 3 },
    { id: "plain", name: "City Council", date: "Dec 1, 2026", cards: 2 }
  ]);
  assert.equal(bothFull.conflicts, 1);
  assert.deepEqual([bothFull.deletedIds, bothFull.renamed, bothFull.cardItems], [[], [], {}]);
});
