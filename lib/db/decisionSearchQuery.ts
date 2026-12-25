import type { Locale } from "@/lib/i18n";
import {
  PLACEHOLDER_PATTERN,
  PLACEHOLDER_TEXTS,
  normalizeSearchText,
  searchWords,
  searchWordsRegExp,
  type SearchWord,
  type ShortWordRule
} from "@/lib/utils/searchWords";

/**
 * Turns a decision search into PostgREST filters, so the databases do the
 * matching and only the displayed cards are downloaded. lib/utils/searchWords.ts
 * holds the rule these filters follow.
 */

const TEXT_COLUMNS = ["agenda_item", "what_is_happening", "why_it_matters"];

// who_it_affects is a text[], which has no text operators, but PostgREST can
// read one entry as text. Cards list seven at most, apart from two outliers.
const AUDIENCE_COLUMNS = Array.from({ length: 8 }, (_, index) => `who_it_affects->>${index}`);
// 99% of audience entries are shorter than this, so a longer phrase is not in one.
const LONG_AUDIENCE_ENTRY = 45;
const PLACEHOLDER_COLUMNS = ["what_is_happening", "why_it_matters", "who_it_affects->>0"];

// Filters travel in the URL. Past ~14KB in total the request fails, because the
// URL is echoed in a response header and Node rejects headers that large. This
// leaves room for the selected columns and a list of upcoming meeting ids.
const MAX_FILTER_CHARS = 6_000;

const ACCENTED: Record<string, string> = {
  a: "[aá]",
  c: "[cç]",
  e: "[eé]",
  i: "[ií]",
  n: "[nñ]",
  o: "[oó]",
  u: "[uúü]"
};

type PatternStyle = {
  /** What stands in for a letter that may be stored with an accent. */
  letter: (letter: string) => string;
  /** Whether words before the last may be longer than typed. */
  longerWords: boolean;
};

const EXACT: PatternStyle = { letter: (letter) => ACCENTED[letter] || letter, longerWords: true };
// Shorter stand-ins for long phrases. They can also match a close variant
// ("authorizing" for "authorize"), which a phrase this long makes harmless.
const anyLetter = (letter: string) => (ACCENTED[letter] ? "." : letter);
const COMPACT: PatternStyle = { letter: anyLetter, longerWords: true };
const SHORTEST: PatternStyle = { letter: anyLetter, longerWords: false };

/** The same matches as searchWordsRegExp, in PostgreSQL's syntax for stored text. */
function searchPattern(words: readonly SearchWord[], style: PatternStyle) {
  const parts = words.map(({ forms, ending }, index) => {
    // Forms hold only letters, digits and spaces, so nothing needs escaping.
    const [first, ...others] = forms.map((form) =>
      form.split(" ").map((word) => [...word].map(style.letter).join("")).join("\\W+")
    );
    const form = others.length > 0 ? `(${[first, ...others].join("|")})` : first;
    const isLast = index === words.length - 1;
    if (ending === "any") return isLast || !style.longerWords ? form : `${form}\\w*`;
    return `${form}${ending === "plural" ? "(e?s)?" : ""}${isLast ? "\\M" : ""}`;
  });
  return `\\m${parts.join("\\W+")}`;
}

const quoted = (pattern: string) => `"${pattern.replaceAll("\\", "\\\\")}"`;

function anyColumnMatches(columns: readonly string[], pattern: string, skipPlaceholders: boolean) {
  return columns
    .map((column) => {
      const matches = `${column}.imatch.${quoted(pattern)}`;
      return skipPlaceholders && PLACEHOLDER_COLUMNS.includes(column)
        ? `and(${matches},${column}.not.imatch.${quoted(PLACEHOLDER_PATTERN)})`
        : matches;
    })
    .join(",");
}

export type DecisionSearchFilters = {
  /** An `or` filter over the text shown on a card. */
  text: string;
  /** In other languages, a smaller `or` filter for cards not translated yet. */
  untranslatedText: string | null;
};

/** Null when there is nothing to search for, which matches every card. */
export function decisionSearchFilters(
  search: string,
  locale: Locale,
  shortWords: ShortWordRule = "whole"
): DecisionSearchFilters | null {
  const words = searchWords(search, shortWords);
  if (words.length === 0) return null;

  // Only a few searches can match a placeholder; the rest skip the extra check.
  const skipPlaceholders = PLACEHOLDER_TEXTS.some((text) =>
    searchWordsRegExp(words).test(normalizeSearchText(text))
  );
  const build = (style: PatternStyle, columns: readonly string[]): DecisionSearchFilters => {
    const pattern = searchPattern(words, style);
    return {
      text: anyColumnMatches(columns, pattern, skipPlaceholders),
      untranslatedText:
        locale === "en" ? null : anyColumnMatches(TEXT_COLUMNS, pattern, skipPlaceholders)
    };
  };
  const everyColumn = [...TEXT_COLUMNS, ...AUDIENCE_COLUMNS];
  const fits = ({ text, untranslatedText }: DecisionSearchFilters) =>
    encodeURIComponent(text + (untranslatedText || "")).length <= MAX_FILTER_CHARS;

  return (
    [
      build(EXACT, everyColumn),
      ...(normalizeSearchText(search).length > LONG_AUDIENCE_ENTRY ? [build(EXACT, TEXT_COLUMNS)] : []),
      build(COMPACT, everyColumn),
      build(SHORTEST, everyColumn)
    ].find(fits) || build(SHORTEST, TEXT_COLUMNS)
  );
}
