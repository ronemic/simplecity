import assert from "node:assert/strict";
import test from "node:test";
import { syncCardStatusesWithOutcomes, type OutcomeForStatusSync } from "@/lib/db/cardStatusSync";
import { summaryCardTranslationFingerprint } from "@/lib/db/translationFingerprint";
import { applyOfficialStatusPolicy } from "@/lib/llm/officialStatusPolicy";
import { cardStatusForOutcome } from "@/lib/outcomes/cardStatusFromOutcome";
import type { LlmReadyMeeting, SimpleCitySummary } from "@/lib/types";

const outcome = (overrides: Partial<OutcomeForStatusSync> = {}): OutcomeForStatusSync => ({
  summary_card_id: "card-1",
  kind: "approved",
  headline: "Approved",
  source_text: "APPROVED | Pass",
  match_method: "source_item_id",
  match_score: 1,
  ...overrides
});

test("only clear final results change a card's status", () => {
  const next = (status: string, overrides: Partial<OutcomeForStatusSync>) =>
    cardStatusForOutcome(status, outcome(overrides));

  assert.equal(next("Upcoming vote", {}), "Passed");
  assert.equal(next("Under discussion", { kind: "amended", headline: "Approved with amendments unanimously" }), "Passed");
  assert.equal(next("Upcoming vote", { kind: "continued", headline: "Continued to July 28", source_text: "Continued to July 28" }), "Tabled");
  assert.equal(next("Passed", { kind: "continued", headline: "Continued", source_text: "CONTINUED | Pass" }), "Tabled");

  assert.equal(next("Upcoming vote", { kind: "amended", headline: "Amended in committee" }), null);
  assert.equal(next("Upcoming vote", { kind: "amended", headline: "Amended" }), null);
  assert.equal(next("Upcoming vote", { kind: "continued", headline: "Referred" }), null);
  assert.equal(next("Upcoming vote", { kind: "other", headline: "Recommended for approval" }), null);
  assert.equal(next("Upcoming vote", { kind: "rejected", headline: "Motion failed" }), null);
  assert.equal(next("Information only", {}), null);
  assert.equal(next("Routine approval", {}), null);
  assert.equal(next("Cancelled", {}), null);
});

test("prose and page headers that use a result word never change a card's status", () => {
  const next = (kind: "approved" | "continued", headline: string, source_text: string) =>
    cardStatusForOutcome("Under discussion", outcome({ kind, headline, source_text }));

  for (const text of [
    "Board of Supervisors, County of Santa Clara June 15, 2026 Page 12 of 12 Continued Public Comment",
    "a. Accept a donation towards the expansion and continued improvement of Martial Cottle Park.",
    "Supervisor Abe-Koga noted continued support for allcove."
  ]) {
    assert.equal(next("continued", "Continued", text), null, text);
  }
  for (const text of [
    "Council adopted a resolution certifying the Final Environmental Impact Report on December 16, 2019",
    "Council's direction and confirmed that staff could return with a proposal"
  ]) {
    assert.equal(next("approved", "Approved", text), null, text);
  }

  for (const text of [
    "CONTINUED [UNANIMOUS] Next: 9/15/2026 9:30 AM",
    "CONTINUED TO CALL OF THE CHAIR | Pass",
    "(ID# 130487) Item was deferred to the October 19, 2026 meeting.",
    "By acclamation, this item was continued to June 9, 2026, at 6 p.m.",
    "Council tabled the item"
  ]) {
    assert.equal(next("continued", "Continued", text), "Tabled", text);
  }
  for (const text of [
    "acted on as follows: | Pass",
    "approved | Action details",
    "APPROVED [4 TO 0] MOVER: Sylvia Arenas",
    "Motion passed 5-0",
    "Motion made by: Stella Kam Voting results: Unanimously approved"
  ]) {
    assert.equal(next("approved", "Approved", text), "Passed", text);
  }
});

test("a weak match or a page header never changes a card's status", () => {
  assert.equal(cardStatusForOutcome("Upcoming vote", outcome({ match_method: "title", match_score: 0.8 })), null);
  assert.equal(cardStatusForOutcome("Upcoming vote", outcome({ match_method: "title", match_score: 1 })), "Passed");
  assert.equal(
    cardStatusForOutcome(
      "Upcoming vote",
      outcome({ source_text: "Commission Regular Meeting Approved Minutes May 18, 2026 Page 6" })
    ),
    null
  );
});

function fakeDatabase(status: string, statusWhenWritten = status) {
  const card = {
    id: "card-1",
    agenda_item: "Approve the contract",
    what_is_happening: "The council will vote.",
    why_it_matters: "It costs money.",
    who_it_affects: ["Residents"],
    status,
    comment_window_opens: "Not listed",
    comment_window_closes: "Not listed",
    how_to_act_attend: "Not listed",
    how_to_act_email: "Not listed",
    how_to_act_submit_comment: "Not listed"
  };
  const writes: Array<{ table: string; values: Record<string, unknown>; filters: Record<string, unknown> }> = [];
  const client = {
    from(table: string) {
      return {
        select: () => ({ in: async () => ({ data: [card], error: null }) }),
        update(values: Record<string, unknown>) {
          const filters: Record<string, unknown> = {};
          const query = {
            eq(column: string, value: unknown) {
              filters[column] = value;
              return query;
            },
            async select() {
              const matched = filters.status === statusWhenWritten;
              if (matched) writes.push({ table, values, filters });
              return { data: matched ? [{ id: card.id }] : [], error: null };
            },
            then(resolve: (value: { error: null }) => void) {
              writes.push({ table, values, filters });
              resolve({ error: null });
            }
          };
          return query;
        }
      };
    }
  };
  return { card, client: client as never, writes };
}

test("a synced status carries the card's current translation with it", async () => {
  const { card, client, writes } = fakeDatabase("Upcoming vote");
  assert.equal(await syncCardStatusesWithOutcomes(client, [outcome()]), 1);
  assert.deepEqual(writes, [
    {
      table: "summary_cards",
      values: { status: "Passed" },
      filters: { id: "card-1", status: "Upcoming vote" }
    },
    {
      table: "summary_card_translations",
      values: {
        status: "Passed",
        source_fingerprint: summaryCardTranslationFingerprint({ ...card, status: "Passed" })
      },
      filters: {
        summary_card_id: "card-1",
        source_fingerprint: summaryCardTranslationFingerprint(card)
      }
    }
  ]);
});

test("a card already in agreement, or changed by another run, is not written", async () => {
  const settled = fakeDatabase("Passed");
  assert.equal(await syncCardStatusesWithOutcomes(settled.client, [outcome()]), 0);
  assert.deepEqual(settled.writes, []);

  const raced = fakeDatabase("Upcoming vote", "Information only");
  assert.equal(await syncCardStatusesWithOutcomes(raced.client, [outcome()]), 0);
  assert.deepEqual(raced.writes, []);
});

test("the recorded result has the last word over topic verification", () => {
  const meeting = {
    status: "Past",
    items: [
      { externalId: "a", action: "CONTINUED", result: "Pass" },
      { externalId: "b", action: "ADOPTED", result: "Pass" },
      { externalId: "c", action: null, result: null, recommendedAction: "Approve the contract" }
    ]
  } as unknown as LlmReadyMeeting;
  const summary = {
    cards: [
      { sourceItemId: "a", status: "Passed" },
      { sourceItemId: "b", status: "Upcoming vote" },
      { sourceItemId: "c", status: "Upcoming vote" }
    ],
    translations: { es: { cards: [{ status: "Passed" }, null, { status: "Upcoming vote" }] } }
  } as unknown as SimpleCitySummary;

  const result = applyOfficialStatusPolicy(meeting, summary);
  assert.deepEqual(result.cards.map((card) => card.status), ["Tabled", "Passed", "Upcoming vote"]);
  assert.deepEqual(
    result.translations?.es?.cards.map((card) => card?.status),
    ["Tabled", undefined, "Upcoming vote"]
  );
});
