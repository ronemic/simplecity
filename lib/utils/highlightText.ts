import { searchWords, searchWordsRegExp, type ShortWordRule } from "@/lib/utils/searchWords";

export type HighlightSegment = {
  text: string;
  isMatch: boolean;
};

type HighlightRange = {
  start: number;
  end: number;
};

function comparableText(value: string) {
  const characters: string[] = [];
  const sourceIndexes: number[] = [];

  for (let index = 0; index < value.length; index += 1) {
    const normalizedCharacters = value[index]
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]/gu);

    if (!normalizedCharacters) {
      if (characters.at(-1) === " ") continue;
      characters.push(" ");
      sourceIndexes.push(index);
      continue;
    }

    for (const character of normalizedCharacters) {
      characters.push(character);
      sourceIndexes.push(index);
    }
  }

  return { text: characters.join(""), sourceIndexes };
}

function highlightRanges(text: string, query: string, shortWords?: ShortWordRule) {
  const words = searchWords(query, shortWords);
  if (words.length === 0) return [] as HighlightRange[];

  const comparable = comparableText(text);
  return [...comparable.text.matchAll(searchWordsRegExp(words))].map((match): HighlightRange => {
    const start = match.index + (match[0].startsWith(" ") ? 1 : 0);
    const end = match.index + match[0].length - 1;
    return { start: comparable.sourceIndexes[start], end: comparable.sourceIndexes[end] + 1 };
  });
}

export function splitHighlightMatches(
  text: string,
  query: string,
  shortWords?: ShortWordRule
): HighlightSegment[] {
  const ranges = highlightRanges(text, query, shortWords);
  if (ranges.length === 0) return [{ text, isMatch: false }];

  const segments: HighlightSegment[] = [];
  let cursor = 0;

  for (const range of ranges) {
    if (range.start > cursor) {
      segments.push({ text: text.slice(cursor, range.start), isMatch: false });
    }
    segments.push({
      text: text.slice(range.start, range.end),
      isMatch: true
    });
    cursor = range.end;
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), isMatch: false });
  }

  return segments.length > 0 ? segments : [{ text, isMatch: false }];
}

export function getHighlightExcerpt(
  text: string | null | undefined,
  query: string,
  maxLength = 180,
  shortWords?: ShortWordRule
) {
  const content = (text || "").trim().replace(/\s+/g, " ");
  if (!content || !query.trim()) return null;

  const match = highlightRanges(content, query, shortWords)[0];
  if (!match) return null;
  if (content.length <= maxLength) return content;

  const matchLength = match.end - match.start;
  const contextBefore = Math.max(0, Math.floor((maxLength - matchLength) * 0.4));
  let start = Math.max(0, match.start - contextBefore);
  let end = Math.min(content.length, start + maxLength);

  if (end === content.length) start = Math.max(0, end - maxLength);
  if (start > 0) {
    const nextSpace = content.indexOf(" ", start);
    if (nextSpace !== -1 && nextSpace < match.start) start = nextSpace + 1;
  }
  if (end < content.length) {
    const previousSpace = content.lastIndexOf(" ", end);
    if (previousSpace > match.end) end = previousSpace;
  }

  return `${start > 0 ? "…" : ""}${content.slice(start, end)}${end < content.length ? "…" : ""}`;
}
