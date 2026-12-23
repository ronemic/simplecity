import type {
  AgendaItem,
  LlmReadyMeeting,
  SimpleCityCard,
  SimpleCityCardTranslation,
  SimpleCitySummary
} from "@/lib/types";
import {
  extractMeetingWideParticipationContext,
  formatAgendaItemContexts,
  MEETING_WIDE_CONTEXT_HEADING
} from "@/lib/scraper/agendaItemContext";
import { uniqueSourceItemIds } from "@/lib/utils/sourceItemIdentity";
import { categoryTagsForMeeting } from "@/lib/llm/topicPolicy";
import {
  cardStatusForOfficialItem,
  closedSessionCardStatus,
  isClosedSessionAgendaItem
} from "@/lib/utils/officialItemStatus";
import { isStructuralAgendaHeading } from "@/lib/utils/agendaItemStructure";
import {
  officialSourceFallbackExplanation,
  type OfficialSourceFallbackReason
} from "@/lib/utils/summaryFallback";

type SummaryResult = { summary: SimpleCitySummary; raw: unknown };

const ROUTINE_ITEM = /^(?:call to order(?: and roll call)?|roll call|pledge of allegiance|invocation|opening remarks?|approv(?:al of|e|ing) (?:the )?(?:agenda|order of business|minutes)|public comments?|open forum|oral communications?|staff reports?|committee reports?|commission reports?|future agenda items?|announcements?|adjournment)(?:\b|\s*[-:])/i;
const DECISION_ACTION = /\b(?:approve|adopt|authorize|award|appoint|select|deny|amend|continue|recommend|provide direction|public hearing|application|permit|subdivision|variance|appeal)\b/i;

function itemLabel(item: AgendaItem) {
  return String(item.title || item.rowText || `Agenda item ${item.agendaNumber || "Unnumbered"}`)
    .replace(/^\s*[A-Za-z]?\d+(?:\.\d+)?\s*[.):-]\s*/, "")
    .trim();
}

export function isRoutineAgendaItem(item: AgendaItem) {
  const label = itemLabel(item);
  const section = String(item.itemType || "").trim();
  return section === "Section Heading" || isStructuralAgendaHeading(item) ||
    ROUTINE_ITEM.test(label) ||
    // Foster City titles its public comment period only "PUBLIC".
    /^public$/i.test(label) ||
    (ROUTINE_ITEM.test(section) && label === section);
}

export function agendaItemsRequiringCards(meeting: Pick<LlmReadyMeeting, "items">) {
  const items = meeting.items || [];
  const stableIds = uniqueSourceItemIds(items);
  return items.filter(
    (item) => stableIds.has(item.externalId) && !isRoutineAgendaItem(item)
  );
}

/**
 * The checker rejects every card written for an item whose sources disagree, so
 * asking for one only spends tokens.
 */
export function canSummarizeAgendaItem(item: Pick<AgendaItem, "extractionError">) {
  return !item.extractionError;
}

export function uncoveredAgendaItems(
  meeting: Pick<LlmReadyMeeting, "items">,
  summary: Pick<SimpleCitySummary, "cards">
) {
  const coveredIds = new Set(
    summary.cards.flatMap((card) => card.sourceItemId ? [card.sourceItemId] : [])
  );
  return agendaItemsRequiringCards(meeting).filter((item) => !coveredIds.has(item.externalId));
}

export function agendaItemRetryMeeting(
  meeting: LlmReadyMeeting,
  items: AgendaItem | AgendaItem[]
): LlmReadyMeeting {
  const retryItems = Array.isArray(items) ? items : [items];
  const participationContext = extractMeetingWideParticipationContext(meeting.llmInputText);
  return {
    ...meeting,
    items: retryItems,
    llmInputText: [
      retryItems.length === 1
        ? "Generate a card for this one official agenda item if it is substantive. Do not summarize any other item."
        : "Generate one card for each substantive official agenda item in this recovery batch. Do not summarize any other item.",
      formatAgendaItemContexts(retryItems),
      participationContext
        ? `${MEETING_WIDE_CONTEXT_HEADING}\n${participationContext}`
        : ""
    ].filter(Boolean).join("\n\n"),
    extractionNotes: [
      ...meeting.extractionNotes,
      `Recovering ${retryItems.length} uncovered official agenda item(s): ${retryItems
        .map((item) => item.agendaNumber || item.externalId)
        .join(", ")}.`
    ]
  };
}

function fallbackStatus(meeting: LlmReadyMeeting, item: AgendaItem) {
  if (meeting.status === "Cancelled") return "Cancelled";
  // This path does not run through card validation, so an item the official
  // record already settled would otherwise be published as still pending.
  const officialStatus = cardStatusForOfficialItem({
    action: item.action || item.recommendedAction,
    result: item.result || item.status
  });
  if (officialStatus) return officialStatus;
  const actionText = [item.title, item.action, item.recommendedAction, item.rowText]
    .filter(Boolean)
    .join(" ");
  const status = DECISION_ACTION.test(actionText) ? "Upcoming vote" : "Under discussion";
  return isClosedSessionAgendaItem(item) ? closedSessionCardStatus(status) : status;
}

function fallbackCard(
  meeting: LlmReadyMeeting,
  item: AgendaItem,
  reason: OfficialSourceFallbackReason
): SimpleCityCard {
  const title = itemLabel(item);
  const source = item.sourceUrl || meeting.sourceUrl || meeting.meetingDetailsUrl || "";
  return {
    sourceItemId: item.externalId,
    agendaItem: title,
    whatIsHappening: [title],
    whyItMatters: officialSourceFallbackExplanation(reason, "en"),
    whoItAffects: ["Not listed in the source document."],
    categoryTags: categoryTagsForMeeting(
      meeting,
      [],
      [item.title, item.action, item.recommendedAction, item.rowText]
        .filter(Boolean)
        .join(" ")
    ),
    status: fallbackStatus(meeting, item),
    commentWindow: {
      opens: "Not listed in the source document.",
      closes: "Not listed in the source document."
    },
    howToAct: {
      attend: "See the official meeting source for participation details.",
      email: "Not listed in the source document.",
      submitComment: "Not listed in the source document."
    },
    source,
    confidence: "low"
  };
}

function fallbackTranslation(
  card: SimpleCityCard,
  reason: OfficialSourceFallbackReason
): SimpleCityCardTranslation {
  return {
    agendaItem: card.agendaItem,
    whatIsHappening: [card.agendaItem],
    whyItMatters: officialSourceFallbackExplanation(reason, "es"),
    whoItAffects: ["No indicado en el documento fuente."],
    status: card.status,
    commentWindow: {
      opens: "No indicado en el documento fuente.",
      closes: "No indicado en el documento fuente."
    },
    howToAct: {
      attend: "Consulta la fuente oficial de la reunión para obtener detalles de participación.",
      email: "No indicado en el documento fuente.",
      submitComment: "No indicado en el documento fuente."
    }
  };
}

export function officialSourceFallbackSummary(
  meeting: LlmReadyMeeting,
  items: AgendaItem[],
  reasonForItem: OfficialSourceFallbackReason | ((item: AgendaItem) => OfficialSourceFallbackReason) =
    "summary_omitted"
): SimpleCitySummary {
  const reasons = items.map((item) =>
    typeof reasonForItem === "function" ? reasonForItem(item) : reasonForItem
  );
  const cards = items.map((item, index) => fallbackCard(meeting, item, reasons[index]));
  return {
    meetingSummary: {
      title: meeting.title,
      date: meeting.dateText || "Not listed in the source document.",
      status: meeting.status,
      oneSentenceSummary: "Official agenda items are available while detailed SimpleCity summaries are being prepared."
    },
    cards,
    translations: {
      // No meeting translation: storing the English title as a "machine"
      // Spanish translation would mark it translated and the backfill would
      // never replace it.
      es: {
        cards: cards.map((card, index) => fallbackTranslation(card, reasons[index]))
      }
    }
  };
}

/**
 * Which items had a card rejected, and why. Some rejected cards cannot be tied to
 * an item, so any uncovered item may be the one they were written for.
 */
function validationRejections(raw: unknown) {
  const reasonsByItem = new Map<string, Set<string>>();
  let unattributed = false;
  const seen = new Set<unknown>();

  function visit(value: unknown, depth: number) {
    if (!value || typeof value !== "object" || depth > 12 || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1);
      return;
    }

    const record = value as Record<string, unknown>;
    const validation = record.simplecityValidation;
    if (validation && typeof validation === "object" && !Array.isArray(validation)) {
      const issues = (validation as { issues?: unknown }).issues;
      for (const issue of Array.isArray(issues) ? issues : []) {
        if (!issue || typeof issue !== "object" || issue.outcome === "warning") continue;
        if (typeof issue.sourceItemId !== "string") {
          unattributed = true;
          continue;
        }
        const reasons = reasonsByItem.get(issue.sourceItemId) || new Set<string>();
        reasons.add(String(issue.reason || ""));
        reasonsByItem.set(issue.sourceItemId, reasons);
      }
    }
    for (const entry of Object.values(record)) visit(entry, depth + 1);
  }

  visit(raw, 0);
  return {
    affects: (item: AgendaItem) => unattributed || reasonsByItem.has(item.externalId),
    reason: (item: AgendaItem) =>
      [...(reasonsByItem.get(item.externalId) || [])].sort().join(" | ")
  };
}

function appendSummary(target: SimpleCitySummary, addition: SimpleCitySummary) {
  const existingIds = new Set(
    target.cards.flatMap((card) => card.sourceItemId ? [card.sourceItemId] : [])
  );
  const targetTranslations = target.translations?.es?.cards || target.cards.map(() => null);
  const additionTranslations = addition.translations?.es?.cards || [];
  const cards = [...target.cards];
  const translations = [...targetTranslations];

  for (const [index, card] of addition.cards.entries()) {
    if (card.sourceItemId && existingIds.has(card.sourceItemId)) continue;
    if (card.sourceItemId) existingIds.add(card.sourceItemId);
    cards.push(card);
    translations.push(additionTranslations[index] || null);
  }

  return {
    ...target,
    cards,
    translations:
      target.translations?.es || addition.translations?.es
        ? {
            es: {
              meeting: target.translations?.es?.meeting || addition.translations?.es?.meeting,
              cards: translations
            }
          }
        : undefined
  };
}

export async function completeAgendaItemCoverage(
  meeting: LlmReadyMeeting,
  initial: SummaryResult | null,
  options: {
    generate?: (meeting: LlmReadyMeeting) => Promise<SummaryResult>;
    initialGenerationFailed?: boolean;
  } = {}
) {
  let summary = initial?.summary || officialSourceFallbackSummary(meeting, []);
  const retryRaw: unknown[] = [];
  const retryErrors: string[] = [];
  const retriedItemIds: string[] = [];
  const validationFailedItemIds = new Set<string>();
  const generationFailedItemIds = new Set<string>();
  const rejectionByItemId = new Map<string, string>();
  /** Rejected twice in a row for the same reason; another request would only repeat it. */
  const settledItemIds = new Set<string>();

  const recordRejections = (raw: unknown, items: AgendaItem[]) => {
    const rejections = validationRejections(raw);
    for (const item of items) {
      if (rejections.affects(item)) validationFailedItemIds.add(item.externalId);
      const reason = rejections.reason(item);
      if (!reason) continue;
      if (rejectionByItemId.get(item.externalId) === reason) settledItemIds.add(item.externalId);
      rejectionByItemId.set(item.externalId, reason);
    }
  };

  const recordRetry = async (items: AgendaItem[]) => {
    if (!options.generate || items.length === 0) return false;
    for (const item of items) {
      if (!retriedItemIds.includes(item.externalId)) retriedItemIds.push(item.externalId);
    }
    try {
      const retry = await options.generate(agendaItemRetryMeeting(meeting, items));
      retryRaw.push(retry.raw);
      recordRejections(retry.raw, items);
      summary = appendSummary(summary, retry.summary);
      return true;
    } catch (error) {
      for (const item of items) generationFailedItemIds.add(item.externalId);
      retryErrors.push(
        `${items.map((item) => item.externalId).join(", ")}: ${
          error instanceof Error ? error.message : "Unknown item-summary error"
        }`
      );
      return false;
    }
  };

  const uncovered = uncoveredAgendaItems(meeting, summary).filter(canSummarizeAgendaItem);
  if (options.initialGenerationFailed) {
    for (const item of uncovered) generationFailedItemIds.add(item.externalId);
  }
  if (initial) recordRejections(initial.raw, uncovered);
  if (options.generate && uncovered.length > 0) {
    // Recover all missing items as one logical request. generateSummaryForMeeting
    // will split this meeting into bounded source-size batches when necessary. This
    // avoids launching one paid request per missing card after a partial response.
    const recovered = await recordRetry(uncovered);

    // A provider can return valid JSON while omitting a few items. Give only those
    // residual items one bounded, small-batch pass instead of repeating the entire
    // meeting or immediately publishing placeholders.
    //
    // The recovery request above already runs through the batching summarizer, so
    // it only throws when every one of its batches failed — a rate limit, an
    // exhausted budget, or the pipeline deadline. Small-batch retries against the
    // same generator would fail the same way, so skip them and publish the
    // official-source fallback instead of spending more requests.
    const remaining = recovered
      ? uncoveredAgendaItems(meeting, summary).filter(
          (item) => canSummarizeAgendaItem(item) && !settledItemIds.has(item.externalId)
        )
      : [];
    const recoveryBatches = Array.from(
      { length: Math.min(4, Math.ceil(remaining.length / 3)) },
      (_, index) => remaining.slice(index * 3, index * 3 + 3)
    );
    for (const batch of recoveryBatches) {
      await recordRetry(batch);
    }
  }

  const missing = uncoveredAgendaItems(meeting, summary);
  const fallbackReasonForItem = (item: AgendaItem): OfficialSourceFallbackReason => {
    if (!canSummarizeAgendaItem(item)) return "source_conflict";
    // A failed request for this item is direct evidence; the validation flag
    // is inferred from the whole meeting's response. Budget-blocked items were
    // being published as "could not verify" when nothing had been generated.
    if (generationFailedItemIds.has(item.externalId)) return "generation_failed";
    if (validationFailedItemIds.has(item.externalId)) return "validation_failed";
    return "summary_omitted";
  };
  if (missing.length > 0) {
    summary = appendSummary(
      summary,
      officialSourceFallbackSummary(meeting, missing, fallbackReasonForItem)
    );
  }

  const fallbackReasons = Object.fromEntries(
    missing.map((item) => [item.externalId, fallbackReasonForItem(item)])
  );

  return {
    summary,
    raw: {
      primarySummary: initial?.raw || null,
      itemCoverageRetries: retryRaw,
      officialSourceFallbackItemIds: missing.map((item) => item.externalId),
      officialSourceFallbackReasons: fallbackReasons
    },
    fallbackItemIds: missing.map((item) => item.externalId),
    fallbackReasons,
    /** Why the card of each item labelled "validation_failed" was rejected. */
    fallbackRejections: new Map(
      missing.flatMap((item) => {
        const rejection = rejectionByItemId.get(item.externalId);
        return rejection && fallbackReasons[item.externalId] === "validation_failed"
          ? [[item.externalId, rejection] as const]
          : [];
      })
    ),
    retriedItemIds,
    retryErrors
  };
}
