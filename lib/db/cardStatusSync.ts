import type { SupabaseClient } from "@supabase/supabase-js";
import type { CardStatus } from "@/lib/cardStatus";
import { summaryCardTranslationFingerprint } from "@/lib/db/translationFingerprint";
import {
  cardStatusForOutcome,
  type StoredOutcomeForStatus
} from "@/lib/outcomes/cardStatusFromOutcome";
import type { SummaryCardRow } from "@/lib/types";

const STATUS_SYNC_CARD_COLUMNS =
  "id,agenda_item,what_is_happening,why_it_matters,who_it_affects,status,comment_window_opens,comment_window_closes,how_to_act_attend,how_to_act_email,how_to_act_submit_comment";
// Keeps an id filter well inside the request URL limit.
const CARD_ID_BATCH = 100;

type StatusSyncCard = Parameters<typeof summaryCardTranslationFingerprint>[0] &
  Pick<SummaryCardRow, "id">;

export type OutcomeForStatusSync = StoredOutcomeForStatus & { summary_card_id: string };

export type CardStatusChange = {
  card: StatusSyncCard;
  outcome: OutcomeForStatusSync;
  from: string;
  to: CardStatus;
};

/** Cards whose stored status contradicts their recorded result. Reads only. */
export async function findCardStatusChanges(
  supabase: SupabaseClient,
  outcomes: OutcomeForStatusSync[]
): Promise<CardStatusChange[]> {
  const outcomeByCardId = new Map(outcomes.map((outcome) => [outcome.summary_card_id, outcome]));
  const ids = [...outcomeByCardId.keys()];
  const changes: CardStatusChange[] = [];
  for (let start = 0; start < ids.length; start += CARD_ID_BATCH) {
    const { data, error } = await supabase
      .from("summary_cards")
      .select(STATUS_SYNC_CARD_COLUMNS)
      .in("id", ids.slice(start, start + CARD_ID_BATCH));
    if (error) throw new Error(`Failed to load cards for the status sync: ${error.message}`);
    for (const card of (data || []) as unknown as StatusSyncCard[]) {
      const outcome = outcomeByCardId.get(card.id)!;
      const to = cardStatusForOutcome(card.status, outcome);
      if (to && to !== card.status) {
        changes.push({ card, outcome, from: String(card.status), to });
      }
    }
  }
  return changes;
}

/**
 * Writes one status change. Returns false, writing nothing, when the card's
 * status moved after it was read.
 */
export async function applyCardStatusChange(
  supabase: SupabaseClient,
  change: CardStatusChange
): Promise<boolean> {
  const { card, from, to } = change;
  const { data, error } = await supabase
    .from("summary_cards")
    .update({ status: to })
    .eq("id", card.id)
    .eq("status", from)
    .select("id");
  if (error) throw new Error(`Failed to update the status of card ${card.id}: ${error.message}`);
  if (data?.length !== 1) return false;

  // Status is not translated text, but it is part of the fingerprint that marks a
  // translation as current. Carry it, or Spanish readers fall back to English.
  const { error: translationError } = await supabase
    .from("summary_card_translations")
    .update({
      status: to,
      source_fingerprint: summaryCardTranslationFingerprint({ ...card, status: to })
    })
    .eq("summary_card_id", card.id)
    .eq("source_fingerprint", summaryCardTranslationFingerprint(card));
  if (translationError) {
    throw new Error(`Failed to carry translations of card ${card.id}: ${translationError.message}`);
  }
  return true;
}

/** Makes card statuses agree with results that were just recorded. */
export async function syncCardStatusesWithOutcomes(
  supabase: SupabaseClient,
  outcomes: OutcomeForStatusSync[]
) {
  let updated = 0;
  for (const change of await findCardStatusChanges(supabase, outcomes)) {
    if (await applyCardStatusChange(supabase, change)) updated += 1;
  }
  return updated;
}
