import type { CardStatus } from "@/lib/cardStatus";

/**
 * A platform's structured action and result fields are authoritative about what
 * happened to an item. Cards must not describe a pending action for an item the
 * record already shows as withdrawn or decided.
 *
 * Every pattern is matched against the short structured fields only, never
 * against attachment prose: an item may lawfully approve a withdrawal of funds,
 * and a staff report may discuss a withdrawn application from another matter.
 */
const WITHDRAWN_ITEM_PATTERN =
  /^\s*(?:item\s+)?withdrawn\b|^\s*withdrawn from (?:the )?(?:agenda|calendar|consideration)\b/i;
const CONTINUED_RESULT_PATTERN = /^\s*(?:continued|postponed|tabled|deferred|referred)\b/i;
const APPROVED_RESULT_PATTERN =
  /^\s*(?:motion\s+)?(?:pass(?:ed)?|adopted|approved|carried|accepted|authorized)\b/i;
const FAILED_RESULT_PATTERN =
  /^\s*(?:motion\s+)?(?:fail(?:ed)?|denied|rejected|defeated)\b/i;
const NO_ACTION_RESULT_PATTERN = /^\s*no action(?: taken)?\b/i;
/**
 * Legistar records a continuance as action "CONTINUED" with result "Pass": the
 * motion to continue passed, not the item.
 */
const CONTINUED_ACTION_PATTERN = /^\s*(?:continued|postponed|tabled|deferred)\b/i;
/** San Francisco flags "MEETING RECESSED" as "Pass"; the item was not voted on. */
const MEETING_RECESSED_ACTION_PATTERN = /^\s*meeting\s+recessed\b/i;
/**
 * "DISAPPROVED | Pass" means the motion to turn the item down passed, and
 * "REFERRED | Pass" or "FILED | Pass" that the body sent the item elsewhere or
 * closed it. "Pass" describes the motion; none of these approved the item.
 */
const DISAPPROVED_ACTION_PATTERN = /^\s*disapproved\b/i;
const NOT_DECIDED_ACTION_PATTERN =
  /^\s*(?:(?:re-?)?referred|(?:(?:heard|received)\s+and\s+)?filed)\b/i;

export type OfficialItemAction = {
  action?: string | null;
  result?: string | null;
};

export type OfficialItemSignal =
  | "withdrawn"
  | "continued"
  | "approved"
  | "failed"
  | "no_action"
  | "not_decided";

export function officialItemStatusSignal(
  official: OfficialItemAction
): OfficialItemSignal | null {
  const action = String(official.action || "").trim();
  const result = String(official.result || "").trim();

  if (WITHDRAWN_ITEM_PATTERN.test(action) || WITHDRAWN_ITEM_PATTERN.test(result)) {
    return "withdrawn";
  }
  // A recessed item waits for the reconvened meeting, as extractDecisionOutcome
  // also classifies it.
  if (
    CONTINUED_RESULT_PATTERN.test(result) ||
    CONTINUED_ACTION_PATTERN.test(action) ||
    MEETING_RECESSED_ACTION_PATTERN.test(action)
  ) {
    return "continued";
  }
  if (FAILED_RESULT_PATTERN.test(result)) return "failed";
  if (NO_ACTION_RESULT_PATTERN.test(result)) return "no_action";
  if (DISAPPROVED_ACTION_PATTERN.test(action)) return "failed";
  if (APPROVED_RESULT_PATTERN.test(result) || /\bmotion passed\b/i.test(action)) {
    return NOT_DECIDED_ACTION_PATTERN.test(action) ? "not_decided" : "approved";
  }
  return null;
}

/** Statuses that tell a reader the body has not acted yet. */
export const PENDING_CARD_STATUSES = new Set<string>(["Upcoming vote", "Under discussion"]);

/** A withdrawn item was never acted on, so none of these may stand. */
export const ACTED_ON_CARD_STATUSES = new Set<string>([
  "Upcoming vote",
  "Under discussion",
  "Routine approval",
  "Passed"
]);

/**
 * The status a card should carry given the official record. Returns null when the
 * record shows nothing decided, leaving the normal pending statuses in place.
 *
 * "failed", "no action" and "not decided" all map to Information only: the fixed
 * status list has no defeated or referred state, and Information only is the only
 * member that does not imply the item is still pending or that it succeeded.
 */
export function cardStatusForOfficialItem(official: OfficialItemAction): CardStatus | null {
  switch (officialItemStatusSignal(official)) {
    case "withdrawn":
      return "Cancelled";
    case "continued":
      return "Tabled";
    case "approved":
      return "Passed";
    case "failed":
    case "no_action":
    case "not_decided":
      return "Information only";
    default:
      return null;
  }
}

/**
 * The card's own status, corrected where the official record contradicts it. A
 * result only counts once the meeting is over: a marked agenda can carry
 * action-like text before anyone has voted.
 */
export function correctedCardStatus(
  status: string,
  official: OfficialItemAction,
  meetingStatus?: string | null
): string {
  const recorded = cardStatusForOfficialItem(official);
  if (!recorded) return status;
  if (recorded === "Cancelled") return ACTED_ON_CARD_STATUSES.has(status) ? recorded : status;
  if (meetingStatus !== "Past") return status;
  return PENDING_CARD_STATUSES.has(status) || status === "Passed" ? recorded : status;
}

/** Any wording that could record a decision, including a marked agenda's. */
const RECORDED_DECISION_PATTERN =
  /\b(?:pass(?:ed|es)|approved|adopted|carried|accepted|authorized|confirmed|awarded|appointed|granted|ratified|enacted|unanimous(?:ly)?|ayes?)\b/i;
/** Any wording that could record that an item was put off or taken off the agenda. */
const RECORDED_DELAY_PATTERN =
  /\b(?:continued|postponed|tabled|deferred|recessed|rescheduled|withdrawn|removed|pulled|cancell?ed)\b/i;

/**
 * "Passed" and "Tabled" tell a reader what the body did. True when neither the
 * item's official fields nor the text the status was chosen from shows it.
 */
export function claimsUnrecordedResult(status: string, official: OfficialItemAction, sourceText: string) {
  if (status !== "Passed" && status !== "Tabled") return false;
  if (officialItemStatusSignal(official)) return false;
  return !(status === "Passed" ? RECORDED_DECISION_PATTERN : RECORDED_DELAY_PATTERN).test(sourceText);
}

const CLOSED_SESSION_SECTION = /\bclosed session\b/i;
// "Reconvene Open Session and Report Out Action Taken in Closed Session" and
// "Public Comment on Closed Session Items" happen in public.
const PUBLIC_SECTION = /\bopen session\b|\breport(?:s|ed|ing)?\s+out\b|\bpublic comments?\b/i;

/** An item the body takes up in closed session, judged from its agenda section. */
export function isClosedSessionAgendaItem(item: { itemType?: string | null }) {
  const section = String(item.itemType || "");
  return CLOSED_SESSION_SECTION.test(section) && !PUBLIC_SECTION.test(section);
}

/**
 * The public never sees a closed-session vote: the body deliberates privately
 * and reports any action afterward. A card must not promise residents an
 * upcoming vote or a routine approval they could watch.
 */
export function closedSessionCardStatus(status: string): string {
  return status === "Upcoming vote" || status === "Routine approval" ? "Under discussion" : status;
}
