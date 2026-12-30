import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { withCorrectionLog } from "./support/correctionLog";
import type { AgendaItem, LlmReadyMeeting, SummaryCardRow } from "@/lib/types";
import {
  classifyDecisionOutcome,
  extractDecisionOutcome,
  extractMeetingOutcomeItems,
  extractResultText,
  extractVoteDetail,
  findGuardedAgendaItemMatch,
  interpretOfficialAction,
  outcomeHeadline
} from "@/lib/outcomes/extractDecisionOutcome";
import {
  DECISION_OUTCOME_EXPLANATION_SYSTEM_PROMPT,
  validateDecisionOutcomeExplanation
} from "@/lib/outcomes/generateDecisionOutcomeExplanations";
import {
  canReuseDecisionOutcomeExplanation,
  decisionOutcomeCoverageComplete,
  fallbackDecisionOutcomeSummary,
  isDecisionOutcomeMeetingItemConflict,
  keepUniqueOutcomeAssignments,
  reconcileDecisionOutcomesForMeeting,
  upsertDecisionOutcomeRows,
  resolveCanonicalOutcomeAssignments
} from "@/lib/db/upsertDecisionOutcomes";
import { getDecisionOutcomesNeedingTranslation } from "@/lib/db/upsertDecisionOutcomeTranslations";
import { decisionOutcomeTranslationFingerprint } from "@/lib/db/translationFingerprint";
import {
  applyDecisionOutcomeTranslation,
  decisionOutcomeTranslationIssues,
  withEmbeddedDecisionOutcomeTranslation
} from "@/lib/i18n/decisionOutcome";
import { extractAgendaItemsFromText } from "@/lib/scraper/agendaItemContext";
import { shouldReconcileMinutesWithoutGeneratingCards } from "@/lib/pipeline";

const menloParkMay12Minutes = fs.readFileSync(
  new URL("./fixtures/menlo-park-2026-05-12-minutes.txt", import.meta.url),
  "utf8"
);

function meeting(
  jurisdictionSlug: string,
  overrides: Partial<LlmReadyMeeting> = {}
): LlmReadyMeeting {
  return {
    id: `${jurisdictionSlug}-meeting`,
    externalId: `${jurisdictionSlug}-external`,
    jurisdictionName: jurisdictionSlug,
    jurisdictionSlug,
    platform: jurisdictionSlug === "menlo-park" ? "official-site" : "legistar",
    section: "Past Meetings",
    title: "City Council",
    dateText: "July 14, 2026",
    timeText: "7:00 PM",
    meetingType: "City Council",
    rowText: "July 14, 2026 City Council",
    status: "Past",
    sourceType: "Meeting Details",
    sourceUrl: "https://example.com/meeting",
    meetingDetailsUrl: "https://example.com/meeting",
    hasHtmlAgenda: false,
    hasPdf: true,
    documents: [],
    extractionNotes: [],
    llmInputText: "Agenda source text".repeat(30),
    publicCommentsInputText: null,
    ...overrides
  };
}

function menloParkMay12Meeting() {
  const base = meeting("menlo-park", {
    id: "menlo-park-2026-05-12",
    externalId: "menlo-park-2026-05-12",
    dateText: "May 12, 2026",
    timeText: "6:00 PM",
    sourceUrl: "https://example.com/menlo-park/2026-05-12-agenda.pdf",
    meetingDetailsUrl: "https://example.com/menlo-park/2026-05-12",
    documents: []
  });
  const items = extractAgendaItemsFromText(base, menloParkMay12Minutes);
  return {
    ...base,
    items,
    documents: [
      {
        type: "Minutes" as const,
        label: "Approved minutes",
        url: "https://example.com/menlo-park/2026-05-12-minutes.pdf",
        extractedText: menloParkMay12Minutes
      }
    ]
  };
}

const card: Pick<SummaryCardRow, "id" | "agenda_item" | "source_url"> = {
  id: "card-1",
  agenda_item: "Approve funding for 120 new affordable homes in North Fair Oaks",
  source_url: "https://example.com/item"
};

function agendaItem(overrides: Partial<AgendaItem> = {}): AgendaItem {
  return {
    externalId: "item-1",
    fileNumber: null,
    agendaNumber: null,
    itemType: "Resolution",
    title: "Approve funding for 120 new affordable homes in North Fair Oaks",
    action: "Approved",
    result: "Passed 5-0",
    sourceUrl: "https://example.com/item-1",
    rowText: "Approve funding for 120 new affordable homes in North Fair Oaks. Passed 5-0.",
    ...overrides
  };
}

test("classifies official outcome language and extracts vote details", () => {
  assert.equal(classifyDecisionOutcome("ADOPTED; Result: Pass"), "approved");
  assert.equal(classifyDecisionOutcome("Pass"), "approved");
  assert.equal(outcomeHeadline("approved", "Pass"), "Passed");
  assert.equal(classifyDecisionOutcome("Motion denied by a 3-2 vote"), "rejected");
  assert.equal(classifyDecisionOutcome("Continued to August 4"), "continued");
  assert.equal(classifyDecisionOutcome("Approved as amended"), "amended");
  assert.equal(outcomeHeadline("approved", "Approved unanimously"), "Approved unanimously");
  assert.equal(extractVoteDetail("Motion passed on a 5-0 vote"), "5–0");
  assert.equal(extractVoteDetail("The motion carried unanimously"), "Unanimous");
});

test("never reads a negated outcome term as the outcome it negates", () => {
  assert.equal(classifyDecisionOutcome("The motion did not pass."), "rejected");
  assert.equal(classifyDecisionOutcome("Motion to approve was not adopted."), "rejected");
  assert.equal(classifyDecisionOutcome("The item has not been adopted by the Council."), "rejected");
  assert.equal(classifyDecisionOutcome("The ordinance will not be approved this cycle."), "rejected");
  assert.equal(classifyDecisionOutcome("The motion didn't pass."), "rejected");

  // "no action taken" is a real recorded outcome, not a negated approval.
  assert.equal(classifyDecisionOutcome("No action taken."), "other");
  assert.equal(
    classifyDecisionOutcome("Meeting adjourned for lack of a quorum; no action taken."),
    "other"
  );

  // A negated approval must not outrank a continuance the record also states.
  assert.equal(
    classifyDecisionOutcome("The motion was not approved; the item was continued to June 10."),
    "continued"
  );

  assert.equal(
    interpretOfficialAction(null, "The motion did not pass.", {
      jurisdictionSlug: "mountain-view",
      title: "City Council Regular Meeting",
      meetingType: "City Council"
    }).canonicalStatus,
    "rejected"
  );
});

test("classifies a failed amendment as a rejection rather than an amendment", () => {
  assert.equal(classifyDecisionOutcome("The amendment was denied."), "rejected");
  assert.equal(classifyDecisionOutcome("Motion to approve as amended failed 2-3."), "rejected");
  // An amendment without a failure term still reads as an amendment.
  assert.equal(classifyDecisionOutcome("Approved the contract, as amended, 5-0."), "amended");
});

test("interprets Legistar pass flags in the context of their procedural action", () => {
  const committee = meeting("san-francisco", { title: "Budget and Finance Committee" });

  assert.deepEqual(interpretOfficialAction("RECOMMENDED", "Pass", committee), {
    kind: "other",
    canonicalStatus: "recommended",
    headline: "Recommended for approval",
    nextStep: "The item advances to the full Board of Supervisors for further action."
  });
  assert.deepEqual(interpretOfficialAction("HEARD AND FILED", "Pass", committee), {
    kind: "other",
    canonicalStatus: "heard_and_filed",
    headline: "Heard and filed",
    nextStep: null
  });
  assert.deepEqual(interpretOfficialAction("AMENDED, AN AMENDMENT OF THE WHOLE", "Pass", committee), {
    kind: "amended",
    canonicalStatus: "amended",
    headline: "Amended in committee",
    nextStep: "This was a committee action, not final approval by the Board of Supervisors."
  });
  assert.equal(
    interpretOfficialAction("ADOPTED", "Pass", meeting("san-francisco")).headline,
    "Adopted"
  );
});

test("a passed motion to disapprove or file an item did not approve it", () => {
  const board = meeting("san-francisco");
  const outcome = (action: string, result = "Pass", at = board) => {
    const { kind, headline } = interpretOfficialAction(action, result, at);
    return `${kind}: ${headline}`;
  };
  assert.equal(outcome("DISAPPROVED"), "rejected: Disapproved");
  assert.equal(
    outcome("DISAPPROVED", "Pass", meeting("san-francisco", { title: "Rules Committee" })),
    "rejected: Disapproved"
  );
  assert.equal(outcome("FILED"), "other: Filed");
  assert.equal(outcome("Received and filed"), "other: Received and filed");
  assert.equal(outcome("REFERRED"), "continued: Referred");
  // The motion itself failed, so the item was neither disapproved nor filed.
  assert.equal(outcome("DISAPPROVED", "Fail"), "rejected: Motion failed");
  assert.equal(outcome("FILED", "Fail"), "rejected: Motion failed");
});

test("Santa Barbara Planning Commission actions remain advisory recommendations", () => {
  const planningCommission = meeting("santa-barbara-county", {
    title: "County Planning Commission"
  });

  assert.deepEqual(interpretOfficialAction("APPROVED", "Pass", planningCommission), {
    kind: "other",
    canonicalStatus: "recommended",
    headline: "Recommended approval",
    nextStep: "This is an advisory recommendation, not a final county decision."
  });
  assert.deepEqual(interpretOfficialAction("DENIED", "Fail", planningCommission), {
    kind: "other",
    canonicalStatus: "recommended",
    headline: "Recommended denial",
    nextStep: "This is an advisory recommendation, not a final county decision."
  });
});

test("upcoming Planning Commission marked agendas do not trigger the result-card coverage gate", async () => {
  const cards = ["airport-plan", "coastal-plan"].map((source_item_id) => ({
    id: `card-${source_item_id}`,
    source_item_id,
    agenda_item: `${source_item_id} amendments`,
    source_url: "https://example.com/planning-agenda.pdf",
    is_published: true
  }));
  const supabase = {
    from(table: string) {
      assert.equal(table, "summary_cards");
      return {
        select() {
          return { async eq() { return { data: cards, error: null }; } };
        }
      };
    }
  };
  const planningMeeting = meeting("santa-barbara-county", {
    title: "County Planning Commission",
    meetingType: "County Planning Commission",
    dateText: "October 28, 2026",
    status: "Upcoming",
    items: cards.map((card) => agendaItem({
      externalId: card.source_item_id,
      title: card.agenda_item,
      action: `Carried a motion on the ${card.agenda_item}.`,
      result: `Carried a motion on the ${card.agenda_item}. Vote: 4-0.`,
      sourceUrl: "https://example.com/marked-agenda.pdf"
    }))
  });

  const report = await reconcileDecisionOutcomesForMeeting(
    withCorrectionLog(supabase) as never,
    planningMeeting.id,
    planningMeeting,
    undefined,
    { persist: false }
  );
  assert.equal(report.resultCardsFound, 0);
  assert.equal(report.resultCardsMatched, 0);
  assert.equal(report.complete, true);

  const afterMeeting = await reconcileDecisionOutcomesForMeeting(
    withCorrectionLog(supabase) as never,
    planningMeeting.id,
    { ...planningMeeting, status: "Past" },
    undefined,
    { persist: false }
  );
  assert.equal(afterMeeting.resultCardsFound, 2);
  assert.equal(afterMeeting.resultCardsMatched, 2);
  assert.equal(afterMeeting.complete, true);
});

test("treats explicitly failed procedural actions as rejected", () => {
  const board = meeting("san-francisco", { title: "Board of Supervisors" });

  assert.deepEqual(interpretOfficialAction("AMENDED", "Fail", board), {
    kind: "rejected",
    canonicalStatus: "rejected",
    headline: "Motion failed",
    nextStep: null
  });
  assert.deepEqual(interpretOfficialAction("CONTINUED", "Defeated", board), {
    kind: "rejected",
    canonicalStatus: "rejected",
    headline: "Motion failed",
    nextStep: null
  });
  assert.equal(
    interpretOfficialAction(null, "The motion to amend failed", board).canonicalStatus,
    "rejected"
  );
  assert.equal(
    interpretOfficialAction("RECOMMENDED", "Fail", board).canonicalStatus,
    "recommended"
  );
  assert.equal(
    interpretOfficialAction("DENIED", "Pass", board).canonicalStatus,
    "rejected"
  );
});

test("never presents a passed committee recommendation as final approval", () => {
  const result = extractDecisionOutcome(
    card,
    meeting("san-francisco", {
      title: "Budget and Finance Committee",
      items: [agendaItem({ action: "RECOMMENDED", result: "Pass", sourceUrl: card.source_url || "" })]
    })
  );

  assert.ok(result);
  assert.equal(result.kind, "other");
  assert.equal(result.canonicalStatus, "recommended");
  assert.equal(result.headline, "Recommended for approval");
  assert.match(result.summary, /not final approval/i);
});

test("validates LLM explanations against canonical finality and source numbers", () => {
  const input = {
    id: "card-1",
    title: "Lease for 125 Bayshore Boulevard",
    canonicalStatus: "recommended" as const,
    canonicalHeadline: "Recommended for approval",
    fallbackSummary:
      "The committee recommended this item for approval. This was not final approval of the underlying proposal.",
    fallbackNextStep: "The item advances to the full Board of Supervisors for further action.",
    sourceContext: "The committee RECOMMENDED the lease for 125 Bayshore Boulevard. Result: Pass."
  };

  assert.deepEqual(
    validateDecisionOutcomeExplanation(input, {
      canonicalHeadline: "Recommended for approval",
      summary:
        "The committee recommended the lease for approval; this was not final approval of the lease.",
      nextStep: "The item advances to the full Board of Supervisors for further action."
    }),
    {
      summary:
        "The committee recommended the lease for approval; this was not final approval of the lease.",
      nextStep: "The item advances to the full Board of Supervisors for further action."
    }
  );
  assert.equal(
    validateDecisionOutcomeExplanation(input, {
      canonicalHeadline: "Recommended for approval",
      summary: "The committee approved and adopted the lease.",
      nextStep: null
    }),
    null
  );
  assert.equal(
    validateDecisionOutcomeExplanation(input, {
      canonicalHeadline: "Recommended for approval",
      summary: "The committee recommended a $9 million lease for further Board action.",
      nextStep: null
    }),
    null
  );
});

test("accepts a grounded explanation when a recommendation failed", () => {
  const input = {
    id: "failed-recommendation",
    title: "Recommend the proposed lease",
    canonicalStatus: "recommended" as const,
    canonicalHeadline: "Recommendation failed",
    fallbackSummary: "The official record shows that the recommendation did not pass.",
    fallbackNextStep: null,
    sourceContext: "Official action/result: RECOMMENDED | Fail"
  };

  assert.deepEqual(
    validateDecisionOutcomeExplanation(input, {
      canonicalHeadline: "Recommendation failed",
      summary: "The committee recommendation failed and did not advance.",
      nextStep: null
    }),
    {
      summary: "The committee recommendation failed and did not advance.",
      nextStep: null
    }
  );
  assert.equal(
    validateDecisionOutcomeExplanation(input, {
      canonicalHeadline: "Recommendation failed",
      summary: "The committee made a recommendation on the lease.",
      nextStep: null
    }),
    null
  );
});

test("requires decision explanations to rewrite minutes boilerplate as plain language", () => {
  const input = {
    id: "card-nealon-park",
    title: "Nealon Park Parking Pilot Project",
    canonicalStatus: "approved" as const,
    canonicalHeadline: "Passed unanimously",
    fallbackSummary:
      "The official minutes record this item as Commission Regular Meeting Minutes March 11, 2026 Page 2 of 2 ACTION: Motion and second (Herscher/Cole), to recommend the conclusion of the Nealon Park Parking Pilot Project, passed unanimously.",
    fallbackNextStep: null,
    sourceContext:
      "Commission Regular Meeting Minutes March 11, 2026 Page 2 of 2 ACTION: Motion and second (Herscher/Cole), to recommend the conclusion of the Nealon Park Parking Pilot Project with the existing back-in angled parking configuration, passed unanimously."
  };

  assert.equal(
    validateDecisionOutcomeExplanation(input, {
      canonicalHeadline: "Passed unanimously",
      summary:
        "Commission Regular Meeting Minutes Page 2 of 2 ACTION: The motion passed unanimously.",
      nextStep: null
    }),
    null
  );
  assert.deepEqual(
    validateDecisionOutcomeExplanation(input, {
      canonicalHeadline: "Passed unanimously",
      summary:
        "The commission unanimously passed a recommendation to conclude the Nealon Park Parking Pilot Project while keeping the existing back-in angled parking configuration.",
      nextStep: null
    }),
    {
      summary:
        "The commission unanimously passed a recommendation to conclude the Nealon Park Parking Pilot Project while keeping the existing back-in angled parking configuration.",
      nextStep: null
    }
  );
  assert.match(DECISION_OUTCOME_EXPLANATION_SYSTEM_PROMPT, /Remove document boilerplate/i);
  assert.match(DECISION_OUTCOME_EXPLANATION_SYSTEM_PROMPT, /Motion and second/i);
});

test("extracts explicit minute actions but ignores recommendation-only text", () => {
  assert.equal(
    extractResultText("ACTION: Councilmember Lee moved to approve the contract. Motion passed 5-0."),
    "Councilmember Lee moved to approve the contract. Motion passed 5-0."
  );
  assert.equal(
    extractResultText("Recommended action: Approve the contract and authorize the city manager."),
    null
  );
  assert.equal(
    extractResultText("Assistant City Clerk. These minutes were approved at the June 9 meeting."),
    null
  );
  assert.match(
    extractResultText("The City Council directed staff to revise the capital plan.") || "",
    /directed staff/i
  );
  assert.equal(extractResultText("No action."), "No action");
  assert.equal(
    outcomeHeadline("other", "The City Council directed staff to revise the plan."),
    "Direction provided"
  );
  assert.equal(outcomeHeadline("other", "No action."), "No action taken");
});

test("keeps a wrapped absence parenthetical in the extracted vote result", () => {
  assert.equal(
    extractResultText(
      "ACTION\n: Motion and second (Taylor/ Combs), to approve the consent calendar, passed 4-0-1 (Wise \nabsent).\n\nG. Study Session"
    ),
    "Motion and second (Taylor/ Combs), to approve the consent calendar, passed 4-0-1 (Wise absent)."
  );
});

test("keeps ordinary PDF line wraps inside an action paragraph", () => {
  assert.equal(
    extractResultText(
      "ACTION: Commissioners voted to approve the item; passed 5-0 with Commissioners Ferrick and\nDoe absent.\n\nH. Informational Items"
    ),
    "Commissioners voted to approve the item; passed 5-0 with Commissioners Ferrick and Doe absent."
  );
});

test("uses a unique official item URL even when the minutes wording changes", () => {
  const match = findGuardedAgendaItemMatch(
    "Fund new affordable housing near Middlefield Road",
    [
      agendaItem({
        title: "Housing loan agreement for the North Fair Oaks development",
        sourceUrl: "https://example.com/official-item"
      })
    ],
    { sourceUrl: "https://example.com/official-item" }
  );

  assert.ok(match);
  assert.equal(match.method, "source_url");
  assert.equal(match.score, 1);
});

test("uses a stable source item id before ambiguous title matching", () => {
  const result = extractDecisionOutcome(
    {
      id: "card-west",
      source_item_id: "library-west",
      agenda_item: "Library renovation contract",
      source_url: "https://example.com/meeting"
    },
    meeting("san-francisco", {
      items: [
        agendaItem({
          externalId: "library-east",
          title: "Approve library renovation contract for East Avenue",
          action: "ADOPTED",
          result: "Pass",
          sourceUrl: "https://example.com/meeting"
        }),
        agendaItem({
          externalId: "library-west",
          title: "Approve library renovation contract for West Avenue",
          action: "ADOPTED",
          result: "Pass",
          sourceUrl: "https://example.com/meeting"
        })
      ]
    })
  );

  assert.ok(result);
  assert.equal(result.matchMethod, "source_item_id");
  assert.equal(result.matchScore, 1);
});

test("stable source item ids match future results across every configured jurisdiction", () => {
  for (const jurisdictionSlug of [
    "foster-city",
    "san-mateo-city",
    "san-mateo-county",
    "mountain-view",
    "santa-clara-county",
    "los-altos",
    "los-altos-hills",
    "santa-barbara-county",
    "san-francisco",
    "menlo-park",
    "east-palo-alto",
    "redwood-city"
  ]) {
    const result = extractDecisionOutcome(
      {
        id: `${jurisdictionSlug}-card`,
        source_item_id: "official-item-42",
        agenda_item: "Resident-friendly title with completely different wording",
        source_url: "https://example.com/meeting"
      },
      meeting(jurisdictionSlug, {
        items: [
          agendaItem({
            externalId: "official-item-42",
            title: "Official legislative title that does not resemble the card",
            action: "Approved",
            result: "Passed 5-0",
            sourceUrl: "https://example.com/meeting"
          })
        ]
      })
    );

    assert.ok(result, jurisdictionSlug);
    assert.equal(result.matchMethod, "source_item_id", jurisdictionSlug);
    assert.equal(result.matchScore, 1, jurisdictionSlug);
  }
});

test("does not treat a meeting-level duplicate URL as an item identifier", () => {
  const sharedUrl = "https://example.com/meeting";
  const match = findGuardedAgendaItemMatch(
    "Approve funding for affordable homes in North Fair Oaks",
    [
      agendaItem({ externalId: "housing", sourceUrl: sharedUrl }),
      agendaItem({
        externalId: "parks",
        title: "Authorize playground equipment replacement at Central Park",
        sourceUrl: sharedUrl
      })
    ],
    { sourceUrl: sharedUrl }
  );

  assert.ok(match);
  assert.equal(match.item.externalId, "housing");
  assert.equal(match.method, "title");
});

test("requires a strong fuzzy match with three identity tokens and a clear runner-up margin", () => {
  const clear = findGuardedAgendaItemMatch(
    "Approve funding for affordable homes in North Fair Oaks",
    [
      agendaItem({
        externalId: "housing",
        title: "Affordable homes funding for North Fair Oaks approved"
      }),
      agendaItem({
        externalId: "parks",
        title: "Authorize playground equipment replacement at Central Park"
      })
    ]
  );
  assert.ok(clear);
  assert.equal(clear.item.externalId, "housing");
  assert.ok(clear.score >= 0.72);

  assert.equal(
    findGuardedAgendaItemMatch("Approve contract", [
      agendaItem({ title: "Approve contract for engineering services" })
    ]),
    null
  );
});

test("rejects fuzzy overlap below the 72 percent confidence floor", () => {
  const match = findGuardedAgendaItemMatch(
    "alpha beta gamma delta epsilon zeta eta theta iota kappa",
    [
      agendaItem({
        title: "alpha beta gamma delta epsilon zeta eta lambda mu nu"
      })
    ]
  );
  assert.equal(match, null);
});

test("withholds close fuzzy ties instead of guessing between similar same-meeting items", () => {
  const title = "Award design services contract for central library seismic retrofit";
  const match = findGuardedAgendaItemMatch(title, [
    agendaItem({
      externalId: "library-east",
      title: "Award design services contract for central library seismic retrofit east wing"
    }),
    agendaItem({
      externalId: "library-west",
      title: "Award design services contract for central library seismic retrofit west wing"
    })
  ]);

  assert.equal(match, null);
});

test("rejects conflicting numeric identities during fuzzy matching", () => {
  assert.equal(findGuardedAgendaItemMatch(
    "Approve 120 affordable homes in North Fair Oaks",
    [agendaItem({ title: "Approve 180 affordable homes in North Fair Oaks" })]
  ), null);
  assert.equal(findGuardedAgendaItemMatch(
    "Approve 120 affordable homes at 101 Main Street",
    [agendaItem({ title: "Approve 180 affordable homes at 101 Main Street" })]
  ), null);

  const consistent = findGuardedAgendaItemMatch(
    "Approve 120 affordable homes at 101 Main Street",
    [agendaItem({ title: "Fund 120 affordable homes at 101 Main Street" })]
  );
  assert.ok(consistent);
});

test("uses an exact agenda number and rejects a conflicting numbered section", () => {
  const exact = findGuardedAgendaItemMatch(
    "Plain-language card title",
    [agendaItem({ agendaNumber: "8", title: "Substantially reworded official item" })],
    { agendaNumber: "8" }
  );
  assert.ok(exact);
  assert.equal(exact.method, "agenda_number");

  assert.equal(
    findGuardedAgendaItemMatch(
      "Approve affordable housing funding",
      [agendaItem({ agendaNumber: "9", title: "Approve affordable housing funding" })],
      { agendaNumber: "8" }
    ),
    null
  );
});

test("enforces one official item assignment per decision card set", () => {
  const unique = keepUniqueOutcomeAssignments([
    { matchedItemKey: "same-item", cardId: "card-1" },
    { matchedItemKey: "same-item", cardId: "card-2" },
    { matchedItemKey: "unique-item", cardId: "card-3" }
  ]);

  assert.deepEqual(unique, [{ matchedItemKey: "unique-item", cardId: "card-3" }]);
});

test("coverage completeness follows canonical result cards, not unrelated legacy ambiguity", () => {
  assert.equal(decisionOutcomeCoverageComplete(6, 6), true);
  assert.equal(decisionOutcomeCoverageComplete(6, 5), false);
});

test("uses the card title for concise grounded copy when LLM explanation is unavailable", () => {
  assert.equal(
    fallbackDecisionOutcomeSummary(
      "Approve the animal-control agreement",
      "Passed unanimously",
      "5–0"
    ),
    "The item “Approve the animal-control agreement” passed unanimously (5–0)."
  );
  assert.equal(
    fallbackDecisionOutcomeSummary("Continue the housing appeal", "No action taken"),
    "No action was taken on “Continue the housing appeal”."
  );
});

test("reuses a stored decision explanation only when its official result source is unchanged", () => {
  assert.equal(
    canReuseDecisionOutcomeExplanation(
      { source_hash: "same-source", summary: "The board approved the item." },
      "same-source"
    ),
    true
  );
  assert.equal(
    canReuseDecisionOutcomeExplanation(
      { source_hash: "old-source", summary: "The board approved the item." },
      "new-source"
    ),
    false
  );
  assert.equal(
    canReuseDecisionOutcomeExplanation(
      { source_hash: "same-source", summary: "   " },
      "same-source"
    ),
    false
  );
  assert.equal(
    canReuseDecisionOutcomeExplanation(
      { source_hash: "same-source", summary: "The item passed." },
      "same-source",
      "The item passed."
    ),
    false
  );
});

test("retries outcome persistence by official item only after that exact unique conflict", async () => {
  const conflictTargets: string[] = [];
  const supabase = {
    from(table: string) {
      assert.equal(table, "decision_outcomes");
      return {
        upsert(_rows: Array<Record<string, unknown>>, options: { onConflict: string }) {
          conflictTargets.push(options.onConflict);
          return {
            async select() {
              if (conflictTargets.length === 1) {
                return {
                  data: null,
                  error: {
                    code: "23505",
                    message:
                      'duplicate key value violates unique constraint "decision_outcomes_meeting_item_idx"'
                  }
                };
              }
              return {
                data: [{ id: "outcome-1", summary_card_id: "card-b" }],
                error: null
              };
            }
          };
        }
      };
    }
  };

  const result = await upsertDecisionOutcomeRows(supabase as never, [{
    summary_card_id: "card-b",
    meeting_id: "meeting-1",
    matched_item_key: "item-1"
  }]);

  assert.deepEqual(conflictTargets, ["summary_card_id", "meeting_id,matched_item_key"]);
  assert.equal(result.error, null);
  assert.equal(
    isDecisionOutcomeMeetingItemConflict({
      code: "23505",
      message: 'duplicate key value violates unique constraint "decision_outcomes_summary_card_id_key"'
    }),
    false
  );
});

test("reconciliation withholds both cards when they resolve to the same official item", async () => {
  let outcomeTableTouched = false;
  const supabase = {
    from(table: string) {
      if (table === "decision_outcomes") {
        outcomeTableTouched = true;
        throw new Error("Ambiguous rows must not be persisted");
      }
      assert.equal(table, "summary_cards");
      return {
        select() {
          return {
            async eq() {
              return {
                data: [
                  { ...card, id: "card-1", is_published: true },
                  { ...card, id: "card-2", is_published: true }
                ],
                error: null
              };
            }
          };
        }
      };
    }
  };

  const result = await reconcileDecisionOutcomesForMeeting(
    withCorrectionLog(supabase) as never,
    "meeting-1",
    meeting("san-francisco", {
      items: [agendaItem({ sourceUrl: card.source_url || "" })]
    })
  );

  assert.equal(outcomeTableTouched, false);
  assert.deepEqual(result, {
    cardsChecked: 2,
    outcomesFound: 2,
    outcomesRejectedAmbiguous: 2,
    resultItemsFound: 1,
    resultItemsMatched: 0,
    resultItemsUnmatched: 1,
    resultCardsFound: 2,
    resultCardsMatched: 0,
    resultCardsUnmatched: 2,
    informationalItemsFound: 0,
    duplicateCardsDetected: 1,
    duplicateCardsResolved: 0,
    complete: false,
    outcomesUpserted: 0
  });
});

test("unpublished cards cannot make a published result assignment ambiguous", async () => {
  const supabase = {
    from(table: string) {
      assert.equal(table, "summary_cards");
      return {
        select(columns: string) {
          assert.match(columns, /\bis_published\b/);
          return {
            async eq() {
              return {
                data: [
                  { ...card, id: "visible", is_published: true },
                  { ...card, id: "hidden", is_published: false },
                  { ...card, id: "unpublished-null", is_published: null }
                ],
                error: null
              };
            }
          };
        }
      };
    }
  };

  const result = await reconcileDecisionOutcomesForMeeting(
    withCorrectionLog(supabase) as never,
    "meeting-1",
    meeting("san-francisco", {
      items: [agendaItem({ sourceUrl: card.source_url || "" })]
    }),
    null,
    { persist: false }
  );

  assert.equal(result.cardsChecked, 1);
  assert.equal(result.resultCardsFound, 1);
  assert.equal(result.resultCardsMatched, 1);
  assert.equal(result.outcomesRejectedAmbiguous, 0);
  assert.equal(result.complete, true);
});

test("uses structured Legistar results for all supported Legistar jurisdictions", () => {
  for (const jurisdictionSlug of ["san-francisco", "san-mateo-county", "mountain-view"]) {
    const result = extractDecisionOutcome(
      card,
      meeting(jurisdictionSlug, {
        items: [
          {
            externalId: "item-1",
            fileNumber: "240001",
            agendaNumber: "8",
            itemType: "Resolution",
            title: card.agenda_item,
            action: "Approved",
            result: "Pass, 5-0",
            sourceUrl: card.source_url || "",
            rowText: "Approved Pass, 5-0"
          }
        ],
        documents: [
          {
            type: "Minutes",
            label: "Minutes",
            url: `https://example.com/${jurisdictionSlug}/minutes.pdf`
          }
        ]
      })
    );

    assert.ok(result);
    assert.equal(result.kind, "approved");
    assert.equal(result.headline, "Approved");
    assert.equal(result.vote, "5–0");
    assert.equal(result.matchMethod, "source_url");
    assert.equal(result.sourceUrl, `https://example.com/${jurisdictionSlug}/minutes.pdf`);
  }
});

test("supports grounded structured results for every configured jurisdiction", () => {
  for (const jurisdictionSlug of [
    "foster-city",
    "san-mateo-city",
    "san-mateo-county",
    "mountain-view",
    "santa-clara-county",
    "los-altos",
    "los-altos-hills",
    "santa-barbara-county",
    "san-francisco",
    "menlo-park",
    "east-palo-alto",
    "redwood-city"
  ]) {
    const result = extractDecisionOutcome(
      card,
      meeting(jurisdictionSlug, {
        items: [agendaItem({ action: "Approved", result: "Passed 5-0" })]
      })
    );
    assert.ok(result, jurisdictionSlug);
    assert.equal(result.vote, "5–0", jurisdictionSlug);
  }
});

test("extracts a Menlo Park agenda-item result from official minutes text", () => {
  const result = extractDecisionOutcome(
    card,
    meeting("menlo-park", {
      items: [
        agendaItem({
          agendaNumber: "2",
          action: "Approve the housing loan",
          result: null,
          sourceUrl: card.source_url || ""
        })
      ],
      documents: [
        {
          type: "Minutes",
          label: "Approved minutes",
          url: "https://example.com/menlo-park/minutes.pdf",
          extractedText: `
            1. CALL TO ORDER
            2. North Fair Oaks housing loan agreement
            Staff presented the proposed housing loan.
            ACTION: The City Council approved the loan unanimously.
            3. ADJOURNMENT
          `
        }
      ]
    })
  );

  assert.ok(result);
  assert.equal(result.kind, "approved");
  assert.equal(result.headline, "Approved unanimously");
  assert.equal(result.vote, "Unanimous");
  assert.equal(result.matchMethod, "source_url");
  assert.equal(result.sourceUrl, "https://example.com/menlo-park/minutes.pdf");
  assert.match(result.summary, /official minutes/i);
});

test("extracts a Menlo Park result after a long numbered minutes discussion", () => {
  const longDiscussion = "Residents discussed the proposed fee schedule. ".repeat(400);
  const result = extractDecisionOutcome(
    {
      id: "long-item-card",
      source_item_id: "item-i1",
      agenda_item: "Amend the comprehensive master fee schedule",
      source_url: "https://example.com/agenda.pdf"
    },
    meeting("menlo-park", {
      items: [
        agendaItem({
          externalId: "item-i1",
          agendaNumber: "I1",
          title: "Amend the comprehensive master fee schedule",
          action: null,
          result: null,
          sourceUrl: "https://example.com/agenda.pdf"
        })
      ],
      documents: [
        {
          type: "Minutes",
          label: "Approved minutes",
          url: "https://example.com/minutes.pdf",
          extractedText: `
            I1. Amend the comprehensive master fee schedule
            ${longDiscussion}
            11:29 p.m. The meeting continued after discussion.
            4-0-1 vote was recorded by the clerk.
            ACTION: The City Council adopted the amended fee schedule, passed 4-0-1.
            J1. Future agenda topic
          `
        }
      ]
    })
  );

  assert.ok(result);
  assert.equal(result.matchedAgendaNumber, "I1");
  assert.equal(result.vote, "4–0–1");
  assert.match(result.sourceContext, /^Official action\/result:/);
  assert.match(result.sourceContext, /adopted the amended fee schedule, passed 4-0-1/i);
});

test("versions the explanation fingerprint across semantic input changes", () => {
  const officialItem = agendaItem({
    action: "Motion",
    result: "Passed 5-0",
    sourceUrl: card.source_url || "",
    rowText: "The body voted on the housing agreement. Motion passed 5-0."
  });
  const boardOutcome = extractDecisionOutcome(
    card,
    meeting("san-francisco", {
      title: "Board of Supervisors",
      items: [officialItem]
    })
  );
  const committeeOutcome = extractDecisionOutcome(
    card,
    meeting("san-francisco", {
      title: "Budget and Finance Committee",
      items: [officialItem]
    })
  );
  const changedContextOutcome = extractDecisionOutcome(
    card,
    meeting("san-francisco", {
      title: "Board of Supervisors",
      items: [{ ...officialItem, rowText: `${officialItem.rowText} The clerk recorded the result.` }]
    })
  );
  const changedTitleOutcome = extractDecisionOutcome(
    { ...card, agenda_item: "Fund housing at North Fair Oaks" },
    meeting("san-francisco", {
      title: "Board of Supervisors",
      items: [officialItem]
    })
  );

  assert.ok(boardOutcome);
  assert.ok(committeeOutcome);
  assert.ok(changedContextOutcome);
  assert.ok(changedTitleOutcome);
  assert.equal(boardOutcome.canonicalStatus, "approved");
  assert.equal(committeeOutcome.canonicalStatus, "committee_action");
  assert.notEqual(boardOutcome.sourceHash, committeeOutcome.sourceHash);
  assert.notEqual(boardOutcome.sourceHash, changedContextOutcome.sourceHash);
  assert.notEqual(boardOutcome.sourceHash, changedTitleOutcome.sourceHash);
  assert.equal(
    boardOutcome.sourceHash,
    extractDecisionOutcome(
      card,
      meeting("san-francisco", {
        title: "Board of Supervisors",
        items: [officialItem]
      })
    )?.sourceHash
  );
});

test("uses a minutes source id when the current agenda item id changed", () => {
  const longDiscussion = "Residents discussed the proposed fee schedule. ".repeat(400);
  const baseMeeting = meeting("menlo-park", {
    items: [
      agendaItem({
        externalId: "new-agenda-identity",
        agendaNumber: "I1",
        title: "Comprehensive master fee schedule",
        action: null,
        result: null
      })
    ],
    documents: [
      {
        type: "Minutes",
        label: "Approved minutes",
        url: "https://example.com/minutes.pdf",
        extractedText: `
          I1. Comprehensive master fee schedule
          ${longDiscussion}
          ACTION: The City Council adopted the amended fee schedule, passed 4-0-1.
          J1. Future agenda topic
        `
      }
    ]
  });
  const minutesItem = extractMeetingOutcomeItems(baseMeeting).items.find(
    (item) => item.agendaNumber === "I1"
  );
  assert.ok(minutesItem);

  const result = extractDecisionOutcome(
    {
      id: "stale-agenda-id-card",
      source_item_id: minutesItem.externalId,
      agenda_item: "Fee changes",
      source_url: "https://example.com/old-agenda.pdf"
    },
    baseMeeting
  );

  assert.ok(result);
  assert.equal(result.matchMethod, "source_item_id");
  assert.equal(result.vote, "4–0–1");
});

test("preserves an official agenda-item link when legacy cards compete for a minutes result", () => {
  const title = "Consider recommendations relating to the Final Grand Jury Report on transit management";
  const itemUrl = "https://sccgov.iqm2.com/Citizens/Detail_LegiFile.aspx?ID=130072";
  const record = meeting("santa-clara-county", {
    items: [agendaItem({ externalId: "current-item-59", agendaNumber: "59", title,
      sourceUrl: itemUrl, action: null, result: null })],
    documents: [{ type: "Minutes", label: "Minutes", url: "https://example.com/minutes.pdf",
      extractedText: `59. ${title}\nACTION: Approved unanimously, 5-0.\n60. Adjournment` }]
  });
  const original = extractDecisionOutcome({ id: "original", source_item_id: "legacy-59",
    agenda_item: title, source_url: itemUrl }, record);
  const duplicate = extractDecisionOutcome({ id: "duplicate", source_item_id: "legacy-subitem-b",
    agenda_item: title, source_url: record.sourceUrl }, record);
  assert.ok(original);
  assert.ok(duplicate);
  assert.equal(original.matchMethod, "source_url");
  assert.equal(duplicate.matchMethod, "title");
  assert.equal(original.matchedItemKey, duplicate.matchedItemKey);
  const resolved = resolveCanonicalOutcomeAssignments([
    { ...original, cardId: "original" }, { ...duplicate, cardId: "duplicate" }
  ], new Set(["https://example.com/minutes.pdf"]));
  assert.deepEqual(resolved.selected.map((proposal) => proposal.cardId), ["original"]);
  assert.equal(resolved.rejectedAmbiguous, 0);
});

test("does not use prior-meeting minutes attached to a current agenda item", () => {
  const result = extractDecisionOutcome(
    {
      id: "card-current-item",
      source_item_id: null,
      agenda_item: "Approve a new library construction contract",
      source_url: "https://example.com/current-meeting"
    },
    meeting("los-altos", {
      dateText: "July 14, 2026",
      items: [
        agendaItem({
          title: "Approve a new library construction contract",
          action: null,
          result: null,
          sourceUrl: "https://example.com/current-meeting"
        })
      ],
      documents: [
        {
          type: "Minutes",
          label: "June 3, 2026 meeting minutes",
          url: "https://example.com/prior-minutes.pdf",
          isAgendaItemAttachment: true,
          extractedText:
            "1. Approve a new library construction contract. ACTION: The Council approved the contract 5-0."
        }
      ]
    })
  );

  assert.equal(result, null);
});

test("does not attribute dated minutes to a different meeting", () => {
  const result = extractDecisionOutcome(
    {
      id: "card-current-item",
      source_item_id: null,
      agenda_item: "Approve a new library construction contract",
      source_url: "https://example.com/current-meeting"
    },
    meeting("santa-clara-county", {
      dateText: "July 14, 2026",
      documents: [
        {
          type: "Minutes",
          label: "Minutes of March 10, 2026",
          url: "https://example.com/prior-minutes.pdf",
          extractedText:
            "1. Approve a new library construction contract. ACTION: The Board approved the contract 5-0."
        }
      ]
    })
  );

  assert.equal(result, null);
});

test("does not extract outcomes from failed or challenge-page minutes", () => {
  const minutesText = [
    "I1. Comprehensive master fee schedule",
    "ACTION: The City Council adopted the amended fee schedule, passed 4-0-1.",
    "J1. Future agenda topic"
  ].join("\n");
  const document = {
    type: "Minutes" as const,
    label: "Approved minutes",
    url: "https://example.com/minutes.pdf",
    extractedText: minutesText
  };

  assert.equal(
    extractMeetingOutcomeItems(
      meeting("menlo-park", { items: [], documents: [document] })
    ).items.length,
    1
  );
  assert.equal(
    extractMeetingOutcomeItems(
      meeting("menlo-park", {
        items: [],
        documents: [{ ...document, downloadError: "HTTP 500" }]
      })
    ).items.length,
    0
  );
  assert.equal(
    extractMeetingOutcomeItems(
      meeting("menlo-park", {
        items: [],
        documents: [
          {
            ...document,
            extractedText: `Access denied. Verify that you are human.\n${minutesText}`
          }
        ]
      })
    ).items.length,
    0
  );
});

test("audits the complete Menlo Park May 12 meeting into ten result-bearing agenda items", () => {
  const inventory = extractMeetingOutcomeItems(menloParkMay12Meeting());
  assert.deepEqual(
    inventory.items.map((item) => item.agendaNumber).sort(),
    ["F1", "F2", "F3", "F4", "F5", "G1", "G2", "H1", "H2", "H3"]
  );
  assert.equal(inventory.agendaItemsFound, 15);
  assert.equal(inventory.informationalItemsFound, 5);

  const headlines = new Map(
    inventory.items.map((item) => {
      const source = String(item.result || "");
      const kind = classifyDecisionOutcome(source);
      return [item.agendaNumber, outcomeHeadline(kind, source)];
    })
  );
  for (const number of ["F1", "F2", "F3", "F4", "F5"]) {
    assert.equal(headlines.get(number), "Passed unanimously");
  }
  assert.equal(headlines.get("G1"), "Direction provided");
  assert.equal(headlines.get("G2"), "Direction provided");
  assert.equal(headlines.get("H1"), "Continued to June 9");
  assert.equal(headlines.get("H2"), "Continued to June 9");
  assert.equal(headlines.get("H3"), "No action taken");
});

test("does not fan a consent vote out to an item recorded as pulled", () => {
  const pulledMinutes = menloParkMay12Minutes.replace(
    "ACTION: Motion and second (Taylor/Wise), to approve the consent calendar, passed unanimously.",
    "Item F3 was pulled for separate consideration.\n\nACTION: Motion and second (Taylor/Wise), to approve the consent calendar, passed unanimously."
  );
  const base = menloParkMay12Meeting();
  const inventory = extractMeetingOutcomeItems({
    ...base,
    items: extractAgendaItemsFromText(base, pulledMinutes),
    documents: [
      {
        type: "Minutes",
        label: "Approved minutes",
        url: "https://example.com/menlo-park/pulled-minutes.pdf",
        extractedText: pulledMinutes
      }
    ]
  });

  assert.equal(
    inventory.items.some((item) => item.agendaNumber === "F3"),
    false
  );
  assert.equal(inventory.items.length, 9);
});

test("reconciles all ten May 12 outcomes to their existing agenda cards", async () => {
  const meetingRecord = menloParkMay12Meeting();
  const agendaTitles = new Map(
    (meetingRecord.items || []).map((item) => [item.agendaNumber, item.title || ""])
  );
  const cardRows = ["F1", "F2", "F3", "F4", "F5", "G1", "G2", "H1", "H2", "H3"].map(
    (agendaNumber, index) => ({
      id: `may12-card-${agendaNumber}`,
      agenda_item: agendaTitles.get(agendaNumber),
      source_url: meetingRecord.sourceUrl,
      is_published: true,
      created_at: `2026-05-${String(index + 1).padStart(2, "0")}T12:00:00.000Z`
    })
  );
  let persistedRows: Array<Record<string, unknown>> = [];
  let persistenceConflictTarget: string | null = null;
  const supabase = {
    from(table: string) {
      if (table === "summary_cards") {
        return {
          select() {
            return {
              async eq() {
                return { data: cardRows, error: null };
              },
              // The status sync reads these cards again; none carries a status.
              async in() {
                return { data: cardRows, error: null };
              }
            };
          }
        };
      }
      assert.equal(table, "decision_outcomes");
      return {
        // Cached explanations are looked up even without an LLM provider.
        select() {
          return { async in() { return { data: [], error: null }; } };
        },
        upsert(rows: Array<Record<string, unknown>>, options: { onConflict?: string }) {
          persistedRows = rows;
          persistenceConflictTarget = options.onConflict || null;
          return {
            async select() {
              return {
                data: rows.map((_, index) => ({ id: `outcome-${index}` })),
                error: null
              };
            }
          };
        }
      };
    }
  };

  const result = await reconcileDecisionOutcomesForMeeting(
    withCorrectionLog(supabase) as never,
    meetingRecord.id,
    meetingRecord
  );

  assert.equal(result.complete, true);
  assert.equal(result.resultItemsFound, 10);
  assert.equal(result.resultItemsMatched, 10);
  assert.equal(result.resultItemsUnmatched, 0);
  assert.equal(result.resultCardsFound, 10);
  assert.equal(result.resultCardsMatched, 10);
  assert.equal(result.resultCardsUnmatched, 0);
  assert.equal(result.outcomesUpserted, 10);
  assert.equal(result.outcomesRejectedAmbiguous, 0);
  assert.equal(persistedRows.length, 10);
  assert.equal(persistenceConflictTarget, "summary_card_id");
  assert.equal(
    new Set(persistedRows.map((row) => row.matched_item_key)).size,
    10
  );
});

test("resolves a clearly later minutes-generated duplicate to the original card", () => {
  const minutesUrl = "https://example.com/minutes.pdf";
  const original = {
    matchedItemKey: "H1",
    cardId: "original",
    cardCreatedAt: "2026-05-01T12:00:00.000Z",
    cardSourceUrl: "https://example.com/agenda.pdf"
  };
  const duplicate = {
    matchedItemKey: "H1",
    cardId: "minutes-duplicate",
    cardCreatedAt: "2026-06-16T12:00:00.000Z",
    cardSourceUrl: minutesUrl
  };
  const resolved = resolveCanonicalOutcomeAssignments(
    [original, duplicate],
    new Set([minutesUrl])
  );

  assert.deepEqual(resolved.selected, [original]);
  assert.equal(resolved.duplicateCardsDetected, 1);
  assert.equal(resolved.duplicateCardsResolved, 1);
  assert.equal(resolved.rejectedAmbiguous, 0);
});

test("prefers an exact source-item outcome over a fuzzy legacy duplicate", () => {
  const exact = {
    matchedItemKey: "H1",
    cardId: "identified",
    matchMethod: "source_item_id" as const,
    matchScore: 1,
    cardCreatedAt: "2026-07-20T12:00:00.000Z",
    cardSourceUrl: "https://example.com/agenda.pdf"
  };
  const legacy = {
    matchedItemKey: "H1",
    cardId: "legacy",
    matchMethod: "title" as const,
    matchScore: 0.92,
    cardCreatedAt: "2026-07-20T12:00:00.000Z",
    cardSourceUrl: "https://example.com/agenda.pdf"
  };
  const resolved = resolveCanonicalOutcomeAssignments(
    [legacy, exact],
    new Set<string>()
  );

  assert.deepEqual(resolved.selected, [exact]);
  assert.equal(resolved.duplicateCardsResolved, 1);
  assert.equal(resolved.rejectedAmbiguous, 0);
});

test("resolves duplicate cards with the same exact official source-item identity", () => {
  const original = {
    matchedItemKey: "H1",
    cardId: "original",
    matchMethod: "source_item_id" as const,
    matchScore: 1,
    cardCreatedAt: "2026-08-01T12:00:00.000Z",
    cardSourceUrl: "https://example.com/item/H1"
  };
  const duplicate = {
    ...original,
    cardId: "duplicate",
    cardCreatedAt: "2026-08-01T12:05:00.000Z"
  };
  const resolved = resolveCanonicalOutcomeAssignments(
    [duplicate, original],
    new Set<string>()
  );

  assert.deepEqual(resolved.selected, [original]);
  assert.equal(resolved.duplicateCardsResolved, 1);
  assert.equal(resolved.rejectedAmbiguous, 0);
});

test("reordered Menlo minutes assign presenter and housing votes to distinct cards", () => {
  const minutes = `
A. Call To Order
D. Regular Business
D1. Approve the commission meeting minutes
ACTION: Motion to approve the minutes passed unanimously.
The commission reordered the agenda, moving item D3 before item D2.
D3. Select a presenter for the Housing Commission annual report to City Council
ACTION: Motion to select a presenter for the annual report passed unanimously.
D2. Recommendation of a below-market housing in-lieu fee for a new development
ACTION: Motion to recommend the housing in-lieu fee passed unanimously.
E. Reports and Announcements
`;
  const record = meeting("menlo-park", {
    title: "Housing Commission - Aug. 5, 2026",
    dateText: "Aug. 5, 2026",
    items: [],
    documents: [{
      type: "Minutes",
      label: "Approved minutes",
      url: "https://example.com/20260805-minutes.pdf",
      extractedText: minutes
    }]
  });
  const presenter = extractDecisionOutcome({
    id: "presenter",
    source_item_id: null,
    agenda_item: "Select presenter for Housing Commission annual report to City Council",
    source_url: "https://example.com/20260805-agenda.pdf"
  }, record);
  const housing = extractDecisionOutcome({
    id: "housing",
    source_item_id: null,
    agenda_item: "Recommend below-market housing in-lieu fee for new development",
    source_url: "https://example.com/20260805-agenda.pdf"
  }, record);

  assert.ok(presenter);
  assert.ok(housing);
  assert.equal(presenter.matchedAgendaNumber, "D3");
  assert.equal(housing.matchedAgendaNumber, "D2");
  assert.notEqual(presenter.matchedItemKey, housing.matchedItemKey);
});

test("late official minutes reconcile outcomes without generating another card set", () => {
  const meetingRecord = menloParkMay12Meeting();
  assert.equal(
    shouldReconcileMinutesWithoutGeneratingCards(meetingRecord, 10),
    true
  );
  assert.equal(
    shouldReconcileMinutesWithoutGeneratingCards(meetingRecord, 0),
    false
  );
  assert.equal(
    shouldReconcileMinutesWithoutGeneratingCards(
      { ...meetingRecord, documents: [] },
      10
    ),
    false
  );
});

test("does not publish a structured result when two same-meeting items are equally plausible", () => {
  const ambiguousCard = {
    ...card,
    source_url: null,
    agenda_item: "Award design services contract for central library seismic retrofit"
  };
  const result = extractDecisionOutcome(
    ambiguousCard,
    meeting("mountain-view", {
      items: [
        agendaItem({
          externalId: "east-wing",
          title: `${ambiguousCard.agenda_item} east wing`,
          sourceUrl: "https://example.com/east-wing"
        }),
        agendaItem({
          externalId: "west-wing",
          title: `${ambiguousCard.agenda_item} west wing`,
          sourceUrl: "https://example.com/west-wing"
        })
      ]
    })
  );

  assert.equal(result, null);
});

test("does not publish a vote found only in an unheaded minutes text window", () => {
  // The window fallback took the first vote near the title's words. In a
  // 2026-10-05 sample most such votes belonged to a neighboring item, so a
  // minutes-only result now needs the item's number, structured record or
  // resolution heading.
  const result = extractDecisionOutcome(
    {
      id: "parks-card",
      source_item_id: null,
      agenda_item: "Authorize playground equipment replacement at Central Park",
      source_url: "https://example.com/meeting"
    },
    meeting("foster-city", {
      items: [
        agendaItem({
          externalId: "unrelated-result",
          title: "Adopt the annual records retention schedule",
          action: "Approved",
          result: "Passed 5-0",
          sourceUrl: "https://example.com/meeting"
        }),
        agendaItem({
          externalId: "parks",
          title: "Authorize playground equipment replacement at Central Park",
          action: null,
          result: null,
          sourceUrl: "https://example.com/meeting"
        })
      ],
      documents: [
        {
          type: "Minutes",
          label: "Minutes",
          url: "https://example.com/minutes.pdf",
          extractedText:
            "Motion by Councilmember Lee to authorize playground equipment replacement at Central Park, seconded by Councilmember Patel, carried unanimously 5-0."
        }
      ]
    })
  );

  assert.equal(result, null);
});

test("matches a legacy card directly to a unique official result before broad minutes windows", () => {
  const result = extractDecisionOutcome(
    {
      id: "legacy-unclaimed-property",
      source_item_id: null,
      agenda_item: "Update unclaimed property ordinance",
      source_url: "https://example.com/meeting"
    },
    meeting("los-altos", {
      items: [
        agendaItem({
          externalId: "agenda-parent",
          agendaNumber: "2",
          title: "Consent calendar",
          action: null,
          result: null,
          sourceUrl: "https://example.com/meeting"
        })
      ],
      documents: [{
        type: "Minutes",
        label: "Minutes",
        url: "https://example.com/minutes.pdf",
        extractedText: [
          "2.24 Disposal of Unclaimed Property to update sections governing the holding, disposal and auction notice requirements for unclaimed property.",
          "Motion carried unanimously by roll call vote."
        ].join("\n")
      }]
    })
  );

  assert.ok(result);
  assert.equal(result.matchedAgendaNumber, "2.24");
  assert.equal(result.matchMethod, "title");
  assert.equal(result.sourceUrl, "https://example.com/minutes.pdf");
});

test("does not mistake a shared meeting URL for an item-specific result URL", () => {
  const sharedUrl = "https://example.com/shared-meeting";
  const result = extractDecisionOutcome(
    {
      ...card,
      agenda_item: "Authorize playground equipment replacement at Central Park",
      source_url: sharedUrl
    },
    meeting("san-francisco", {
      items: [
        agendaItem({
          externalId: "housing-result",
          sourceUrl: sharedUrl
        }),
        agendaItem({
          externalId: "parks-without-result",
          title: "Authorize playground equipment replacement at Central Park",
          action: "Authorize replacement",
          result: null,
          sourceUrl: sharedUrl
        })
      ]
    })
  );

  assert.equal(result, null);
});

test("does not publish outcomes for unsupported, upcoming, or result-free meetings", () => {
  assert.equal(extractDecisionOutcome(card, meeting("foster-city")), null);
  assert.equal(
    extractDecisionOutcome(card, meeting("san-francisco", { status: "Upcoming" })),
    null
  );
  assert.equal(
    extractDecisionOutcome(
      card,
      meeting("mountain-view", {
        items: [
          {
            externalId: "item-1",
            fileNumber: null,
            agendaNumber: "8",
            itemType: null,
            title: card.agenda_item,
            action: "Approve the loan",
            result: null,
            sourceUrl: card.source_url || "",
            rowText: "Recommended action: approve the loan"
          }
        ]
      })
    ),
    null
  );
  assert.equal(
    extractDecisionOutcome(
      card,
      meeting("san-francisco", {
        items: [agendaItem({ action: null, result: "Action details", sourceUrl: card.source_url || "" })]
      })
    ),
    null
  );
});

test("does not attach a decision result to a public-comment card", () => {
  const result = extractDecisionOutcome(
    {
      ...card,
      agenda_item: "Public comment opportunity for Board meeting",
      source_item_id: null
    },
    meeting("san-francisco", {
      items: [agendaItem({
        title: "Approve Board meeting minutes after public comment",
        action: "Approved",
        result: "Pass"
      })]
    })
  );

  assert.equal(result, null);
});

test("does not attach a decision result to written-comment instructions", () => {
  const sourceItemId = "planning-item-f4";
  const result = extractDecisionOutcome(
    {
      id: "written-comment-card",
      agenda_item: "Submit written comments to the Planning Commission",
      source_item_id: sourceItemId,
      source_url: "https://example.com/planning-agenda.pdf"
    },
    meeting("menlo-park", {
      items: [agendaItem({
        externalId: sourceItemId,
        agendaNumber: "F4",
        title: "Amend the downtown specific plan",
        action: "Approve the amendment",
        result: "Commissioners approved the amendment 5-0"
      })]
    })
  );

  assert.equal(result, null);
});

test("decision outcome migration enforces one verified outcome per card with public-card RLS", () => {
  const migration = fs.readFileSync(
    new URL("../supabase/migrations/20260718000000_add_decision_outcomes.sql", import.meta.url),
    "utf8"
  );
  assert.match(migration, /summary_card_id uuid not null unique/);
  assert.match(migration, /kind in \('approved', 'rejected', 'continued', 'amended', 'other'\)/);
  assert.match(migration, /Public can read outcomes for published cards/);
  assert.match(migration, /card\.is_published = true/);
  assert.match(migration, /decision_outcomes_meeting_id_idx/);
  assert.match(migration, /matched_item_key text not null/);
  assert.match(migration, /decision_outcomes_meeting_item_idx/);
  assert.match(migration, /unique index[\s\S]+meeting_id, matched_item_key/);
});

test("decision outcome translations refresh when source copy changes or Spanish is incomplete", async () => {
  const current = {
    id: "outcome-current",
    summary_card_id: "card-current",
    kind: "approved" as const,
    headline: "Passed",
    summary: "The Board passed the ordinance.",
    vote: "Unanimous",
    next_step: null
  };
  const changed = {
    ...current,
    id: "outcome-changed",
    summary_card_id: "card-changed",
    summary: "The Board finally passed the ordinance."
  };
  const partial = {
    ...current,
    id: "outcome-partial",
    summary_card_id: "card-partial"
  };
  const supabase = {
    from(table: string) {
      assert.equal(table, "decision_outcome_translations");
      return {
        select() {
          return {
            eq(_column: string, locale: string) {
              assert.equal(locale, "es");
              return {
                async in() {
                  return {
                    data: [
                      {
                        decision_outcome_id: current.id,
                        headline: "Aprobado",
                        summary: "La Junta aprobó la ordenanza.",
                        vote: "Unánime",
                        next_step: null,
                        source_fingerprint: decisionOutcomeTranslationFingerprint(current)
                      },
                      {
                        decision_outcome_id: changed.id,
                        headline: "Aprobado",
                        summary: "La Junta finalmente aprobó la ordenanza.",
                        vote: "Unánime",
                        next_step: null,
                        source_fingerprint: "stale"
                      },
                      {
                        decision_outcome_id: partial.id,
                        headline: "Aprobado",
                        summary: "La Junta record this item as passed.",
                        vote: "Unánime",
                        next_step: null,
                        source_fingerprint: decisionOutcomeTranslationFingerprint(partial)
                      }
                    ],
                    error: null
                  };
                }
              };
            }
          };
        }
      };
    }
  };

  const candidates = await getDecisionOutcomesNeedingTranslation(
    supabase as never,
    [current, changed, partial],
    "es"
  );
  assert.deepEqual(candidates, [changed, partial]);
});

test("decision outcome translation quality rejects English and partial-English copy", () => {
  const source = {
    headline: "Passed",
    summary:
      "The official minutes record this item as Motion and second (Taylor/Combs), to approve the consent calendar, passed 4-0-1.",
    vote: "4–0–1",
    next_step: null
  };

  assert.deepEqual(
    decisionOutcomeTranslationIssues(source, {
      headline: "Aprobado",
      summary:
        "El acta oficial registra que Taylor y Combs presentaron una moción para aprobar el calendario de consentimiento, que fue aprobada por 4–0–1.",
      vote: "4–0–1",
      next_step: null
    }),
    []
  );
  assert.match(
    decisionOutcomeTranslationIssues(source, {
      headline: "Aprobado",
      summary:
        "El acta oficial registra este punto como Motion and second (Taylor/Combs), to approve the consent calendar, passed 4-0-1.",
      vote: "4–0–1",
      next_step: null
    }).join(" "),
    /summary contains untranslated English/
  );
  assert.match(
    decisionOutcomeTranslationIssues(source, {
      headline: "Passed",
      summary: source.summary,
      vote: "4–0–1",
      next_step: null
    }).join(" "),
    /headline was left in English/
  );
});

test("decision outcome translations preserve numeric claims", () => {
  const source = {
    headline: "Approved",
    summary: "The Board approved $5 million for 120 homes, with work due in 30 days.",
    vote: "5-0",
    next_step: null
  };

  assert.deepEqual(
    decisionOutcomeTranslationIssues(source, {
      headline: "Aprobado",
      summary: "La Junta aprobó $5 millones para 120 viviendas, con el trabajo previsto en 30 días.",
      vote: "5–0",
      next_step: null
    }),
    []
  );

  const issues = decisionOutcomeTranslationIssues(source, {
    headline: "Aprobado",
    summary: "La Junta aprobó $9 millones para 180 viviendas, con el trabajo previsto en 60 días.",
    vote: "4–1",
    next_step: null
  });
  assert.match(issues.join(" "), /summary changed numeric claims/);
  assert.match(issues.join(" "), /vote changed numeric claims/);
});

test("decision outcome translation quality allows official English proper names", () => {
  const source = {
    headline: "Approved",
    summary: "The Board approved an agreement with the City of Redwood City.",
    vote: null,
    next_step: null
  };

  assert.deepEqual(
    decisionOutcomeTranslationIssues(source, {
      headline: "Aprobado",
      summary:
        "La Junta aprobó un acuerdo con la City of Redwood City y Social and Environmental Entrepreneurs.",
      vote: null,
      next_step: null
    }),
    []
  );
});

test("standardizes the no-action outcome in natural Spanish", () => {
  const outcome = {
    kind: "other" as const,
    headline: "No action taken",
    summary: "The official minutes record this item as No action.",
    vote: null,
    next_step: null
  };
  const translation = {
    headline: "No se tomó acción",
    summary: "El acta oficial registra este punto como No acción.",
    vote: null,
    next_step: null,
    source_fingerprint: decisionOutcomeTranslationFingerprint(outcome)
  };

  assert.deepEqual(applyDecisionOutcomeTranslation(outcome, translation), {
    ...outcome,
    source_headline: "No action taken",
    headline: "No se tomó ninguna medida",
    summary: "El acta oficial registra que no se tomó ninguna medida sobre este punto."
  });
});

test("decision outcome freshness falls back to embedded card translation metadata", async () => {
  const outcome = {
    id: "outcome-embedded",
    summary_card_id: "card-embedded",
    kind: "other" as const,
    headline: "No action taken",
    summary: "The official minutes record this item as No action.",
    vote: null,
    next_step: null
  };
  const rawLlmJson = withEmbeddedDecisionOutcomeTranslation({}, {
    headline: "No se tomó ninguna medida",
    summary: "Las actas oficiales registran que no se tomó ninguna medida sobre este tema.",
    vote: null,
    next_step: null,
    source_fingerprint: decisionOutcomeTranslationFingerprint(outcome)
  });
  const supabase = {
    from(table: string) {
      return {
        select() {
          return {
            eq() {
              return {
                async in() {
                  if (table === "decision_outcome_translations") {
                    return {
                      data: null,
                      error: {
                        code: "PGRST205",
                        message: "Could not find decision_outcome_translations"
                      }
                    };
                  }
                  assert.equal(table, "summary_card_translations");
                  return {
                    data: [{
                      summary_card_id: outcome.summary_card_id,
                      source_fingerprint: "card-fingerprint",
                      raw_llm_json: rawLlmJson
                    }],
                    error: null
                  };
                }
              };
            }
          };
        }
      };
    }
  };

  assert.deepEqual(
    await getDecisionOutcomesNeedingTranslation(supabase as never, [outcome], "es"),
    []
  );
});

test("Spanish decision outcome copy replaces English only while its fingerprint is current", () => {
  const outcome = {
    id: "outcome-1",
    kind: "approved" as const,
    headline: "Passed",
    summary: "The Board passed the ordinance.",
    vote: "Unanimous",
    next_step: "The ordinance takes effect in 30 days."
  };
  const spanish = {
    headline: "Aprobada",
    summary: "La Junta aprobó la ordenanza.",
    vote: "Unánime",
    next_step: "La ordenanza entra en vigor en 30 días.",
    source_fingerprint: decisionOutcomeTranslationFingerprint(outcome)
  };

  assert.deepEqual(applyDecisionOutcomeTranslation(outcome, spanish), {
    ...outcome,
    source_headline: "Passed",
    headline: spanish.headline,
    summary: spanish.summary,
    vote: spanish.vote,
    next_step: spanish.next_step
  });
  assert.equal(
    applyDecisionOutcomeTranslation(
      { ...outcome, summary: "The Board finally passed the ordinance." },
      spanish
    ).summary,
    "The Board finally passed the ordinance."
  );
});

test("decision outcome translation migration uses fingerprinted locale rows and published-card RLS", () => {
  const migration = fs.readFileSync(
    new URL(
      "../supabase/migrations/20260720000000_add_decision_outcome_translations.sql",
      import.meta.url
    ),
    "utf8"
  );
  assert.match(migration, /decision_outcome_id uuid not null references public\.decision_outcomes/);
  assert.match(migration, /source_fingerprint text not null/);
  assert.match(migration, /vote text/);
  assert.match(migration, /unique \(decision_outcome_id, locale\)/);
  assert.match(migration, /Public can read published outcome translations/);
  assert.match(migration, /card\.is_published = true/);
  for (const filename of ["bootstrap_full.sql", "bootstrap_county.sql"]) {
    const bootstrap = fs.readFileSync(new URL(`../supabase/${filename}`, import.meta.url), "utf8");
    assert.match(bootstrap, /create table if not exists public\.decision_outcome_translations/);
  }
});

test("official card queries and pipeline runs attach verified outcomes outside the preview route", () => {
  const queries = fs.readFileSync(new URL("../lib/db/queries.ts", import.meta.url), "utf8");
  const pipeline = fs.readFileSync(new URL("../lib/pipeline.ts", import.meta.url), "utf8");
  const translator = fs.readFileSync(new URL("../lib/llm/translate.ts", import.meta.url), "utf8");
  const summaryCard = fs.readFileSync(
    new URL("../components/SummaryCard.tsx", import.meta.url),
    "utf8"
  );

  assert.match(queries, /\.from\("decision_outcomes"\)/);
  assert.match(queries, /\.from\("decision_outcome_translations"\)/);
  assert.match(queries, /applyDecisionOutcomeTranslation\(outcome, translation\)/);
  assert.match(queries, /outcome: outcomes\.get\(row\.id\) \|\| null/);
  assert.match(pipeline, /translateWithLlm: !isLlmProcessBudgetExhausted\(\)/);
  assert.match(translator, /Translate every non-null public field in outcomes\[\]/);
  assert.match(summaryCard, /outcome = card\.outcome/);
  assert.match(summaryCard, /<DecisionOutcomePanel/);
});

function eastPaloAltoMeeting(dateText: string, fixture: string, agendaFixture?: string) {
  const minutes = fs.readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url), "utf8");
  // Production builds agenda items from the agenda packet; fall back to the
  // minutes when no agenda fixture is available.
  const agenda = agendaFixture
    ? fs.readFileSync(new URL(`./fixtures/${agendaFixture}`, import.meta.url), "utf8")
    : minutes;
  const base = meeting("east-palo-alto", {
    id: `east-palo-alto-${fixture}`,
    externalId: `east-palo-alto-${fixture}`,
    dateText,
    timeText: "6:00 PM",
    platform: "official-site"
  });
  return {
    ...base,
    items: extractAgendaItemsFromText(base, agenda),
    documents: [{
      type: "Minutes" as const,
      label: `Minutes of ${dateText}`,
      url: `https://example.com/epa/${fixture}`,
      extractedText: minutes
    }]
  };
}

function eastPaloAltoOutcome(
  epaMeeting: ReturnType<typeof eastPaloAltoMeeting>,
  agendaNumber: string,
  title: string
) {
  const item = epaMeeting.items.find((candidate) => candidate.agendaNumber === agendaNumber);
  assert.ok(item, `agenda item ${agendaNumber} is parsed`);
  return extractDecisionOutcome(
    { id: `card-${agendaNumber}`, source_item_id: item.externalId, agenda_item: title, source_url: "https://example.com/epa" },
    epaMeeting
  );
}

test("a carried motion to reject or continue is not reported as approval", () => {
  // Real wording from East Palo Alto minutes.
  assert.equal(
    classifyDecisionOutcome(
      "Councilmember Romero moved, seconded by Vice Mayor Abrica, to reject the Temporary Housing Development Incentive Program for Smaller Projects Ordinance. Motion carried by roll call vote, 3-2"
    ),
    "rejected"
  );
  assert.equal(
    classifyDecisionOutcome(
      "Mayor Lincoln moved, Councilmember Dinan seconded, to continue Item 6.2 to a future meeting. Motion carried unanimously (5-0)."
    ),
    "continued"
  );
  // Only the motion's own verb counts, not a later clause.
  assert.equal(
    classifyDecisionOutcome("Councilmember Dinan moved to approve the contract and refer the policy to committee. Motion carried."),
    "approved"
  );
});

test("East Palo Alto results follow the item's own motion, never a neighbor's", () => {
  const july21 = eastPaloAltoMeeting("Jul 21, 2026", "east-palo-alto-2026-07-21-minutes.txt");

  const rejected = eastPaloAltoOutcome(july21, "8.2", "Adopt temporary housing incentive program for small projects");
  assert.equal(rejected?.kind, "rejected");

  // 11.1 has no motion of its own; it must not take 11.2's by title similarity.
  const april = eastPaloAltoOutcome(july21, "11.1", "Cash Disbursement Report for EPASD April 2026");
  assert.ok(!april || april.matchedAgendaNumber === "11.1");
});

test("a numbered consent calendar applies only to its own section's items", () => {
  const september1 = eastPaloAltoMeeting("Sep 1, 2026", "east-palo-alto-2026-09-01-minutes.txt", "east-palo-alto-2026-09-01-agenda.txt");

  const treasury = eastPaloAltoOutcome(september1, "3.2", "June 2026 Treasury Cash Report");
  assert.equal(treasury?.kind, "approved");
  assert.match(treasury?.sourceText || "", /Consent Calendar, excluding Item 3\.3 and 3\.4/);
  assert.doesNotMatch(treasury?.sourceText || "", /EPASD/);

  // Pulled from consent and voted on separately.
  const veolia = eastPaloAltoOutcome(september1, "3.3", "Reimburse Veolia for water system improvements");
  assert.match(veolia?.sourceText || "", /payments to Veolia/);

  const sanitary = eastPaloAltoOutcome(september1, "11.1", "Accept cash disbursement report for June 2026");
  assert.match(sanitary?.sourceText || "", /EPASD Consent Calendar/);
});

test("an unlisted item under a numbered consent heading takes the consent motion", () => {
  // Jul 21 records only "approve the Consent Calendar, excluding Item 3.4";
  // item 3.5 (adopting the July 7 minutes) must not borrow a nearby motion.
  const july21 = eastPaloAltoMeeting("Jul 21, 2026", "east-palo-alto-2026-07-21-minutes.txt");
  // Agenda items come from the agenda, which lists 3.5; the minutes do not.
  july21.items.push(agendaItem({
    externalId: "east-palo-alto-jul-21-item-3-5",
    agendaNumber: "3.5",
    itemType: null,
    title: "City Council Meeting Minutes",
    action: null,
    result: null,
    rowText: "3.5 City Council Meeting Minutes"
  }));
  const minutes = eastPaloAltoOutcome(july21, "3.5", "Adopt July 7, 2026 City Council meeting minutes");
  assert.equal(minutes?.kind, "approved");
  assert.match(minutes?.sourceText || "", /approve the Consent Calendar, excluding Item 3\.4/);
});

test("each numbered consent section applies its own motion, including another body's", () => {
  const july21 = eastPaloAltoMeeting("Jul 21, 2026", "east-palo-alto-2026-07-21-minutes.txt");
  // 11.1 has no motion of its own; the Sanitary District's consent motion covers it.
  const april = eastPaloAltoOutcome(july21, "11.1", "Cash Disbursement Report for EPASD April 2026");
  assert.equal(april?.kind, "approved");
  assert.equal(april?.matchedAgendaNumber, "11.1");
  assert.match(april?.sourceText || "", /approve the EPASD Consent Calendar/);

  // 3.10 is listed last, so its own block ends with the City consent motion.
  const september1 = eastPaloAltoMeeting("Sep 1, 2026", "east-palo-alto-2026-09-01-minutes.txt", "east-palo-alto-2026-09-01-agenda.txt");
  const minutes = eastPaloAltoOutcome(september1, "3.10", "Adopt July 21, 2026 City Council Meeting Minutes");
  assert.equal(minutes?.kind, "approved");
  assert.match(minutes?.sourceText || "", /approve the Consent Calendar, excluding Item 3\.3 and 3\.4/);
});

test("a Santa Clara consent vote stays off Adjourn when every item records its own result", () => {
  const minutes = [
    "Opening",
    "1. Call to Order/Roll Call.",
    "2. Public Comment.",
    "No public comments were received.",
    "",
    "3. Approve Consent Calendar and any changes to the Council Agenda.",
    "3 RESULT: APPROVED [13 TO 0]",
    "MOVER: Ben Madia, Councilmember",
    "SECONDER: Andrew Cain, Councilmember",
    "",
    "Regular Agenda Items",
    "4. Receive report from Council-funded agencies or other stakeholders.",
    "",
    "Consent Calendar",
    "15. Approve minutes of the May 8, 2026 Regular Meeting.",
    "15 RESULT: APPROVED [13 TO 0]",
    "MOVER: Ben Madia, Councilmember",
    "SECONDER: Andrew Cain, Councilmember",
    "",
    "Adjourn",
    "16. Adjourn. The next regular meeting is scheduled for Friday, July 10, 2026 at 7:30",
    "a.m. in the Board of Supervisors Chambers, 70 West Hedding Street, San Jose.",
    "Chairperson Stewart adjourned the meeting at 9:08 a.m."
  ].join("\n");
  // The agenda parser files Adjourn under the calendar heading above it.
  const capc = meeting("santa-clara-county", {
    title: "Child Abuse Prevention Council - Regular Meeting",
    dateText: "Jun 12, 2026",
    items: [
      agendaItem({
        externalId: "capc-item-15",
        agendaNumber: "15",
        itemType: "Consent Calendar",
        title: "Approve minutes of the May 8, 2026 Regular Meeting.",
        action: null,
        result: null,
        rowText: "15. Approve minutes of the May 8, 2026 Regular Meeting."
      }),
      agendaItem({
        externalId: "capc-item-16",
        agendaNumber: "16",
        itemType: "Consent Calendar",
        title: "Adjourn. The next regular meeting is scheduled for Friday, July 10, 2026 at 7.30 a.m. in the Board of Supervisors Chambers, 70 West Hedding Street, San Jose.",
        action: null,
        result: null,
        rowText: "16. Adjourn. The next regular meeting is scheduled for Friday, July 10, 2026."
      })
    ],
    documents: [{
      type: "Minutes",
      label: "Minutes",
      url: "https://example.com/capc-minutes.pdf",
      extractedText: minutes
    }]
  });

  const adjourn = extractDecisionOutcome(
    { id: "adjourn", source_item_id: "capc-item-16", agenda_item: "Adjourn meeting", source_url: null },
    capc
  );
  assert.equal(adjourn, null);

  const priorMinutes = extractDecisionOutcome(
    { id: "minutes", source_item_id: "capc-item-15", agenda_item: "Approve minutes of May 8, 2026 meeting", source_url: null },
    capc
  );
  assert.equal(priorMinutes?.kind, "approved");
  assert.match(priorMinutes?.sourceText || "", /APPROVED \[13 TO 0\]/);
});

test("a running 'Approved Minutes' page header is not an item's result", () => {
  const pageBreak = [
    "",
    "Planning Commission Regular Meeting Approved Minutes",
    "January 12, 2026",
    "Page 2",
    "",
    "City of Menlo Park 701 Laurel St., Menlo Park, CA 94025 tel 650-330-6600 menlopark.gov"
  ];
  const withdrawn = [
    "F1. Use Permit/Jessica Govea/108 Gilbert Ave:",
    "Consider and adopt a resolution to approve a use permit for a change of use from retail to office.",
    "(Withdrawn by the applicant)",
    ...pageBreak
  ].join("\n");
  assert.equal(extractResultText(withdrawn), null);

  const voted = extractResultText([
    "F2. Use Permit/503 O'Keefe St.:",
    "Consider and adopt a resolution to approve a use permit for a first-floor addition.",
    ...pageBreak,
    "",
    "ACTION: Motion and second (Ferrick/Silin) to adopt a resolution approving the item as presented; passes 5-0 with Commissioners Ehrich and Silverstein absent."
  ].join("\n"));
  assert.match(voted || "", /^Motion and second \(Ferrick\/Silin\)/);
  assert.equal(classifyDecisionOutcome(voted || ""), "approved");
  assert.equal(extractVoteDetail(voted || ""), "5–0");
});

test("'passes' counts as a vote only before its tally", () => {
  assert.equal(classifyDecisionOutcome("Motion and second (Lee/Chu) to approve the item; passes 6-1."), "approved");
  assert.equal(
    extractResultText("Staff will explore cost-effective options to provide transportation passes for seniors."),
    null
  );
  // The subject sits in another sentence; "Passed" would read as accepting it.
  assert.equal(
    extractResultText("The Committee voted not to accept the fee schedule in its current form. The motion passes with 6 votes in favor."),
    null
  );
});

test("a motion to extend the meeting is never the item's result", () => {
  const budgetHearing = [
    "18. Fiscal Year 2026-27 Proposed Budget and 2026-31 Capital Improvement Program — Review",
    "Finance Director Abby Veeser presented the first public hearing on the proposed budget.",
    "No formal action was taken on the proposed budget. The budget is scheduled to return on June 15, 2026.",
    "",
    "A motion was to extend the meeting to 11:45 p.m.",
    "",
    "Moved: Cwirko-Godycki, Seconded: Newsom",
    "Ayes: Newsom, Loraine, Fernandez, Cwirko-Godycki, and Diaz Nash",
    "Noes: None",
    "",
    "Motion passed 5-0."
  ].join("\n");
  assert.equal(extractResultText(budgetHearing), null);

  // Its "ACTION:" label must not claim the next paragraph either.
  assert.equal(
    extractResultText([
      "Chair Silverstein conducted a straw poll (unofficial vote) for various study session items.",
      "",
      "ACTION: Motion and second (Silverstein/Ehrich) to extend the meeting to 11:15 p.m.; passes 6-0.",
      "",
      "(Straw poll continued)"
    ].join("\n")),
    null
  );

  const afterExtension = extractResultText([
    "ACTION: Motion and second (Silverstein/Ehrich) to extend the meeting to 11:15 p.m.; passes 6-0.",
    "",
    "ACTION: Motion and second (Ehrich/Hedley) to adopt a resolution approving the item as submitted; passes 6-0."
  ].join("\n"));
  assert.match(afterExtension || "", /Ehrich\/Hedley/);
});

test("a recessed meeting is not a passed committee motion", () => {
  const recessed = interpretOfficialAction(
    "MEETING RECESSED",
    "Pass",
    meeting("san-francisco", { title: "Budget and Appropriations Committee" })
  );
  assert.equal(recessed.kind, "continued");
  assert.equal(recessed.canonicalStatus, "continued");
  assert.equal(recessed.headline, "Meeting recessed");
});

test("a run that cannot call the LLM keeps cached explanations for unchanged results", async () => {
  const meetingRecord = menloParkMay12Meeting();
  const agendaTitles = new Map(
    (meetingRecord.items || []).map((item) => [item.agendaNumber, item.title || ""])
  );
  const cardRows = ["F1", "F2", "F3", "F4", "F5", "G1", "G2", "H1", "H2", "H3"].map(
    (agendaNumber, index) => ({
      id: `may12-card-${agendaNumber}`,
      agenda_item: agendaTitles.get(agendaNumber),
      source_url: meetingRecord.sourceUrl,
      is_published: true,
      created_at: `2026-05-${String(index + 1).padStart(2, "0")}T12:00:00.000Z`
    })
  );
  const run = async (cached: Array<Record<string, unknown>>) => {
    let persisted: Array<Record<string, unknown>> = [];
    const supabase = {
      from(table: string) {
        if (table === "summary_cards") {
          return {
            select() {
              const cards = async () => ({ data: cardRows, error: null });
              return { eq: cards, in: cards };
            }
          };
        }
        return {
          select() { return { async in() { return { data: cached, error: null }; } }; },
          upsert(rows: Array<Record<string, unknown>>) {
            persisted = rows;
            return { async select() { return { data: rows.map((_, index) => ({ id: `o-${index}` })), error: null }; } };
          }
        };
      }
    };
    await reconcileDecisionOutcomesForMeeting(withCorrectionLog(supabase) as never, meetingRecord.id, meetingRecord, null, {
      explainWithLlm: false
    });
    return persisted;
  };

  const first = await run([]);
  assert.equal(first.length, 10);
  const cached = first.map((row) => ({
    summary_card_id: row.summary_card_id,
    source_hash: row.source_hash,
    summary: `Earlier LLM explanation for ${row.summary_card_id}.`,
    next_step: null
  }));

  const second = await run(cached);
  assert.deepEqual(
    second.map((row) => row.summary),
    cached.map((row) => row.summary)
  );
});

test("Santa Barbara's 'Approved and Referred' is an approval, not a referral", () => {
  // The county's consent items read "Approved and Referred | Pass": approved, then
  // sent to a department to carry out. Six stored outcomes said "Referred".
  assert.equal(classifyDecisionOutcome("Approved and Referred | Pass"), "approved");
  assert.equal(outcomeHeadline("approved", "Approved and Referred | Pass"), "Approved");
  assert.equal(classifyDecisionOutcome("Referred to Committee"), "continued");
  assert.equal(classifyDecisionOutcome("Motion to approve and refer failed"), "rejected");
});

test("a Santa Clara County item is read from its own RESULT line, not its recommendation", () => {
  const recommendation = "28. Approve Sixth Amendment to Agreement with the Foster and Adoptive Parent Association, that has been reviewed and approved by County Counsel as to form and legality.";
  const approved = extractResultText(`${recommendation}\n28 RESULT: APPROVED [4 TO 0]\nMOVER: Sylvia Arenas, Vice President\nAYES: Arenas, Duong, Lee, Ellenberg`);
  assert.match(String(approved), /^APPROVED \[4 TO 0\] MOVER/);
  assert.equal(classifyDecisionOutcome(String(approved)), "approved");
  const amended = extractResultText(`${recommendation}\n28 RESULT: APPROVED AS AMENDED [UNANIMOUS]\nMOVER: Otto Lee`);
  assert.equal(classifyDecisionOutcome(String(amended)), "amended");
  // Two votes that ended differently do not make one result.
  const split = extractResultText("5. Elect officers.\n5 RESULT: APPROVED [4 TO 1]\nMOVER: A\n5 RESULT: APPROVED [5 TO 0]\nMOVER: B");
  assert.match(String(split), /4 TO 1[\s\S]*5 TO 0/);
});
