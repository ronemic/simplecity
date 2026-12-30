import assert from "node:assert/strict";
import test from "node:test";
import { activeCorrectionFields, supersededFields } from "@/lib/db/accuracyCorrections";
import { reconcileDecisionOutcomesForMeeting } from "@/lib/db/upsertDecisionOutcomes";
import { appendSummaryCardsForMeeting } from "@/lib/db/upsertMeetings";
import { formatAgendaItemContexts } from "@/lib/scraper/agendaItemContext";
import type { AgendaItem, LlmReadyMeeting, SimpleCityCard, SimpleCitySummary } from "@/lib/types";
import { withCorrectionLog } from "./support/correctionLog";

type Row = Record<string, unknown>;

const item = (overrides: Partial<AgendaItem> = {}): AgendaItem => ({
  externalId: "item-1",
  fileNumber: null,
  agendaNumber: "9.1",
  itemType: "Action",
  title: "Response to demand to cure",
  action: "By motion, rescind the December 1 appointment.",
  result: null,
  sourceUrl: "https://example.test/item-1",
  rowText: "9.1 Response to demand to cure. By motion, rescind the December 1 appointment.",
  ...overrides
});

const correction = (table: string, id: string, after: Row, created = "2026-12-29T00:00:00Z", action = "accuracy_correction") => ({
  action,
  entity_type: table,
  entity_id: id,
  created_at: created,
  after: { ...after, sourceUrl: "https://example.test/agenda", reason: "Checked against the agenda." }
});

const storedCard = {
  id: "card-1",
  source_item_id: "item-1",
  source_url: "https://example.test/item-1",
  is_published: true,
  is_featured: false,
  admin_notes: null,
  agenda_item: "Rescind commission appointment",
  what_is_happening: "The council will consider rescinding the appointment.",
  why_it_matters: "The seat would be vacant again.",
  who_it_affects: "Applicants",
  status: "Upcoming vote",
  comment_window_opens: "Not listed",
  comment_window_closes: "Not listed",
  how_to_act_attend: "Attend on January 5.",
  how_to_act_email: "old@example.test",
  how_to_act_submit_comment: "Not listed",
  model_input_text: formatAgendaItemContexts([item()])
};

const rewritten: SimpleCityCard = {
  sourceItemId: "item-1",
  agendaItem: "Appoint commission alternate",
  whatIsHappening: ["The council will consider making the appointment."],
  whyItMatters: "The seat would be filled.",
  whoItAffects: ["Residents"],
  categoryTags: ["Public Services"],
  status: "Information only",
  commentWindow: { opens: "Not listed", closes: "Not listed" },
  howToAct: { attend: "Attend on January 12.", email: "new@example.test", submitComment: "Not listed" },
  source: "https://example.test/item-1",
  confidence: "high"
};

/** Runs one rewrite of the stored card and returns what was saved and logged. */
async function rewrite(options: { log?: Row[]; agendaItem?: AgendaItem; stored?: Row } = {}) {
  const saved: Row[] = [];
  const logged: Row[] = [];
  const stored = { ...storedCard, ...options.stored };
  const double = {
    from(table: string) {
      if (table === "meetings") return { update: () => ({ eq: async () => ({ error: null }) }) };
      assert.equal(table, "summary_cards");
      return {
        select: () => ({
          limit: async () => ({ data: [], error: null }),
          eq: async () => ({ data: [stored], error: null }),
          in: async () => ({ data: [stored], error: null })
        }),
        update(values: Row) {
          saved.push(values);
          return { eq: () => ({ select: () => ({ single: async () => ({ data: stored, error: null }) }) }) };
        }
      };
    }
  };
  await appendSummaryCardsForMeeting(
    withCorrectionLog(double, { log: options.log, written: logged }) as never,
    "meeting-1",
    { cards: [rewritten] } as unknown as SimpleCitySummary,
    {},
    { agendaItems: [options.agendaItem || item()], preserveMeetingTranslation: true }
  );
  assert.equal(saved.length, 1);
  return { row: saved[0], logged };
}

test("a rewrite keeps a corrected card while its official text is the same", async () => {
  const { row, logged } = await rewrite({
    log: [correction("summary_cards", "card-1", { what_is_happening: storedCard.what_is_happening })]
  });
  for (const field of ["agenda_item", "what_is_happening", "why_it_matters", "who_it_affects", "status"] as const) {
    assert.equal(row[field], storedCard[field]);
  }
  // Meeting details can change without the item changing, so they stay current.
  assert.equal(row.how_to_act_attend, "Attend on January 12.");
  assert.equal(row.how_to_act_email, "new@example.test");
  assert.equal(logged.length, 0);
});

test("a corrected email is kept too", async () => {
  const { row } = await rewrite({ log: [correction("summary_cards", "card-1", { how_to_act_email: "old@example.test" })] });
  assert.equal(row.how_to_act_email, "old@example.test");
});

test("changed official text replaces a corrected card and is logged for another check", async () => {
  const { row, logged } = await rewrite({
    log: [correction("summary_cards", "card-1", { what_is_happening: storedCard.what_is_happening })],
    agendaItem: item({ action: "By motion, confirm the December 1 appointment.", rowText: "9.1 Amended item." })
  });
  assert.equal(row.what_is_happening, rewritten.whatIsHappening[0]);
  assert.equal(logged.length, 1);
  assert.equal(logged[0].action, "accuracy_correction_superseded");
  assert.deepEqual(logged[0].before, { what_is_happening: storedCard.what_is_happening });
  assert.deepEqual(logged[0].after, { what_is_happening: rewritten.whatIsHappening[0] });
});

test("cards without a correction are rewritten as before", async () => {
  const { row, logged } = await rewrite();
  assert.equal(row.what_is_happening, rewritten.whatIsHappening[0]);
  assert.equal(row.status, "Information only");
  assert.equal(logged.length, 0);
  // Another table's correction with the same id is not this card's.
  const other = await rewrite({ log: [correction("decision_outcomes", "card-1", { headline: "Passed" })] });
  assert.equal(other.row.status, "Information only");
});

test("undone and superseded corrections no longer hold", () => {
  const fixed = correction("summary_cards", "card-1", { status: "Passed", agenda_item: "Title" });
  assert.deepEqual([...activeCorrectionFields([fixed])], ["status", "agenda_item"]);
  assert.deepEqual(
    [...activeCorrectionFields([fixed, { ...fixed, action: "undo_accuracy_correction", after: { status: "Upcoming vote" } }])],
    ["agenda_item"]
  );
  assert.equal(activeCorrectionFields([fixed, { ...fixed, action: "accuracy_correction_superseded" }]).size, 0);
  assert.equal(supersededFields(["status"], { status: "Passed" }, { status: "Passed" }), null);
});

/** Reconciles one denied item against a stored result and returns the row to save. */
async function reconcileResult(storedText: string, log: Row[]) {
  const official = item({ action: "Motion to approve failed 2-3", result: "Failed 2-3" });
  const meeting = {
    id: "m", externalId: "m", jurisdictionName: "San Francisco", jurisdictionSlug: "san-francisco",
    platform: "legistar", section: "Past Meetings", title: "Board", dateText: "July 14, 2026", timeText: "",
    meetingType: "Board", rowText: "", status: "Past", sourceType: "Meeting Details",
    sourceUrl: "https://example.test/m", hasHtmlAgenda: false, hasPdf: false, documents: [], items: [official],
    extractionNotes: [], llmInputText: "", publicCommentsInputText: null
  } as unknown as LlmReadyMeeting;
  const card = { id: "card-1", source_item_id: "item-1", agenda_item: official.title, source_url: official.sourceUrl, created_at: null, is_published: true };
  const double = {
    from: (table: string) => {
      assert.ok(table === "summary_cards" || table === "decision_outcomes");
      return { select: () => ({ eq: async () => ({ data: [card], error: null }), in: async () => ({ data: [], error: null }) }) };
    }
  };
  let rows: Row[] = [];
  await reconcileDecisionOutcomesForMeeting(
    withCorrectionLog(double, {
      log,
      results: [{
        id: "result-1", summary_card_id: "card-1", source_text: storedText, kind: "other",
        headline: "Intent to deny declared", summary: "The Board declared its intent to deny.", vote: null, decided_at: null, next_step: null
      }]
    }) as never,
    "m", meeting, null, { persist: false, onRows: (saved) => { rows = saved; } }
  );
  assert.equal(rows.length, 1);
  return rows[0];
}

test("a corrected result is kept until the official result text changes", async () => {
  const log = [correction("decision_outcomes", "result-1", { kind: "other", headline: "Intent to deny declared" })];
  const same = "Motion to approve failed 2-3 | Failed 2-3";
  const kept = await reconcileResult(same, log);
  assert.equal(kept.headline, "Intent to deny declared");
  assert.equal(kept.kind, "other");
  assert.equal(kept.summary, "The Board declared its intent to deny.");
  assert.equal((await reconcileResult(same, [])).kind, "rejected");
  assert.equal((await reconcileResult("An earlier official text", log)).kind, "rejected");
});
