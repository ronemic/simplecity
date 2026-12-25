import { Fragment } from "react";
import { splitHighlightMatches } from "@/lib/utils/highlightText";
import type { ShortWordRule } from "@/lib/utils/searchWords";

export function HighlightedText({
  text,
  query,
  shortWords
}: {
  text: string;
  query?: string;
  /** The rule the results were matched with. Decisions use the default. */
  shortWords?: ShortWordRule;
}) {
  if (!query?.trim()) return text;

  return (
    <span>
      {splitHighlightMatches(text, query, shortWords).map((segment, index) =>
        segment.isMatch ? (
          <mark
            key={`${index}-${segment.text}`}
            className="bg-[#ffe29a] dark:bg-[#3f3929] text-inherit"
          >
            {segment.text}
          </mark>
        ) : (
          <Fragment key={`${index}-${segment.text}`}>{segment.text}</Fragment>
        )
      )}
    </span>
  );
}
