import type { Locale } from "@/lib/i18n";
import { decisionSearchTokens } from "@/lib/utils/decisionFilters";

/**
 * Turns a decision search into PostgREST filters, so the databases do the
 * matching and only the displayed cards are downloaded.
 *
 * The rule is normalizedTextMatchesSearchTokens': the search words appear as
 * consecutive words, each one anywhere inside its word, ignoring case, accents
 * and punctuation. Numbers match whole ("4" does not find "24").
 */

const TEXT_COLUMNS = ["agenda_item", "what_is_happening", "why_it_matters"];

// who_it_affects is a text[], which has no text operators, but PostgREST can
// read one entry as text. Cards list seven at most, apart from two outliers.
const AUDIENCE_COLUMNS = Array.from({ length: 8 }, (_, index) => `who_it_affects->>${index}`);
// 99% of audience entries are shorter than this, so a longer phrase is not in one.
const LONG_AUDIENCE_ENTRY = 45;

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
  /** Whether words in the middle of the phrase may be partial. */
  partialWords: boolean;
};

const EXACT: PatternStyle = { letter: (letter) => ACCENTED[letter] || letter, partialWords: true };
// Shorter stand-ins for long phrases. They can also match a close variant
// ("authorizing" for "authorize"), which a phrase this long makes harmless.
const anyLetter = (letter: string) => (ACCENTED[letter] ? "." : letter);
const COMPACT: PatternStyle = { letter: anyLetter, partialWords: true };
const SHORTEST: PatternStyle = { letter: anyLetter, partialWords: false };

function searchPattern(tokens: readonly string[], style: PatternStyle) {
  const isNumber = (token: string) => /^\d+$/u.test(token);
  const partial = (token: string) => (style.partialWords && !isNumber(token) ? "\\w*" : "");

  // Tokens hold only letters and digits, so nothing in them needs escaping.
  return tokens.reduce((pattern, token, index) => {
    const word = [...token].map(style.letter).join("");
    const before = index > 0
      ? `${partial(tokens[index - 1])}\\W+${partial(token)}`
      : isNumber(token) ? "\\m" : "";
    const after = index === tokens.length - 1 && isNumber(token) ? "\\M" : "";
    return `${pattern}${before}${word}${after}`;
  }, "");
}

function anyColumnMatches(columns: readonly string[], pattern: string) {
  const value = `"${pattern.replaceAll("\\", "\\\\")}"`;
  return columns.map((column) => `${column}.imatch.${value}`).join(",");
}

export type DecisionSearchFilters = {
  /** An `or` filter over the text shown on a card. */
  text: string;
  /** In other languages, a smaller `or` filter for cards not translated yet. */
  untranslatedText: string | null;
};

/** Null when the search has no letters or digits, which matches every card. */
export function decisionSearchFilters(search: string, locale: Locale): DecisionSearchFilters | null {
  const tokens = decisionSearchTokens(search);
  if (tokens.length === 0) return null;

  const build = (style: PatternStyle, columns: readonly string[]): DecisionSearchFilters => {
    const pattern = searchPattern(tokens, style);
    return {
      text: anyColumnMatches(columns, pattern),
      untranslatedText: locale === "en" ? null : anyColumnMatches(TEXT_COLUMNS, pattern)
    };
  };
  const everyColumn = [...TEXT_COLUMNS, ...AUDIENCE_COLUMNS];
  const fits = ({ text, untranslatedText }: DecisionSearchFilters) =>
    encodeURIComponent(text + (untranslatedText || "")).length <= MAX_FILTER_CHARS;

  return (
    [
      build(EXACT, everyColumn),
      ...(tokens.join(" ").length > LONG_AUDIENCE_ENTRY ? [build(EXACT, TEXT_COLUMNS)] : []),
      build(COMPACT, everyColumn),
      build(SHORTEST, everyColumn)
    ].find(fits) || build(SHORTEST, TEXT_COLUMNS)
  );
}
