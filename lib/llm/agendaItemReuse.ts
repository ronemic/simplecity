import { createHash } from "node:crypto";
import type { AgendaItem, LlmReadyMeeting } from "@/lib/types";
import {
  extractMeetingWideParticipationContext,
  formatAgendaItemContexts,
  MAX_SHARED_PROMPT_CONTEXT_CHARS,
  withoutCommentInstructions
} from "@/lib/scraper/agendaItemContext";
import { buildSimpleCityUserPrompt, SIMPLECITY_SYSTEM_PROMPT } from "@/lib/llm/prompts";
import { agendaItemsRequiringCards, canSummarizeAgendaItem } from "@/lib/llm/agendaItemCoverage";
import { SUMMARY_VALIDATOR_VERSION } from "@/lib/llm/validateSummary";
import { modelInputWithoutFileStatus } from "@/lib/utils/legistarFileStatus";
import { cleanText } from "@/lib/utils/slug";
import { officialSourceFallbackReason } from "@/lib/utils/summaryFallback";

export type ExistingItemInput = {
  source_item_id?: string | null;
  model_input_text?: string | null;
  why_it_matters?: string | null;
  raw_llm_json?: unknown;
};

/**
 * An official-source fallback card shows only the agenda title. It used to be
 * checkpointed like a real summary, so an item that lost its request to the
 * token budget stayed empty until the city edited the agenda. A fallback card
 * is now selected again on later runs until it has had this many real attempts.
 */
export const MAX_FALLBACK_SUMMARY_ATTEMPTS = 3;
const FALLBACK_ATTEMPTS_KEY = "_simplecityFallbackSummaryAttempts";
const FALLBACK_REJECTION_KEY = "_simplecityFallbackRejection";
const FALLBACK_VALIDATOR_KEY = "_simplecityFallbackValidatorVersion";
const INPUT_HASH_KEY = "_simplecitySourceInputHash";
/** How many used-up items one run may try again because the checker changed. */
export const MAX_VALIDATOR_CHANGE_RETRIES_PER_RUN = 25;

function rawValue(raw: unknown, key: string) {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)[key]
    : undefined;
}

/**
 * Real summary attempts already spent on a fallback card, or null when the
 * card is not a fallback. Cards written before the counter existed count as
 * one attempt: most were tried once, and the rest were never dispatched.
 */
export function fallbackSummaryAttempts(card: ExistingItemInput): number | null {
  if (!officialSourceFallbackReason(card.why_it_matters)) return null;
  const stored = rawValue(card.raw_llm_json, FALLBACK_ATTEMPTS_KEY);
  return typeof stored === "number" && Number.isInteger(stored) && stored >= 0 ? stored : 1;
}

export function withFallbackSummaryAttempts(raw: unknown, attempts?: number, rejection?: string) {
  if (attempts === undefined) return raw;
  return {
    ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : { response: raw }),
    [FALLBACK_ATTEMPTS_KEY]: attempts,
    [FALLBACK_VALIDATOR_KEY]: SUMMARY_VALIDATOR_VERSION,
    ...(rejection ? { [FALLBACK_REJECTION_KEY]: rejection } : {})
  };
}

/**
 * Attempts to record after a run left an item without a summary. A card rejected
 * again for the reason it was rejected last time will not pass on a third try, so
 * it goes straight to the limit. Every other failure may be temporary.
 */
export function nextFallbackAttempts(
  previousAttempts: number,
  options: { starved: boolean; rejection?: string; previousRejection?: string }
) {
  if (options.starved) return previousAttempts;
  return options.rejection && options.rejection === options.previousRejection
    ? Math.max(MAX_FALLBACK_SUMMARY_ATTEMPTS, previousAttempts + 1)
    : previousAttempts + 1;
}

// Include substantive shared input, not download diagnostics or batch numbering.
// Outcomes have their own reconciliation; merely moving from Upcoming to Past
// must not invalidate every agenda explanation. The added comment rule is left
// out too: it cannot change an explanation, and including it would have rewritten
// every recent card in the cities that print it late.
export function sharedAgendaSummaryInput(meeting: LlmReadyMeeting) {
  return buildSimpleCityUserPrompt({
    ...meeting,
    status: "Upcoming",
    extractionNotes: [],
    llmInputText: withoutCommentInstructions(
      extractMeetingWideParticipationContext(meeting.llmInputText)
    ).slice(0, MAX_SHARED_PROMPT_CONTEXT_CHARS)
  });
}

function itemTextInputHash(meeting: LlmReadyMeeting, itemText: string) {
  return createHash("sha256").update(JSON.stringify([
    "agenda-item-input-v1", SIMPLECITY_SYSTEM_PROMPT,
    sharedAgendaSummaryInput(meeting), itemText
  ])).digest("hex");
}

export function agendaItemInputHash(meeting: LlmReadyMeeting, item: AgendaItem) {
  return itemTextInputHash(meeting, formatAgendaItemContexts([item]));
}

/** Link columns that end a row on Legistar's web pages. They change after a meeting. */
const LINK_COLUMN = "(?:action details|not available|not applicable|video|media|audio)";
const LINK_COLUMNS_ONLY = new RegExp(`^(?:\\s|${LINK_COLUMN})*$`, "i");
const TRAILING_LINK_COLUMNS = new RegExp(`^(Item context: .*?)(?:\\s+${LINK_COLUMN})+$`, "im");
/** Santa Clara County adds the moment in the video to each item's link. */
const VIDEO_POSITION = /\bMediaPosition=[\d.]*/gi;
const MARKED_AGENDA_RESULT = "Official marked-agenda result:";

/**
 * The item as it read before its result was posted, or null when none was. A
 * source adds the result to the action, to the result and to the end of the row
 * text, and outcomes are recorded separately, so none of it changes what the
 * agenda asks for. A recommendation is never removed: only sources that report
 * results fill in `result`.
 */
export function agendaItemWithoutPostedResult(item: AgendaItem): AgendaItem | null {
  const action = cleanText(item.action || "");
  const result = cleanText(item.result || "");
  const rowText = cleanText(item.rowText || "");
  if (!action || !result) return null;

  const withoutResult = (text: string) => ({ ...item, action: null, result: null, rowText: cleanText(text) });
  const markedResult = rowText.lastIndexOf(MARKED_AGENDA_RESULT);
  if (markedResult >= 0) return withoutResult(rowText.slice(0, markedResult));

  // Legistar's API: "number | file | title | action | what was moved | result".
  const parts = rowText.split(" | ");
  const actionPart = parts.lastIndexOf(action);
  if (actionPart > 0) return withoutResult(parts.slice(0, actionPart).join(" | "));

  // Legistar's web pages: "... title ACTION Result Action details Video", where
  // the result reads "Action details" until a vote is recorded.
  const posted = LINK_COLUMNS_ONLY.test(result) ? action : `${action} ${result}`;
  const start = `${rowText} `.lastIndexOf(` ${posted} `);
  const afterResult = rowText.slice(start + posted.length + 2);
  return start < 0 || !LINK_COLUMNS_ONLY.test(afterResult)
    ? null
    : withoutResult(`${rowText.slice(0, start)} ${afterResult}`);
}

/**
 * Whether an item still says what it said in the text saved with its card,
 * leaving out what a portal adds after the meeting.
 */
export function sameOfficialItemText(item: AgendaItem, savedText: string) {
  const comparable = (text: string) =>
    modelInputWithoutFileStatus(text, item).replace(TRAILING_LINK_COLUMNS, "$1").replace(VIDEO_POSITION, "");
  return [item, agendaItemWithoutPostedResult(item)].some(
    (candidate) => candidate &&
      comparable(formatAgendaItemContexts([candidate])) === comparable(savedText)
  );
}

/**
 * Whether all that changed since the card was written is what a portal adds after
 * the meeting: the result, links to its details and video, and where the file went
 * next.
 */
function onlyPostMeetingDetailsChanged(
  meeting: LlmReadyMeeting,
  item: AgendaItem,
  card: ExistingItemInput
) {
  const beforeResult = agendaItemWithoutPostedResult(item);
  const savedHash = rawValue(card.raw_llm_json, INPUT_HASH_KEY);
  if (beforeResult && savedHash === agendaItemInputHash(meeting, beforeResult)) return true;

  // The hash proves the saved text is what the card was written from, and that
  // the rest of the request is still the same.
  const savedText = card.model_input_text;
  if (!savedText || savedHash !== itemTextInputHash(meeting, savedText)) return false;
  return sameOfficialItemText(item, savedText);
}

/**
 * Whether a past meeting's source now shows no action for an item, and that is
 * all that changed since the card was written. San Francisco's results come from
 * sf.gov minutes that some runs cannot read. A result does not stop being true
 * when a run cannot see it, so the card must not be rewritten without it.
 */
function onlySavedActionMissing(meeting: LlmReadyMeeting, item: AgendaItem, card: ExistingItemInput) {
  if (meeting.status !== "Past" || cleanText(item.action || item.recommendedAction || "")) return false;
  const savedText = card.model_input_text;
  // As above, the hash proves the rest of the request is still the same.
  if (!savedText || rawValue(card.raw_llm_json, INPUT_HASH_KEY) !== itemTextInputHash(meeting, savedText)) return false;
  const withoutAction = (text: string) =>
    modelInputWithoutFileStatus(text, item).replace(/^Recommended action: .*$/m, "Recommended action:");
  return withoutAction(formatAgendaItemContexts([item])) === withoutAction(savedText);
}

export function withAgendaItemInputHash(raw: unknown, hash?: string) {
  if (!hash) return raw;
  return {
    ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : { response: raw }),
    [INPUT_HASH_KEY]: hash
  };
}

export function selectAgendaItemsForGeneration(
  meeting: LlmReadyMeeting,
  cards: readonly ExistingItemInput[],
  previousSummarizedMeeting?: LlmReadyMeeting | null,
  /** Shared by every meeting in a run. */
  validatorChangeRetries: { remaining: number } = { remaining: 0 }
) {
  const canReuseLegacy = Boolean(previousSummarizedMeeting &&
    sharedAgendaSummaryInput(previousSummarizedMeeting) === sharedAgendaSummaryInput(meeting));
  const required = agendaItemsRequiringCards(meeting);
  const inputHashes = new Map<string, string>();
  const retainedItemIds: string[] = [];
  /** Attempts already spent on each fallback card selected for another try. */
  const fallbackAttempts = new Map<string, number>();
  /** Why each of those cards was rejected last time. */
  const fallbackRejections = new Map<string, string>();

  /** Attempts already spent if the placeholder should be tried again, or null. */
  const attemptsBeforeRetry = (item: AgendaItem, card: ExistingItemInput) => {
    const attempts = fallbackSummaryAttempts(card);
    if (attempts === null) return null;
    const conflictWasShown = officialSourceFallbackReason(card.why_it_matters) === "source_conflict";
    // Costs no request: the run only updates what the card says.
    if (!canSummarizeAgendaItem(item)) return conflictWasShown ? null : attempts;
    if (conflictWasShown) return 0;
    if (attempts < MAX_FALLBACK_SUMMARY_ATTEMPTS) return attempts;
    if (
      officialSourceFallbackReason(card.why_it_matters) === "validation_failed" &&
      rawValue(card.raw_llm_json, FALLBACK_VALIDATOR_KEY) !== SUMMARY_VALIDATOR_VERSION &&
      validatorChangeRetries.remaining > 0
    ) {
      validatorChangeRetries.remaining -= 1;
      return MAX_FALLBACK_SUMMARY_ATTEMPTS - 1;
    }
    return null;
  };

  const selected = required.filter((item) => {
    // Ambiguous identities are never evidence that an item already has coverage.
    const matches = cards.filter((card) => card.source_item_id === item.externalId);
    if (!item.externalId || matches.length !== 1 ||
        meeting.items?.filter((candidate) => candidate.externalId === item.externalId).length !== 1) return true;
    const card = matches[0];
    const savedHash = rawValue(card.raw_llm_json, INPUT_HASH_KEY);
    const unchanged = savedHash
      ? savedHash === agendaItemInputHash(meeting, item) ||
        onlyPostMeetingDetailsChanged(meeting, item, card)
      : canReuseLegacy && Boolean(card.model_input_text) &&
        card.model_input_text === formatAgendaItemContexts([item]);
    if (unchanged) {
      // Same source, but the card is still a placeholder: try again. A changed
      // source starts a fresh count, so only unchanged items carry theirs over.
      const attempts = attemptsBeforeRetry(item, card);
      if (attempts !== null) {
        fallbackAttempts.set(item.externalId, attempts);
        const rejection = rawValue(card.raw_llm_json, FALLBACK_REJECTION_KEY);
        if (typeof rejection === "string") fallbackRejections.set(item.externalId, rejection);
        return true;
      }
      retainedItemIds.push(item.externalId);
    } else if (onlySavedActionMissing(meeting, item, card)) {
      // Even a placeholder waits for a run that can see the action again.
      retainedItemIds.push(item.externalId);
      return false;
    }
    return !unchanged;
  });
  for (const item of selected) inputHashes.set(item.externalId, agendaItemInputHash(meeting, item));
  return {
    meeting: { ...meeting, items: selected },
    retainedItemIds,
    inputHashes,
    fallbackAttempts,
    fallbackRejections
  };
}
