import { CATEGORIES, CATEGORY_DEFINITIONS, type CategoryName } from "@/lib/constants";
import type { SummaryCardRow } from "@/lib/types";
import { publicAgendaTitle } from "@/lib/utils/civicPriority";
import {
  isPlaceholderText,
  normalizeSearchText,
  searchWords,
  searchWordsRegExp
} from "@/lib/utils/searchWords";
import { normalizeSummaryPoints } from "@/lib/utils/summaryPoints";
import {
  matchesDecisionResultFilter,
  type DecisionResultFilter
} from "@/lib/utils/decisionResultFilter";

export function categoryFromSlug(
  slug: string | null | undefined,
  categories: readonly CategoryName[] = CATEGORIES
): CategoryName | undefined {
  return categories.find((category) => CATEGORY_DEFINITIONS[category].slug === slug);
}

export const DECISION_PERIODS = ["upcoming", "past"] as const;
export type DecisionPeriod = (typeof DECISION_PERIODS)[number];

export function decisionPeriodFromParam(value: string | null | undefined): DecisionPeriod | undefined {
  return DECISION_PERIODS.find((period) => period === value);
}

/**
 * "upcoming" is calendar order; "newest" is the latest meeting date first.
 * Also the order the sort buttons appear in on every page.
 */
export const DECISION_SORTS = ["upcoming", "newest"] as const;
export type DecisionSort = (typeof DECISION_SORTS)[number];

export function decisionSortFromParam(value: string | null | undefined): DecisionSort | undefined {
  return DECISION_SORTS.find((sort) => sort === value);
}

/**
 * Expects `card.meetings.status` to already be the effective status (see
 * withEffectiveMeetingStatus). The paged database query mirrors this rule.
 */
export function matchesDecisionPeriod(card: SummaryCardRow, period?: DecisionPeriod) {
  if (period === "upcoming") {
    return card.status === "Upcoming vote" || card.meetings?.status === "Upcoming";
  }
  if (period === "past") return card.meetings?.status === "Past";
  return true;
}

/**
 * The text a reader can see on a card, normalized for search. The site searches
 * in the database (lib/db/decisionSearchQuery.ts), which follows the same rule.
 */
export function normalizedDecisionSearchFields(card: SummaryCardRow) {
  return [
    publicAgendaTitle(card),
    ...normalizeSummaryPoints(card.what_is_happening),
    card.why_it_matters,
    ...(card.who_it_affects || [])
  ]
    .map((field) => String(field || ""))
    .filter((field) => field && !isPlaceholderText(field))
    .map(normalizeSearchText);
}

export function matchesDecisionFilters(
  card: SummaryCardRow,
  search: string,
  category?: CategoryName,
  result?: DecisionResultFilter
) {
  if (category && !(card.category_tags || []).includes(category)) return false;
  if (!matchesDecisionResultFilter(card, result)) return false;
  if (!search) return true;

  const words = searchWords(search);
  return (
    words.length === 0 ||
    normalizedDecisionSearchFields(card).some((field) => field.search(searchWordsRegExp(words)) !== -1)
  );
}
