import assert from "node:assert/strict";
import test from "node:test";
import { withCorrectionLog } from "./support/correctionLog";
import type { SupabaseClient } from "@supabase/supabase-js";
import { extractDecisionOutcome, extractVoteDetail } from "../lib/outcomes/extractDecisionOutcome";
import {
  fallbackDecisionOutcomeSummary,
  reconcileDecisionOutcomesForMeeting
} from "../lib/db/upsertDecisionOutcomes";
import type { LlmReadyMeeting } from "../lib/types";

const ROLL_CALL = "AYES: Arenas, Duong, Lee, Ellenberg, Abe-Koga";

test("item ranges, contract numbers and dates are not vote counts", () => {
  // Santa Clara County, Jun 15 and Jun 16, 2026.
  assert.equal(
    extractVoteDetail(`Item Nos. 10-14, 16-25, 27, and 30 were considered concurrently. 24 RESULT: APPROVED [UNANIMOUS] ${ROLL_CALL}`),
    "Ayes: Arenas, Duong, Lee, Ellenberg, Abe-Koga; Noes: None"
  );
  assert.equal(
    extractVoteDetail("Item Nos. 37-39, 42, 43, 46-51, and 54-61 were considered concurrently. 37 RESULT: APPROVED [UNANIMOUS]"),
    "Unanimous"
  );
  // San Mateo County, Jun 23, 2026; Santa Maria, Nov 17, 2026.
  assert.equal(extractVoteDetail("Motion approved; items 15-18 will be heard at same time"), null);
  assert.equal(extractVoteDetail("Approved Contract No. 23-01 with the consultant"), null);
  // A numeric date in a page header or a minutes title.
  assert.equal(extractVoteDetail("Council Minutes 10-26-2026 motion approved"), null);
  assert.equal(extractVoteDetail("Approved the minutes of 2026-05-28"), null);
  // Menlo Park, May 27, 2026: the saved text reads "4.0-3" for "4-0-3".
  assert.equal(extractVoteDetail("Motion and second to elect the chair, passed 4.0-3"), null);
});

test("a vote is still read when a range, number or date comes first", () => {
  assert.equal(extractVoteDetail("Items 15-18 were heard together. Motion passed 4-1"), "4–1");
  assert.equal(extractVoteDetail("Approved the 8-13-2026 minutes, carried 3-0-1"), "3–0–1");
  assert.equal(extractVoteDetail("Motion to adopt Resolution No. 26-14 passed 3-2"), "3–2");
  // The count directly after an item number is the vote, not a range.
  assert.equal(extractVoteDetail("Motion to approve Item 6, 5-0"), "5–0");
  assert.equal(extractVoteDetail("Approve items 3.1, 3.2 and 3.4 4-0-1"), "4–0–1");
  assert.equal(extractVoteDetail("Motion failed 2-3"), "2–3");
  assert.equal(extractVoteDetail("Ordinance failed, 1-4"), "1–4");
});

test("a stored summary quoting a misread vote is replaced once the vote is read correctly", async () => {
  const cardId = "card-24";
  const meeting = {
    title: "Board of Supervisors - Regular Meeting",
    meetingType: "Regular Meeting",
    jurisdictionSlug: "santa-clara-county",
    dateText: "Jun 15, 2026",
    status: "Past",
    sourceUrl: "https://example.test/agenda",
    documents: [],
    items: [{
      externalId: "item-24",
      fileNumber: null,
      agendaNumber: "24",
      itemType: null,
      title: "Approve the road repair agreement",
      action: null,
      result: `Item Nos. 10-14, 16-25 were considered concurrently. 24 RESULT: APPROVED [UNANIMOUS] ${ROLL_CALL}`,
      sourceUrl: "https://example.test/item-24",
      rowText: "24. Approve the road repair agreement"
    }]
  } as unknown as LlmReadyMeeting;
  const card = {
    id: cardId, source_item_id: "item-24", agenda_item: "Approve the road repair agreement",
    source_url: null, created_at: "2026-06-16T00:00:00Z", is_published: true
  };
  const outcome = extractDecisionOutcome(card, meeting);
  assert.ok(outcome);

  const savedSummary = async (summary: string) => {
    let rows: Array<Record<string, unknown>> = [];
    const supabase = {
      from: (table: string) => ({
        select: () => ({
          eq: async () => ({ data: [card], error: null }),
          in: async () => {
            assert.equal(table, "decision_outcomes");
            return {
              data: [{ summary_card_id: cardId, source_hash: outcome.sourceHash, headline: outcome.headline, vote: "10–14", summary, next_step: null }],
              error: null
            };
          }
        }),
        upsert: () => ({ select: async () => ({ data: [], error: { message: "stop here" } }) })
      })
    } as unknown as SupabaseClient;
    await assert.rejects(reconcileDecisionOutcomesForMeeting(withCorrectionLog(supabase), "meeting-1", meeting, null, {
      onRows: (saved) => { rows = saved; }
    }));
    return rows[0];
  };

  const misread = fallbackDecisionOutcomeSummary(card.agenda_item, outcome.headline, "10–14");
  const corrected = await savedSummary(misread);
  assert.doesNotMatch(String(corrected.summary), /10–14/);
  assert.doesNotMatch(String(corrected.vote), /10–14/);
  // A written explanation of the unchanged result is still kept.
  assert.equal((await savedSummary("The Board approved the road repairs.")).summary, "The Board approved the road repairs.");
});
