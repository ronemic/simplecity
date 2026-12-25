import { OFFICIAL_SOURCE_FALLBACK_REASONS } from "@/lib/utils/summaryFallback";

/**
 * The one rule for what a search matches, shared by the decision list and map
 * (as database filters, see lib/db/decisionSearchQuery.ts), the meeting search
 * and the highlighting:
 *
 * - The search words appear next to each other, in order. Case, accents and
 *   punctuation do not matter.
 * - A word matches from its start: "rent" finds "rental" but not "parent".
 * - Words of three letters or fewer match whole or as a plural, because too
 *   many longer words start with them: "bus" finds "buses" but not "business".
 * - Numbers match whole: "4" does not find "24".
 */

export function normalizeSearchText(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export type SearchWord = {
  /** Any of these may appear; a form can be more than one word. */
  forms: string[];
  /** What may follow the form within the same word. */
  ending: "none" | "plural" | "any";
};

/**
 * How words of three letters or fewer match. "start" suits short lists filtered
 * while typing, where "jan" has to find January. "unfinished-last" treats only
 * the last word that way.
 */
export type ShortWordRule = "whole" | "unfinished-last" | "start";

const SHORT_WORD_LENGTH = 3;

// publicAgendaTitle rewords official titles, which are what gets searched.
const OFFICIAL_WORDING: Record<string, string> = { temporary: "ad hoc" };

/** "2026-27" and "2026-2027" are the same fiscal year. */
function numberForms(token: string, previous: string | undefined) {
  if (!previous || !/^(?:19|20)\d\d$/.test(previous)) return [token];
  const nextYear = String(Number(previous) + 1);
  const shortNextYear = nextYear.slice(2);
  return token === nextYear || token === shortNextYear ? [nextYear, shortNextYear] : [token];
}

/** Empty when there is nothing to search for, which matches everything. */
export function searchWords(search: string, shortWords: ShortWordRule = "whole"): SearchWord[] {
  const tokens = normalizeSearchText(search).split(" ").filter(Boolean);
  // A single letter is the start of typing a word, not a search.
  if (shortWords !== "start" && tokens.length === 1 && /^[a-z]$/.test(tokens[0])) return [];

  return tokens.map((token, index): SearchWord => {
    if (/^\d+$/.test(token)) return { forms: numberForms(token, tokens[index - 1]), ending: "none" };

    const isUnfinished =
      shortWords === "start" || (shortWords === "unfinished-last" && index === tokens.length - 1);
    if (token.length <= SHORT_WORD_LENGTH && !isUnfinished) {
      return { forms: [token], ending: token.length > 1 ? "plural" : "none" };
    }
    const official = OFFICIAL_WORDING[token];
    return { forms: official ? [token, official] : [token], ending: "any" };
  });
}

/**
 * Finds the words in text from normalizeSearchText. A match starts with the
 * space before it, except at the start of the text, and ends where the typed
 * part of the last word does.
 */
export function searchWordsRegExp(words: readonly SearchWord[]) {
  const endings = { none: "", plural: "(?:e?s)?", any: "[^ ]*" };
  const pattern = words.map(({ forms, ending }, index) => {
    const form = `(?:${forms.join("|")})`;
    if (index < words.length - 1) return form + endings[ending];
    return ending === "any" ? form : `${form}${endings[ending]}(?= |$)`;
  });
  return new RegExp(`(?:^| )${pattern.join(" ")}`, "gu");
}

export function matchesSearch(value: string, search: string, shortWords?: ShortWordRule) {
  const words = searchWords(search, shortWords);
  return words.length === 0 || normalizeSearchText(value).search(searchWordsRegExp(words)) !== -1;
}

// Shown in place of a summary. They say nothing about the decision, so finding
// "document" or "official" in them is not a match.
export const PLACEHOLDER_TEXTS = [
  "Not listed in the source document.",
  "No indicado en el documento fuente.",
  ...OFFICIAL_SOURCE_FALLBACK_REASONS.keys()
];

/** Recognizes every placeholder. Kept to syntax PostgreSQL also understands. */
export const PLACEHOLDER_PATTERN =
  "^(not? listed|no indicado|no hay impacto)[^.]*(source document|documento fuente)[.]$" +
  "|official agenda (text|item) is|(texto|punto) de la agenda oficial";
const placeholder = new RegExp(PLACEHOLDER_PATTERN, "i");

export function isPlaceholderText(value: string) {
  return placeholder.test(value.trim());
}
