import assert from "node:assert/strict";
import test from "node:test";
import {
  agendaItemInputHash,
  agendaItemWithoutPostedResult,
  fallbackSummaryAttempts,
  MAX_FALLBACK_SUMMARY_ATTEMPTS,
  nextFallbackAttempts,
  selectAgendaItemsForGeneration,
  withAgendaItemInputHash,
  withFallbackSummaryAttempts
} from "@/lib/llm/agendaItemReuse";
import { completeAgendaItemCoverage } from "@/lib/llm/agendaItemCoverage";
import { isStarvedSummaryError } from "@/lib/pipeline";
import { LlmProcessBudgetExceededError } from "@/lib/llm/provider";
import { officialSourceFallbackExplanation } from "@/lib/utils/summaryFallback";
import { formatAgendaItemContexts, MEETING_WIDE_CONTEXT_HEADING, STRUCTURED_AGENDA_ITEMS_HEADING } from "@/lib/scraper/agendaItemContext";
import type { AgendaItem, LlmReadyMeeting } from "@/lib/types";

function fixture(): LlmReadyMeeting {
  const items: AgendaItem[] = ["1", "2"].map((id) => ({
    externalId: id, fileNumber: null, agendaNumber: id, itemType: null,
    title: `Approve park improvement contract ${id}`, action: null, result: null,
    sourceUrl: `https://example.test/items/${id}`, rowText: `Approve park improvement contract ${id} for $100,000.`
  }));
  return {
    id: "meeting", section: "Upcoming Meetings", title: "City Council", dateText: "September 7, 2026",
    meetingType: "City Council", rowText: "Council", status: "Upcoming", sourceType: "Agenda PDF",
    sourceUrl: "https://example.test/meeting", hasHtmlAgenda: false, hasPdf: true,
    documents: [], items, extractionNotes: [], publicCommentsInputText: null,
    llmInputText: `${STRUCTURED_AGENDA_ITEMS_HEADING}\n${formatAgendaItemContexts(items)}\n${MEETING_WIDE_CONTEXT_HEADING}\nAttend at City Hall.`
  };
}

/** Item 1 has a real summary; item 2 is an official-source fallback card. */
function savedWithFallback(meeting: LlmReadyMeeting, attempts?: number, reason: "validation_failed" | "generation_failed" = "validation_failed") {
  const [real, fallback] = meeting.items!;
  return [
    {
      source_item_id: real.externalId,
      model_input_text: formatAgendaItemContexts([real]),
      why_it_matters: "The contract pays for new playground equipment.",
      raw_llm_json: withAgendaItemInputHash(null, agendaItemInputHash(meeting, real))
    },
    {
      source_item_id: fallback.externalId,
      model_input_text: formatAgendaItemContexts([fallback]),
      why_it_matters: officialSourceFallbackExplanation(reason, "en"),
      raw_llm_json: withFallbackSummaryAttempts(
        withAgendaItemInputHash(null, agendaItemInputHash(meeting, fallback)),
        attempts
      )
    }
  ];
}

test("an unchanged fallback card is selected again while real summaries are retained", () => {
  const meeting = fixture();
  const selection = selectAgendaItemsForGeneration(meeting, savedWithFallback(meeting, 0));
  assert.deepEqual(selection.meeting.items!.map((item) => item.externalId), ["2"]);
  assert.deepEqual(selection.retainedItemIds, ["1"]);
  assert.deepEqual([...selection.fallbackAttempts], [["2", 0]]);
  assert.deepEqual([...selection.inputHashes.keys()], ["2"]);
});

test("fallback cards written before the counter existed count as one attempt and are retried", () => {
  const meeting = fixture();
  for (const reason of ["validation_failed", "generation_failed"] as const) {
    const selection = selectAgendaItemsForGeneration(meeting, savedWithFallback(meeting, undefined, reason));
    assert.deepEqual([...selection.fallbackAttempts], [["2", 1]]);
  }
});

test("a fallback card stops being retried after the attempt limit", () => {
  const meeting = fixture();
  const selection = selectAgendaItemsForGeneration(
    meeting,
    savedWithFallback(meeting, MAX_FALLBACK_SUMMARY_ATTEMPTS)
  );
  assert.equal(selection.meeting.items!.length, 0);
  assert.deepEqual(selection.retainedItemIds, ["1", "2"]);
  assert.equal(selection.fallbackAttempts.size, 0);
});

test("a changed source starts a fresh attempt count", () => {
  const before = fixture();
  const after = structuredClone(before);
  after.items![1].rowText += " Revised contract amount: $200,000.";
  const selection = selectAgendaItemsForGeneration(
    after,
    savedWithFallback(before, MAX_FALLBACK_SUMMARY_ATTEMPTS)
  );
  assert.deepEqual(selection.meeting.items!.map((item) => item.externalId), ["2"]);
  assert.equal(selection.fallbackAttempts.size, 0);
});

test("real summaries are never treated as fallback cards", () => {
  assert.equal(fallbackSummaryAttempts({ why_it_matters: "Residents near the park are affected." }), null);
  assert.equal(fallbackSummaryAttempts({ why_it_matters: null, raw_llm_json: withFallbackSummaryAttempts(null, 0) }), null);
  assert.equal(
    fallbackSummaryAttempts({
      why_it_matters: officialSourceFallbackExplanation("generation_failed", "en"),
      raw_llm_json: withFallbackSummaryAttempts(withAgendaItemInputHash({ a: 1 }, "hash"), 2)
    }),
    2
  );
  assert.deepEqual(withFallbackSummaryAttempts({ a: 1 }, undefined), { a: 1 });
});

test("an item whose own request failed is labelled as not generated, not as unverified", async () => {
  const meeting = fixture();
  const rejectedElsewhere = {
    simplecityValidation: { issues: [{ outcome: "reject", message: "Another card was rejected" }] }
  };
  const initial = {
    summary: { meetingSummary: { title: "City Council", date: "September 7, 2026", status: "Upcoming", oneSentenceSummary: "" }, cards: [] },
    raw: rejectedElsewhere
  };
  const coverage = await completeAgendaItemCoverage(meeting, initial as never, {
    generate: async () => { throw new LlmProcessBudgetExceededError("LLM process budget exhausted before dispatch"); }
  });
  assert.deepEqual(coverage.fallbackItemIds, ["1", "2"]);
  assert.deepEqual(coverage.fallbackReasons, { "1": "generation_failed", "2": "generation_failed" });
  assert.ok(coverage.retryErrors.some((retryError) => isStarvedSummaryError(new Error(retryError))));
});

test("only budget, rate-limit and deadline failures count as a starved run", () => {
  assert.equal(isStarvedSummaryError(new LlmProcessBudgetExceededError("LLM process budget exhausted before dispatch")), true);
  assert.equal(isStarvedSummaryError(new Error("Provider returned 429 rate limit")), true);
  assert.equal(isStarvedSummaryError(new Error("Pipeline deadline reached before this LLM request started.")), true);
  assert.equal(isStarvedSummaryError(new Error("Model returned invalid JSON")), false);
  assert.equal(isStarvedSummaryError(null), false);
});

/** A card written for `item` as it read before the meeting. */
function savedCard(meeting: LlmReadyMeeting, item: AgendaItem) {
  return {
    source_item_id: item.externalId,
    model_input_text: formatAgendaItemContexts([item]),
    why_it_matters: "The contract pays for new playground equipment.",
    raw_llm_json: withAgendaItemInputHash(null, agendaItemInputHash(meeting, item))
  };
}

test("a card is not written again when only the result was posted", () => {
  const title = "Resolution approving a lease at 100 Main Street";
  const cases: Array<{ source: string; before: Partial<AgendaItem>; after: Partial<AgendaItem> }> = [
    {
      source: "San Francisco web page",
      before: { action: null, result: "Action details", rowText: `260123 1 5. Resolution ${title} Action details Not available` },
      after: { action: "ADOPTED", result: "Pass", rowText: `260123 1 5. Resolution ${title} ADOPTED Pass Action details Video` }
    },
    {
      source: "San Mateo County web page",
      before: { action: null, result: "Action details", rowText: `26-123 1 5. Resolution ${title} Action details Not applicable` },
      after: { action: "adopted", result: "Pass", rowText: `26-123 1 5. Resolution ${title} adopted Pass Action details Video` }
    },
    {
      source: "an action without a vote",
      before: { action: null, result: "Action details", rowText: `260123 1 5. Resolution ${title} Action details Not available` },
      after: { action: "REFERRED", result: "Action details", rowText: `260123 1 5. Resolution ${title} REFERRED Action details Not available` }
    },
    {
      source: "only the video link appeared",
      before: { action: "ADOPTED", result: "Pass", rowText: `260123 1 5. Resolution ${title} ADOPTED Pass Action details Not available` },
      after: { action: "ADOPTED", result: "Pass", rowText: `260123 1 5. Resolution ${title} ADOPTED Pass Action details Video` }
    },
    {
      source: "Santa Clara County linked the item to its place in the video",
      before: { rowText: title, sourceUrl: "https://sccgov.iqm2.com/Citizens/Detail_LegiFile.aspx?MeetingID=18036&MediaPosition=&ID=130288" },
      after: { sourceUrl: "https://sccgov.iqm2.com/Citizens/Detail_LegiFile.aspx?MeetingID=18036&MediaPosition=1614.515&ID=130288" }
    },
    {
      source: "Santa Barbara County API",
      before: { action: null, result: null, rowText: `5 | 26-00123 | ${title}` },
      after: {
        action: "Approve", result: "Pass",
        rowText: `5 | 26-00123 | ${title} | Approve | A motion was made by Supervisor Hartmann. The motion carried. | Pass`
      }
    },
    {
      source: "Santa Barbara County marked agenda",
      before: { action: null, result: null, rowText: title },
      after: { action: "Approved the lease 5-0.", result: "Approved the lease 5-0.", rowText: `${title} Official marked-agenda result: Approved the lease 5-0.` }
    }
  ];
  for (const { source, before, after } of cases) {
    const earlier = fixture();
    Object.assign(earlier.items![0], { title }, before);
    const later = structuredClone(earlier);
    Object.assign(later.items![0], after);
    later.status = "Past";
    later.items = [later.items![0]];
    const cards = [savedCard(earlier, earlier.items![0])];
    assert.deepEqual(selectAgendaItemsForGeneration(later, cards).retainedItemIds, ["1"], source);

    // A real edit to the agenda still counts, with or without a result.
    later.items[0].title += " and a parking agreement";
    assert.equal(selectAgendaItemsForGeneration(later, cards).meeting.items!.length, 1, source);
  }
});

test("a recommendation is not mistaken for a posted result", () => {
  const [item] = fixture().items!;
  // Agenda text has a recommended action and no result.
  assert.equal(agendaItemWithoutPostedResult({ ...item, action: "Approve the contract." }), null);
  const before = fixture();
  const after = structuredClone(before);
  after.items![0].action = "Approve the contract.";
  const cards = before.items!.map((entry) => savedCard(before, entry));
  assert.deepEqual(selectAgendaItemsForGeneration(after, cards).retainedItemIds, ["2"]);
});

test("a past meeting's card keeps a result that this run cannot see", () => {
  // San Francisco: one run read the result in sf.gov's minutes, the next cannot open sf.gov.
  const withResult = fixture();
  withResult.status = "Past";
  Object.assign(withResult.items![0], { action: "PASSED, ON FIRST READING", result: "Pass" });
  const cards = withResult.items!.map((entry) => savedCard(withResult, entry));
  const later = structuredClone(withResult);
  Object.assign(later.items![0], { action: null, result: null });
  assert.deepEqual(selectAgendaItemsForGeneration(later, cards).retainedItemIds, ["1", "2"]);

  // A placeholder is not retried from the poorer source, but is once the result is back.
  const placeholder = [{ ...cards[0], why_it_matters: officialSourceFallbackExplanation("validation_failed", "en") }, cards[1]];
  assert.deepEqual(selectAgendaItemsForGeneration(later, placeholder).retainedItemIds, ["1", "2"]);
  assert.deepEqual(selectAgendaItemsForGeneration(withResult, placeholder).retainedItemIds, ["2"]);

  // Anything else that changed still counts.
  const rewritten = (change: (meeting: LlmReadyMeeting) => void) => {
    const changed = structuredClone(later);
    change(changed);
    return selectAgendaItemsForGeneration(changed, cards).meeting.items!.map((item) => item.externalId);
  };
  assert.deepEqual(rewritten((meeting) => { meeting.items![0].title += " and a parking agreement"; }), ["1"]);
  assert.deepEqual(rewritten((meeting) => { meeting.items![0].rowText += " Revised amount: $200,000."; }), ["1"]);
  assert.deepEqual(rewritten((meeting) => { meeting.items![0].action = "CONTINUED"; }), ["1"]);
  assert.deepEqual(rewritten((meeting) => { meeting.timeText = "8:00 PM"; }), ["1", "2"]);
  // Before the meeting, a dropped recommendation is a real change to the agenda.
  assert.deepEqual(rewritten((meeting) => { meeting.status = "Upcoming"; }), ["1"]);
});

test("a card rejected twice for the same reason is not tried a third time", () => {
  const reason = "Card contained values not visible in the matched agenda item source text.";
  assert.equal(nextFallbackAttempts(0, { starved: false, rejection: reason }), 1);
  assert.equal(
    nextFallbackAttempts(1, { starved: false, rejection: reason, previousRejection: reason }),
    MAX_FALLBACK_SUMMARY_ATTEMPTS
  );
  assert.equal(nextFallbackAttempts(1, { starved: false, rejection: reason, previousRejection: "Another" }), 2);
  assert.equal(nextFallbackAttempts(1, { starved: false }), 2);
  assert.equal(nextFallbackAttempts(1, { starved: true, rejection: reason, previousRejection: reason }), 1);

  const meeting = fixture();
  const cards = savedWithFallback(meeting, 1);
  cards[1].raw_llm_json = withFallbackSummaryAttempts(cards[1].raw_llm_json, 1, reason);
  assert.deepEqual([...selectAgendaItemsForGeneration(meeting, cards).fallbackRejections], [["2", reason]]);
});

test("a used-up item gets one more try when the checker changes, within the run's limit", () => {
  const meeting = fixture();
  const usedUp = (reason: "validation_failed" | "generation_failed") => {
    const cards = savedWithFallback(meeting, MAX_FALLBACK_SUMMARY_ATTEMPTS, reason);
    cards[1].raw_llm_json = { ...(cards[1].raw_llm_json as object), _simplecityFallbackValidatorVersion: "older" };
    return cards;
  };
  const retries = { remaining: 1 };
  const select = (cards: ReturnType<typeof usedUp>) =>
    [...selectAgendaItemsForGeneration(meeting, cards, null, retries).fallbackAttempts];
  // Only a rejected card can be helped by a different checker.
  assert.deepEqual(select(usedUp("generation_failed")), []);
  assert.deepEqual(select(usedUp("validation_failed")), [["2", MAX_FALLBACK_SUMMARY_ATTEMPTS - 1]]);
  assert.equal(retries.remaining, 0);
  assert.deepEqual(select(usedUp("validation_failed")), []);
});

test("an item is summarized once its official titles stop conflicting", () => {
  const meeting = fixture();
  const cards = savedWithFallback(meeting, MAX_FALLBACK_SUMMARY_ATTEMPTS);
  cards[1].why_it_matters = officialSourceFallbackExplanation("source_conflict", "en");
  assert.deepEqual([...selectAgendaItemsForGeneration(meeting, cards).fallbackAttempts], [["2", 0]]);

  // While they still conflict the placeholder stays as it is.
  meeting.items![1].extractionError = "Conflicting agenda titles for 2";
  assert.deepEqual(selectAgendaItemsForGeneration(meeting, cards).retainedItemIds, ["1", "2"]);
});

test("recovery stops for an item rejected again for the same reason", async () => {
  const meeting = fixture();
  const summary = { meetingSummary: { title: "City Council", date: "September 7, 2026", status: "Upcoming", oneSentenceSummary: "" }, cards: [] };
  const rejected = (reason: string) => ({
    simplecityValidation: { issues: [{ outcome: "reject", sourceItemId: "1", reason }] }
  });
  const requested: string[][] = [];
  const coverage = await completeAgendaItemCoverage(meeting, { summary, raw: rejected("Unsupported value") } as never, {
    generate: async (retry) => {
      requested.push(retry.items!.map((item) => item.externalId));
      return { summary, raw: rejected("Unsupported value") } as never;
    }
  });
  assert.deepEqual(requested, [["1", "2"], ["2"]]);
  assert.deepEqual(coverage.fallbackReasons, { "1": "validation_failed", "2": "summary_omitted" });
  assert.deepEqual([...coverage.fallbackRejections], [["1", "Unsupported value"]]);
});
