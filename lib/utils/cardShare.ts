import { getJurisdictionDisplayLabel, toPublicJurisdictionSlug } from "@/lib/config/jurisdictions";
import type { Locale } from "@/lib/i18n";
import type { SummaryCardRow } from "@/lib/types";
import { publicAgendaTitle } from "@/lib/utils/civicPriority";
import { formatDisplayDate } from "@/lib/utils/date";
import { displayMeetingType } from "@/lib/utils/meetingDisplay";
import { getHighlightExcerpt } from "@/lib/utils/highlightText";
import { matchesSearch, type ShortWordRule } from "@/lib/utils/searchWords";
import { normalizeSummaryPoints, summaryPointsText } from "@/lib/utils/summaryPoints";

export function cardSharePath(cardId: string) {
  return `/cards/${encodeURIComponent(cardId)}`;
}

export function cardShareTitle(card: SummaryCardRow, locale: "en" | "es" = "en") {
  return publicAgendaTitle(card, locale);
}

export function cardShareDescription(card: SummaryCardRow, locale: Locale = "en") {
  const summary = summaryPointsText(card.what_is_happening) || String(card.why_it_matters || "").trim();

  return summary || (locale === "es"
    ? "Un resumen en lenguaje claro de una decisión del gobierno local."
    : "An easy-to-understand, source-linked summary of a local government decision.");
}

export function cardSummaryPoints(card: SummaryCardRow, locale: Locale = "en") {
  const fallback = locale === "es"
    ? "No indicado en el documento fuente."
    : "Not listed in the source document.";
  const points = normalizeSummaryPoints(card.what_is_happening).slice(0, 3);
  return points.length > 0 ? points : [fallback];
}

export function cardPreviewText(
  card: SummaryCardRow,
  locale: Locale = "en",
  highlight?: string,
  shortWords?: ShortWordRule
) {
  const points = cardSummaryPoints(card, locale);
  const fallback = locale === "es"
    ? "No indicado en el documento fuente."
    : "Not listed in the source document.";
  const defaultPreview = points[0] === fallback ? null : points[0];
  const query = highlight?.trim();

  if (!query || matchesSearch(publicAgendaTitle(card, locale), query, shortWords)) {
    return defaultPreview;
  }

  return [summaryPointsText(card.what_is_happening), card.why_it_matters]
    .map((text) => getHighlightExcerpt(text, query, undefined, shortWords))
    .find(Boolean) || defaultPreview;
}

export function cardJurisdictionLabel(card: SummaryCardRow, locale: Locale = "en") {
  return getJurisdictionDisplayLabel(
    card.jurisdiction_slug || card.meetings?.jurisdiction_slug || card.jurisdiction_name,
    locale
  );
}

export function cardGroupLabel(card: SummaryCardRow, locale: Locale = "en") {
  if (!card.meetings) {
    return locale === "es" ? "Grupo no indicado" : "Group not listed";
  }

  return displayMeetingType(
    card.meetings,
    locale === "es" ? "Grupo no indicado" : "Group not listed",
    locale
  );
}

export function cardMeetingDate(card: SummaryCardRow, locale: Locale = "en") {
  return formatDisplayDate(
    card.meetings?.date_text,
    card.meetings?.meeting_datetime,
    card.meetings?.time_text,
    locale
  );
}

export function cardMeetingPath(card: SummaryCardRow) {
  if (!card.meetings?.id) return null;
  const rawJurisdiction = card.meetings.jurisdiction_slug || card.jurisdiction_slug;
  const jurisdiction = rawJurisdiction
    ? toPublicJurisdictionSlug(rawJurisdiction as Parameters<typeof toPublicJurisdictionSlug>[0])
    : null;

  return `/meetings/${card.meetings.id}${jurisdiction ? `?jurisdiction=${jurisdiction}` : ""}`;
}
