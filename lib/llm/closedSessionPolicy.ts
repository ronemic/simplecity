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

  const changed = new Map<number, string>();
  const cards = summary.cards.map((card, index) => {
    if (!card.sourceItemId || !closedItemIds.has(card.sourceItemId)) return card;
    const status = closedSessionCardStatus(card.status);
    if (status === card.status) return card;
    changed.set(index, status);
    return { ...card, status };
  });
  if (changed.size === 0) return summary;

  const es = summary.translations?.es;
  return {
    ...summary,
    cards,
    translations: es
      ? {
          ...summary.translations,
          es: {
            ...es,
            // Spanish cards keep the English status value; the UI translates it.
            cards: es.cards.map((card, index) =>
              card && changed.has(index) ? { ...card, status: changed.get(index)! } : card
            )
          }
        }
      : summary.translations
  };
}
