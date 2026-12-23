import type { AgendaItem, PrimeGovDocument, PrimeGovMeeting } from "@/lib/types";

export function uniqueSourceItemIds(items: AgendaItem[]) {
  const counts = new Map<string, number>();
  for (const item of items) {
    const id = String(item.externalId || "").trim();
    if (id) counts.set(id, (counts.get(id) || 0) + 1);
  }

  return new Set(
    Array.from(counts.entries()).flatMap(([id, count]) => count === 1 ? [id] : [])
  );
}

/** Agenda items read from an sf.gov agenda PDF rather than from Legistar. */
export const SFGOV_ITEM_ID_PREFIX = "sfgov-item-";
export const SFGOV_ORIGIN = "https://www.sf.gov";

const SAN_FRANCISCO_MINUTES_ORIGINS = [SFGOV_ORIGIN, "https://sfgov.legistar.com"];

/** A San Francisco meeting's own minutes. sf.gov and Legistar host the same PDFs. */
export function isSanFranciscoMinutes(
  document: Pick<PrimeGovDocument, "type" | "url" | "isAgendaItemAttachment">
) {
  return document.type === "Minutes" && !document.isAgendaItemAttachment &&
    SAN_FRANCISCO_MINUTES_ORIGINS.some((origin) => document.url?.startsWith(`${origin}/`));
}

/**
 * San Francisco minutes name items by file number and never by agenda number.
 * Their actions are copied onto the items beforehand, so a card's own item is
 * the only place its result can come from: searching the text or comparing
 * titles would return another item's motion.
 */
export function resultsComeOnlyFromOwnItem(meeting: Pick<PrimeGovMeeting, "items" | "documents">) {
  return Boolean(meeting.items?.some((item) => item.externalId?.startsWith(SFGOV_ITEM_ID_PREFIX))) ||
    meeting.documents.some(isSanFranciscoMinutes);
}
