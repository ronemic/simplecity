import type { CardStatus } from "@/lib/cardStatus";
import type { DecisionOutcome } from "@/lib/types";
import { PENDING_CARD_STATUSES } from "@/lib/utils/officialItemStatus";

const MIN_TITLE_MATCH_SCORE = 0.9;
/** A page header ("... Regular Meeting Approved Minutes") is not a vote. */
const MINUTES_PAGE_HEADER = /\bmeeting\s+approved\s+minutes\b/i;
/**
 * The quoted record must be an action or a vote. Minutes also use these words in
 * prose and page headers: "a resolution adopted in 2019", "continued improvement
 * of the park", "Page 12 of 12 Continued Public Comment".
 */
const APPROVAL_RECORD =
  /^(?:finally\s+)?(?:approved|adopted|passed|accepted|authorized|confirmed)\b|\|\s*pass(?:ed)?\s*$|\b(?:mover|moved|motion|ayes|unanimous(?:ly)?)\b|\bvote\s*:/i;
const CONTINUANCE_RECORD =
  /^(?:continued|tabled|postponed|deferred|meeting\s+recessed)\b|\b(?:item|hearing|matter)\s+was\s+(?:continued|tabled|postponed|deferred)\b|\b(?:continued|tabled|postponed|deferred)\s+(?:the|this)\s+(?:item|hearing|matter)\b/i;

export type StoredOutcomeForStatus = Pick<DecisionOutcome, "kind" | "headline"> & {
  source_text?: string | null;
  match_method?: string | null;
  match_score?: number | null;
};

/**
 * The status a stored card should carry given its recorded result, or null to
 * leave it alone.
 *
 * Only clear final results count. Committee motions, recommendations, referrals,
 * filings and rejections have no status of their own, so those cards keep theirs
 * and the public badge shows the result instead (statusSummary in SummaryCard).
 */
export function cardStatusForOutcome(
  currentStatus: string | null | undefined,
  outcome: StoredOutcomeForStatus
): CardStatus | null {
  // Fuzzy title matches sometimes carry another item's result. Copying one into
  // the card's status would spread the mistake.
  if (outcome.match_method === "title" && Number(outcome.match_score) < MIN_TITLE_MATCH_SCORE) {
    return null;
  }
  const record = String(outcome.source_text || "").trim();
  if (MINUTES_PAGE_HEADER.test(record)) return null;

  const status = String(currentStatus || "");
  const pending = PENDING_CARD_STATUSES.has(status);
  const approved =
    outcome.kind === "approved" ||
    // "Amended" and "Amended in committee" do not say the item was approved.
    (outcome.kind === "amended" && /^approved with amendments\b/i.test(outcome.headline));
  if (approved) return pending && APPROVAL_RECORD.test(record) ? "Passed" : null;
  if (
    outcome.kind === "continued" &&
    !/^referred\b/i.test(outcome.headline) &&
    CONTINUANCE_RECORD.test(record)
  ) {
    return pending || status === "Passed" ? "Tabled" : null;
  }
  return null;
}
