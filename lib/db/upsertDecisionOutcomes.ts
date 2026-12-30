import type { SupabaseClient } from "@supabase/supabase-js";
import type { LlmReadyMeeting, SummaryCardRow } from "@/lib/types";
import type { JurisdictionConfig } from "@/lib/config/jurisdictions";
import {
  type DecisionOutcomeMatchMethod,
  extractDecisionOutcome,
  extractMeetingOutcomeItems,
  isDecisionParticipationInstruction
} from "@/lib/outcomes/extractDecisionOutcome";
import {
  generateDecisionOutcomeExplanations,
  hasDecisionOutcomeExplanationProvider
} from "@/lib/outcomes/generateDecisionOutcomeExplanations";
import {
  ACCURACY_CORRECTION_SUPERSEDED,
  loadActiveCorrections,
  supersededFields
} from "@/lib/db/accuracyCorrections";
import { writeAuditLog } from "@/lib/db/upsertMeetings";
import { translateAndUpsertDecisionOutcomes } from "@/lib/db/upsertDecisionOutcomeTranslations";
import { syncCardStatusesWithOutcomes } from "@/lib/db/cardStatusSync";
import { hasTranslationProvider } from "@/lib/llm/translate";
import { findGuardedAgendaItemMatch } from "@/lib/outcomes/extractDecisionOutcome";
import { resultsComeOnlyFromOwnItem, uniqueSourceItemIds } from "@/lib/utils/sourceItemIdentity";

const OUTCOME_CARD_COLUMNS = "id,source_item_id,agenda_item,source_url,created_at,is_published";
const LEGACY_OUTCOME_CARD_COLUMNS = "id,agenda_item,source_url,created_at,is_published";
const CACHED_OUTCOME_EXPLANATION_COLUMNS =
  "summary_card_id,source_hash,vote,summary,next_step";

type CachedOutcomeExplanation = {
  summary_card_id: string;
  source_hash: string | null;
  vote: string | null;
  summary: string | null;
  next_step: string | null;
};

export type DecisionOutcomeReconciliation = {
  cardsChecked: number;
  outcomesFound: number;
  outcomesUpserted: number;
  outcomesRejectedAmbiguous: number;
  resultItemsFound: number;
  resultItemsMatched: number;
  resultItemsUnmatched: number;
  resultCardsFound: number;
  resultCardsMatched: number;
  resultCardsUnmatched: number;
  informationalItemsFound: number;
  duplicateCardsDetected: number;
  duplicateCardsResolved: number;
  complete: boolean;
};

export function fallbackDecisionOutcomeSummary(
  cardTitle: string,
  headline: string,
  vote?: string | null
) {
  const title = cardTitle.trim().replace(/[.!?]+$/, "");
  const status = headline.trim().replace(/[.!?]+$/, "").toLowerCase();
  const voteText = vote ? ` (${vote})` : "";
  if (/^no action taken$/.test(status)) {
    return `No action was taken on “${title}”.`;
  }
  if (/^(?:passed|committee motion passed)/.test(status)) {
    return `The item “${title}” ${status}${voteText}.`;
  }
  return `The item “${title}” was ${status}${voteText}.`;
}

export function decisionOutcomeCoverageComplete(
  resultCardsFound: number,
  resultCardsMatched: number
) {
  return resultCardsFound === resultCardsMatched;
}

export function keepUniqueOutcomeAssignments<T extends { matchedItemKey: string }>(
  proposals: T[]
) {
  const assignmentCounts = new Map<string, number>();
  for (const proposal of proposals) {
    assignmentCounts.set(
      proposal.matchedItemKey,
      (assignmentCounts.get(proposal.matchedItemKey) || 0) + 1
    );
  }
  return proposals.filter(
    (proposal) => assignmentCounts.get(proposal.matchedItemKey) === 1
  );
}

export function resolveCanonicalOutcomeAssignments<
  T extends {
    matchedItemKey: string;
    matchMethod?: DecisionOutcomeMatchMethod;
    matchScore?: number;
    cardCreatedAt?: string | null;
    cardSourceUrl?: string | null;
  }
>(proposals: T[], minutesSourceUrls: Set<string>) {
  const grouped = new Map<string, T[]>();
  for (const proposal of proposals) {
    grouped.set(proposal.matchedItemKey, [
      ...(grouped.get(proposal.matchedItemKey) || []),
      proposal
    ]);
  }

  const selected: T[] = [];
  let rejectedAmbiguous = 0;
  let duplicateCardsDetected = 0;
  let duplicateCardsResolved = 0;

  for (const group of grouped.values()) {
    if (group.length === 1) {
      selected.push(group[0]);
      continue;
    }

    duplicateCardsDetected += group.length - 1;
    const nonMinutesCards = group.filter(
      (proposal) => !minutesSourceUrls.has(String(proposal.cardSourceUrl || ""))
    );
    if (nonMinutesCards.length === 1) {
      selected.push(nonMinutesCards[0]);
      duplicateCardsResolved += group.length - 1;
      continue;
    }

    const methodPriority: Record<DecisionOutcomeMatchMethod, number> = {
      source_item_id: 4,
      agenda_number: 3,
      source_url: 2,
      title: 1
    };
    const rankedByIdentity = group
      .map((proposal) => ({
        proposal,
        rank: proposal.matchMethod ? methodPriority[proposal.matchMethod] : 0,
        score: proposal.matchScore ?? 0
      }))
      .sort((left, right) => right.rank - left.rank || right.score - left.score);
    if (
      rankedByIdentity[0].rank === methodPriority.source_item_id &&
      rankedByIdentity.every(
        (candidate) => candidate.rank === methodPriority.source_item_id
      )
    ) {
      // Two cards carrying the same exact official source-item identity are
      // duplicates, not an ambiguous fuzzy match. Retain the earliest card so
      // existing links remain stable and attach the official result once.
      const canonical = group
        .map((proposal) => ({
          proposal,
          timestamp: Date.parse(String(proposal.cardCreatedAt || ""))
        }))
        .sort((left, right) => {
          const leftTime = Number.isFinite(left.timestamp)
            ? left.timestamp
            : Number.POSITIVE_INFINITY;
          const rightTime = Number.isFinite(right.timestamp)
            ? right.timestamp
            : Number.POSITIVE_INFINITY;
          return leftTime - rightTime;
        })[0]?.proposal;
      if (canonical) {
        selected.push(canonical);
        duplicateCardsResolved += group.length - 1;
        continue;
      }
    }
    if (
      rankedByIdentity[0].rank >= methodPriority.source_url &&
      (rankedByIdentity[1]?.rank ?? -1) < rankedByIdentity[0].rank
    ) {
      selected.push(rankedByIdentity[0].proposal);
      duplicateCardsResolved += group.length - 1;
      continue;
    }

    const dated = group
      .map((proposal) => ({
        proposal,
        timestamp: Date.parse(String(proposal.cardCreatedAt || ""))
      }))
      .filter((candidate) => Number.isFinite(candidate.timestamp))
      .sort((left, right) => left.timestamp - right.timestamp);
    const oneDay = 24 * 60 * 60 * 1000;
    if (
      dated.length === group.length &&
      dated.length > 1 &&
      dated[1].timestamp - dated[0].timestamp >= oneDay
    ) {
      selected.push(dated[0].proposal);
      duplicateCardsResolved += group.length - 1;
      continue;
    }

    rejectedAmbiguous += group.length;
  }

  return {
    selected,
    rejectedAmbiguous,
    duplicateCardsDetected,
    duplicateCardsResolved
  };
}

function cardHasOfficialResult(
  card: Pick<SummaryCardRow, "source_item_id" | "agenda_item" | "source_url">,
  meeting: LlmReadyMeeting,
  resultItems: ReturnType<typeof extractMeetingOutcomeItems>["items"]
) {
  if (isDecisionParticipationInstruction(card.agenda_item)) {
    return false;
  }
  const sourceItemId = String(card.source_item_id || "").trim();
  if (sourceItemId && uniqueSourceItemIds(resultItems).has(sourceItemId)) return true;
  if (resultsComeOnlyFromOwnItem(meeting)) return false;

  const sourceItem = sourceItemId && uniqueSourceItemIds(meeting.items || []).has(sourceItemId)
    ? (meeting.items || []).find((item) => item.externalId === sourceItemId)
    : null;
  return Boolean(findGuardedAgendaItemMatch(
    String(card.agenda_item || ""),
    resultItems,
    {
      sourceUrl: card.source_url,
      agendaNumber: sourceItem?.agendaNumber || null
    }
  ));
}

function isMissingOutcomeTable(error: { code?: string; message?: string } | null) {
  // Constraint and permission errors also name the table. Reading those as "no
  // table yet" would report results as saved and never try them again.
  return Boolean(
    error &&
      (error.code === "PGRST205" ||
        error.code === "42P01" ||
        /could not find the table/i.test(error.message || ""))
  );
}

function isMissingSourceItemIdColumn(error: { code?: string; message?: string } | null) {
  return Boolean(error && /source_item_id|PGRST204|column/i.test(error.message || ""));
}

export function isDecisionOutcomeMeetingItemConflict(
  error: { code?: string; message?: string; details?: string } | null
) {
  if (!error || error.code !== "23505") return false;
  return /decision_outcomes_meeting_item_idx|meeting_id[^\n]*matched_item_key|matched_item_key[^\n]*meeting_id/i.test(
    `${error.message || ""}\n${error.details || ""}`
  );
}

export async function upsertDecisionOutcomeRows(
  supabase: SupabaseClient,
  rows: Array<Record<string, unknown>>
) {
  const byCard = await supabase
    .from("decision_outcomes")
    .upsert(rows, { onConflict: "summary_card_id" })
    .select("id,summary_card_id");

  if (!isDecisionOutcomeMeetingItemConflict(byCard.error)) return byCard;

  // A stronger current match can move one official result from a legacy card
  // to another. The first statement is atomic, so retrying on the official
  // meeting/item identity is safe after that specific uniqueness conflict.
  const byItem = await supabase
    .from("decision_outcomes")
    .upsert(rows, { onConflict: "meeting_id,matched_item_key" })
    .select("id,summary_card_id");
  if (byItem.error?.code !== "23505") return byItem;

  // Item keys come from agenda numbers. When a source inserts or removes an
  // item, each result needs a key that a neighbor still holds, so neither
  // statement can succeed. Free those keys, then save by card.
  const released = await releaseReassignedItemKeys(supabase, rows);
  if (released.error) return { data: null, error: released.error };
  return supabase
    .from("decision_outcomes")
    .upsert(rows, { onConflict: "summary_card_id" })
    .select("id,summary_card_id");
}

/**
 * Gives every stored result whose item key now belongs to another card a
 * placeholder key. Only the key changes, so if a later step fails readers still
 * see what they saw before and the next run finishes the job. Nothing is
 * deleted: a card that no longer has a result here keeps the one it had.
 */
async function releaseReassignedItemKeys(
  supabase: SupabaseClient,
  rows: Array<Record<string, unknown>>
) {
  const cardByKey = new Map(rows.map((row) => [row.matched_item_key, row.summary_card_id]));
  const { data: stored, error } = await supabase
    .from("decision_outcomes")
    .select("id,summary_card_id,matched_item_key")
    .eq("meeting_id", rows[0].meeting_id as string);
  if (error) return { error };

  for (const outcome of stored || []) {
    const newOwner = cardByKey.get(outcome.matched_item_key);
    if (!newOwner || newOwner === outcome.summary_card_id) continue;
    const { error: releaseError } = await supabase
      .from("decision_outcomes")
      .update({ matched_item_key: `reassigned:${outcome.id}` })
      .eq("id", outcome.id);
    if (releaseError) return { error: releaseError };
  }
  return { error: null };
}

export function canReuseDecisionOutcomeExplanation(
  existing: Pick<CachedOutcomeExplanation, "source_hash" | "summary"> | null | undefined,
  sourceHash: string,
  fallbackSummary?: string | null
) {
  const summary = existing?.summary?.trim();
  return Boolean(
    existing?.source_hash === sourceHash &&
    summary &&
    (!fallbackSummary || summary !== fallbackSummary.trim())
  );
}

const RESULT_COPY_COLUMNS = ["kind", "headline", "summary", "vote", "decided_at", "next_step"] as const;

type StoredResult = {
  id: string;
  summary_card_id: string;
  source_text: string | null;
} & Record<(typeof RESULT_COPY_COLUMNS)[number], string | null>;

const resultTextKey = (text: unknown) => String(text || "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Keeps a corrected result as it is while the official text it was read from is
 * the same. Reading that text again only repeats the mistake that was corrected.
 * Returns the rows to save, and the corrections that changed text has replaced.
 */
async function keepCorrectedResults<T extends Record<string, unknown> & { summary_card_id: string }>(
  supabase: SupabaseClient,
  rows: T[]
) {
  const superseded: Array<{ id: string; before: unknown; after: unknown }> = [];
  if (rows.length === 0) return { rows, superseded };
  const { data, error } = await supabase
    .from("decision_outcomes")
    .select(["id", "summary_card_id", "source_text", ...RESULT_COPY_COLUMNS].join(","))
    .in("summary_card_id", rows.map((row) => row.summary_card_id));
  if (isMissingOutcomeTable(error)) return { rows, superseded };
  if (error) throw new Error(`Failed to read stored results: ${error.message}`);
  const stored = (data || []) as unknown as StoredResult[];
  const corrections = await loadActiveCorrections(
    supabase,
    "decision_outcomes",
    stored.map((result) => result.id)
  );
  const storedByCardId = new Map(stored.map((result) => [result.summary_card_id, result]));
  return {
    superseded,
    rows: rows.map((row) => {
      const result = storedByCardId.get(row.summary_card_id);
      const fields = result && corrections.get(result.id);
      if (!result || !fields) return row;
      if (result.source_text && resultTextKey(result.source_text) === resultTextKey(row.source_text)) {
        return {
          ...row,
          ...Object.fromEntries(RESULT_COPY_COLUMNS.map((column) => [column, result[column]]))
        };
      }
      const change = supersededFields(fields, result, row);
      if (change) superseded.push({ id: result.id, ...change });
      return row;
    })
  };
}

export async function reconcileDecisionOutcomesForMeeting(
  supabase: SupabaseClient,
  meetingId: string,
  meeting: LlmReadyMeeting,
  jurisdiction?: JurisdictionConfig | null,
  options: {
    explainWithLlm?: boolean;
    translateWithLlm?: boolean;
    persist?: boolean;
    /** Receives the rows this meeting's results would be saved as. */
    onRows?: (rows: Array<Record<string, unknown>>) => void;
    log?: (message: string) => void;
  } = {}
): Promise<DecisionOutcomeReconciliation> {
  const initialCards = await supabase
    .from("summary_cards")
    .select(OUTCOME_CARD_COLUMNS)
    .eq("meeting_id", meetingId);
  let cards: unknown = initialCards.data;
  let cardError = initialCards.error;

  if (isMissingSourceItemIdColumn(cardError)) {
    const legacy = await supabase
      .from("summary_cards")
      .select(LEGACY_OUTCOME_CARD_COLUMNS)
      .eq("meeting_id", meetingId);
    cards = legacy.data;
    cardError = legacy.error;
  }

  if (cardError) {
    throw new Error(`Failed to load cards for decision outcomes: ${cardError.message}`);
  }

  // Unpublished cards are absent from the public meeting and decisions views.
  // They must not compete with visible cards for an official result or count
  // toward the public results-coverage gate.
  const cardRows = ((Array.isArray(cards) ? cards : []) as Array<
    Pick<SummaryCardRow, "id" | "source_item_id" | "agenda_item" | "source_url" | "created_at" | "is_published">
  >).filter((card) => card.is_published === true);
  // An upcoming meeting cannot have an official decision yet. A prefilled or
  // misdated marked agenda may contain action-like text, but the outcome parser
  // deliberately withholds it until the meeting is Past; coverage must agree.
  if (meeting.status !== "Past") {
    return {
      cardsChecked: cardRows.length,
      outcomesFound: 0,
      outcomesUpserted: 0,
      outcomesRejectedAmbiguous: 0,
      resultItemsFound: 0,
      resultItemsMatched: 0,
      resultItemsUnmatched: 0,
      resultCardsFound: 0,
      resultCardsMatched: 0,
      resultCardsUnmatched: 0,
      informationalItemsFound: 0,
      duplicateCardsDetected: 0,
      duplicateCardsResolved: 0,
      complete: true
    };
  }
  const inventory = extractMeetingOutcomeItems(meeting);
  const proposals = cardRows.flatMap((card) => {
    const outcome = extractDecisionOutcome(card, meeting);
    if (!outcome) return [];

    return [
      {
        matchedItemKey: outcome.matchedItemKey,
        matchMethod: outcome.matchMethod,
        matchScore: outcome.matchScore,
        cardCreatedAt: card.created_at,
        cardSourceUrl: card.source_url,
        cardSourceItemId: card.source_item_id,
        cardId: card.id,
        cardTitle: String(card.agenda_item || ""),
        outcome,
        row: {
          summary_card_id: card.id,
          meeting_id: meetingId,
          jurisdiction_name: jurisdiction?.name || meeting.jurisdictionName || null,
          jurisdiction_slug: jurisdiction?.slug || meeting.jurisdictionSlug || null,
          platform: jurisdiction?.platform || meeting.platform || null,
          kind: outcome.kind,
          headline: outcome.headline,
          summary: outcome.summary,
          decided_at: outcome.decidedAt,
          vote: outcome.vote,
          next_step: outcome.nextStep,
          source_url: outcome.sourceUrl,
          source_hash: outcome.sourceHash,
          source_text: outcome.sourceText,
          matched_item_key: outcome.matchedItemKey,
          match_method: outcome.matchMethod,
          match_score: outcome.matchScore
        }
      }
    ];
  });
  const minutesSourceUrls = new Set(
    meeting.documents
      .filter((document) => ["Minutes", "Accessible Minutes"].includes(document.type))
      .map((document) => document.url)
  );
  const resolved = resolveCanonicalOutcomeAssignments(proposals, minutesSourceUrls);
  if (resolved.rejectedAmbiguous > 0) {
    const selectedKeys = new Set(resolved.selected.map((proposal) => proposal.matchedItemKey));
    const rejected = proposals.filter((proposal) => !selectedKeys.has(proposal.matchedItemKey));
    options.log?.(`Ambiguous decision outcome cards for ${meeting.title}: ${JSON.stringify(
      rejected.map((proposal) => ({
        cardId: proposal.cardId,
        title: proposal.cardTitle,
        sourceItemId: proposal.cardSourceItemId,
        matchedItemKey: proposal.matchedItemKey,
        matchMethod: proposal.matchMethod,
        matchScore: proposal.matchScore,
        sourceUrl: proposal.cardSourceUrl,
        createdAt: proposal.cardCreatedAt
      }))
    )}`);
  }
  const resultCardIds = new Set(
    cardRows
      .filter((card) => cardHasOfficialResult(card, meeting, inventory.items))
      .map((card) => card.id)
  );
  const selectedCardByItem = new Map(
    resolved.selected.map((proposal) => [proposal.matchedItemKey, proposal.cardId])
  );
  for (const proposal of proposals) {
    const selectedCardId = selectedCardByItem.get(proposal.matchedItemKey);
    if (selectedCardId && selectedCardId !== proposal.cardId) {
      resultCardIds.delete(proposal.cardId);
    }
  }
  const explanations = new Map<string, { summary: string; nextStep: string | null }>();
  // Cached explanations are reused even when this run may not call the LLM
  // (budget exhausted or no provider). Otherwise a starved run would replace
  // every good explanation with rule-based copy for an unchanged result.
  const canExplainWithLlm = Boolean(
    options.explainWithLlm && hasDecisionOutcomeExplanationProvider()
  );
  // A run that persists nothing and cannot call the LLM has nothing to protect.
  if (resolved.selected.length > 0 && (canExplainWithLlm || options.persist !== false)) {
    const selectedCardIds = resolved.selected.map((proposal) => proposal.cardId);
    let cachedByCardId = new Map<string, CachedOutcomeExplanation>();

    const cachedResult = await supabase
      .from("decision_outcomes")
      .select(CACHED_OUTCOME_EXPLANATION_COLUMNS)
      .in("summary_card_id", selectedCardIds);

    if (cachedResult.error) {
      if (!isMissingOutcomeTable(cachedResult.error)) {
        options.log?.(
          `Could not inspect cached decision explanations; changed results will still be explained: ${cachedResult.error.message}`
        );
      }
    } else {
      cachedByCardId = new Map(
        ((cachedResult.data || []) as CachedOutcomeExplanation[]).map((outcome) => [
          outcome.summary_card_id,
          outcome
        ])
      );
    }

    const explanationTargets = resolved.selected.filter((proposal) => {
      const cached = cachedByCardId.get(proposal.cardId);
      const fallbackSummary = fallbackDecisionOutcomeSummary(
        proposal.cardTitle,
        proposal.outcome.headline,
        proposal.outcome.vote
      );
      if (!canReuseDecisionOutcomeExplanation(
        cached,
        proposal.outcome.sourceHash,
        fallbackSummary
      )) {
        return true;
      }
      // Rule-based copy quotes the vote. If the vote was misread and is now read
      // correctly, the saved sentence still holds the wrong one.
      if (cached!.summary!.trim() === fallbackDecisionOutcomeSummary(
        proposal.cardTitle,
        proposal.outcome.headline,
        cached!.vote
      )) {
        return true;
      }

      explanations.set(proposal.cardId, {
        summary: cached!.summary!.trim(),
        nextStep: cached!.next_step
      });
      return false;
    });

    if (explanations.size > 0) {
      options.log?.(
        `Reused ${explanations.size} unchanged decision explanation(s) without an LLM request.`
      );
    }

    try {
      if (canExplainWithLlm && explanationTargets.length > 0) {
        const generated = await generateDecisionOutcomeExplanations(
          explanationTargets.map((proposal) => ({
            id: proposal.cardId,
            title: proposal.cardTitle,
            canonicalStatus: proposal.outcome.canonicalStatus,
            canonicalHeadline: proposal.outcome.headline,
            fallbackSummary: proposal.outcome.summary,
            fallbackNextStep: proposal.outcome.nextStep,
            sourceContext: proposal.outcome.sourceContext
          })),
          { log: options.log }
        );
        for (const [cardId, explanation] of generated) {
          explanations.set(cardId, explanation);
        }
      }
    } catch (error) {
      options.log?.(
        `Decision explanation generation failed; using grounded rule-based copy: ${
          error instanceof Error ? error.message : "Unknown LLM error"
        }`
      );
    }
  }
  const generatedRows = resolved.selected.map((proposal) => {
    const explanation = explanations.get(proposal.cardId);
    return {
      ...proposal.row,
      summary:
        explanation?.summary ||
        fallbackDecisionOutcomeSummary(
          proposal.cardTitle,
          proposal.outcome.headline,
          proposal.outcome.vote
        ),
      next_step: explanation?.nextStep ?? proposal.row.next_step
    };
  });
  const { rows, superseded } = await keepCorrectedResults(supabase, generatedRows);
  options.onRows?.(rows);
  const matchedItemKeys = new Set(
    resolved.selected.map((proposal) => proposal.matchedItemKey)
  );
  const matchedResultCardIds = new Set(
    resolved.selected
      .filter((proposal) => resultCardIds.has(proposal.cardId))
      .map((proposal) => proposal.cardId)
  );
  // Some minutes expose results only under a resolution/minute-order heading,
  // outside the structured result inventory.
  const knownResultItemCount = Math.max(inventory.items.length, matchedItemKeys.size);
  const report = {
    cardsChecked: cardRows.length,
    outcomesFound: proposals.length,
    outcomesRejectedAmbiguous: resolved.rejectedAmbiguous,
    resultItemsFound: knownResultItemCount,
    resultItemsMatched: matchedItemKeys.size,
    resultItemsUnmatched: knownResultItemCount - matchedItemKeys.size,
    resultCardsFound: resultCardIds.size,
    resultCardsMatched: matchedResultCardIds.size,
    resultCardsUnmatched: resultCardIds.size - matchedResultCardIds.size,
    informationalItemsFound: inventory.informationalItemsFound,
    duplicateCardsDetected: resolved.duplicateCardsDetected,
    duplicateCardsResolved: resolved.duplicateCardsResolved,
    complete: decisionOutcomeCoverageComplete(
      resultCardIds.size,
      matchedResultCardIds.size
    )
  };

  if (rows.length === 0) {
    return {
      ...report,
      outcomesUpserted: 0,
    };
  }

  if (options.persist === false) {
    return {
      ...report,
      outcomesUpserted: 0
    };
  }

  for (const change of superseded) {
    await writeAuditLog(supabase, {
      adminEmail: "system:pipeline",
      action: ACCURACY_CORRECTION_SUPERSEDED,
      entityType: "decision_outcomes",
      entityId: change.id,
      jurisdictionSlug: jurisdiction?.slug || meeting.jurisdictionSlug,
      before: change.before,
      after: change.after
    });
    options.log?.(`Changed official text replaced a corrected result (${change.id}); it needs checking again.`);
  }

  const { data, error } = await upsertDecisionOutcomeRows(supabase, rows);

  if (isMissingOutcomeTable(error)) {
    return {
      ...report,
      outcomesUpserted: 0,
    };
  }
  if (error) {
    throw new Error(`Failed to upsert decision outcomes: ${error.message}`);
  }

  const statusesUpdated = await syncCardStatusesWithOutcomes(supabase, rows);
  if (statusesUpdated > 0) {
    options.log?.(`Updated ${statusesUpdated} card status(es) to match their official results.`);
  }

  if (options.translateWithLlm && hasTranslationProvider()) {
    const rowByCardId = new Map(rows.map((row) => [row.summary_card_id, row]));
    const persistedOutcomes = (data || []).flatMap((persisted) => {
      const row = rowByCardId.get(persisted.summary_card_id);
      return row ? [{ ...row, id: persisted.id }] : [];
    });
    try {
      const translated = await translateAndUpsertDecisionOutcomes(
        supabase,
        persistedOutcomes,
        "es",
        { log: options.log }
      );
      if (translated > 0) {
        options.log?.(`Wrote ${translated} Spanish decision outcome translation(s).`);
      }
    } catch (translationError) {
      options.log?.(
        `Decision outcome translation failed; English outcome remains available: ${
          translationError instanceof Error ? translationError.message : "Unknown translation error"
        }`
      );
    }
  }

  return {
    ...report,
    outcomesUpserted: data?.length || 0,
  };
}
