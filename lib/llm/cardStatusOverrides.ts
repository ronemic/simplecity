import type { SimpleCityCard, SimpleCitySummary } from "@/lib/types";

/**
 * Replaces card statuses without touching any other text. `statusFor` returns
 * the status a card should carry; returning the current one leaves it alone.
 */
export function overrideCardStatuses(
  summary: SimpleCitySummary,
  statusFor: (card: SimpleCityCard) => string
): SimpleCitySummary {
  const changed = new Map<number, string>();
  const cards = summary.cards.map((card, index) => {
    const status = statusFor(card);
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
