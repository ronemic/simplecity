import { overrideCardStatuses } from "@/lib/llm/cardStatusOverrides";
import type { LlmReadyMeeting, SimpleCitySummary } from "@/lib/types";
import { correctedCardStatus, type OfficialItemAction } from "@/lib/utils/officialItemStatus";

/**
 * Makes each card's status agree with the result recorded for its own item. Topic
 * verification is a second model call that may replace a status the validator
 * already checked, so this runs after it.
 */
export function applyOfficialStatusPolicy(
  meeting: Pick<LlmReadyMeeting, "items" | "status">,
  summary: SimpleCitySummary
): SimpleCitySummary {
  const officialById = new Map<string, OfficialItemAction>(
    (meeting.items || []).map((item) => [
      item.externalId,
      {
        action: item.action || item.recommendedAction,
        result: item.result || item.status
      }
    ])
  );

  return overrideCardStatuses(summary, (card) => {
    const official = card.sourceItemId ? officialById.get(card.sourceItemId) : null;
    return official ? correctedCardStatus(card.status, official, meeting.status) : card.status;
  });
}
