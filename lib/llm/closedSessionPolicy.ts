import { overrideCardStatuses } from "@/lib/llm/cardStatusOverrides";
import type { LlmReadyMeeting, SimpleCitySummary } from "@/lib/types";
import { closedSessionCardStatus, isClosedSessionAgendaItem } from "@/lib/utils/officialItemStatus";

/** Applies the closed-session status rule to every card tied to a closed-session item. */
export function applyClosedSessionStatusPolicy(
  meeting: Pick<LlmReadyMeeting, "items">,
  summary: SimpleCitySummary
): SimpleCitySummary {
  const closedItemIds = new Set(
    (meeting.items || []).filter(isClosedSessionAgendaItem).map((item) => item.externalId)
  );
  if (closedItemIds.size === 0) return summary;

  return overrideCardStatuses(summary, (card) =>
    card.sourceItemId && closedItemIds.has(card.sourceItemId)
      ? closedSessionCardStatus(card.status)
      : card.status
  );
}
