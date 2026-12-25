import assert from "node:assert/strict";
import test from "node:test";
import { decisionSearchFilters } from "@/lib/db/decisionSearchQuery";
import { matchesNormalizedDecisionSearchText } from "@/lib/utils/decisionFilters";

const WORD = "\\p{L}\\p{N}_";

/** The first column's pattern, as the equivalent JavaScript expression. */
function searchRegExp(search: string) {
  const filters = decisionSearchFilters(search, "en");
  if (!filters) return null;
  const value = /^agenda_item\.imatch\."((?:[^"\\]|\\.)*)"/.exec(filters.text)?.[1];
  assert.ok(value, filters.text);
  return new RegExp(
    value
      .replaceAll("\\\\", "\\")
      .replaceAll("\\m", `(?<![${WORD}])`)
      .replaceAll("\\M", `(?![${WORD}])`)
      .replaceAll("\\w", `[${WORD}]`)
      .replaceAll("\\W", `[^${WORD}]`),
    "iu"
  );
}

const matches = (value: string, search: string) => searchRegExp(search)?.test(value) ?? true;

test("the database pattern follows the same word rule as the in-page matcher", () => {
  const words = ["park", "parking", "4", "24", "2026", "Niño", "café", "street", "st", "re-zone", "budget", "bud", "A", "10", "1", "safer"];
  let seed = 7;
  const pick = () => words[(seed = (seed * 1103515245 + 12345) % 2147483648) % words.length];
  for (let round = 0; round < 4000; round += 1) {
    const value = Array.from({ length: round % 7 }, pick).join(round % 3 ? " " : ", ");
    const search = Array.from({ length: 1 + (round % 3) }, pick).join(" ");
    assert.equal(
      matches(value, search),
      matchesNormalizedDecisionSearchText(value, search),
      `value=${JSON.stringify(value)} search=${JSON.stringify(search)}`
    );
  }
});

test("accents, case and punctuation do not matter in either direction", () => {
  assert.ok(matches("Mejoras en CAÑADA Road", "canada"));
  assert.ok(matches("Canada Road", "Cañada"));
  assert.ok(matches("Short-term rental", "short term"));
  assert.equal(matches("Item 24", "4"), false);
});

test("a search without letters or digits filters nothing", () => {
  assert.equal(decisionSearchFilters("!!!", "en"), null);
});

test("search covers every field a reader sees on the card", () => {
  const { text, untranslatedText } = decisionSearchFilters("park", "es")!;
  for (const column of ["agenda_item", "what_is_happening", "why_it_matters", "who_it_affects->>0", "who_it_affects->>7"]) {
    assert.ok(text.includes(`${column}.imatch.`), column);
  }
  assert.doesNotMatch(text, /status|meeting/);
  assert.ok(untranslatedText);
  assert.doesNotMatch(untranslatedText, /who_it_affects/);
  assert.equal(decisionSearchFilters("park", "en")?.untranslatedText, null);
});

test("the longest allowed search still fits in a request URL", () => {
  const title = "Authorize the City Manager to execute an agreement with Example Engineering, Inc. for the Downtown Streetscape Project";
  for (const search of [title, "a ".repeat(60), "á".repeat(120), "公園".repeat(60)]) {
    for (const locale of ["en", "es"] as const) {
      const { text, untranslatedText } = decisionSearchFilters(search, locale)!;
      assert.ok(encodeURIComponent(text + (untranslatedText || "")).length <= 7_000, `${locale} ${search}`);
    }
  }
  assert.ok(matches(title, title));
  assert.equal(matches(title.replace("Downtown", "Uptown"), title), false);
  assert.equal(matches(title.replace("Authorize", "Authorizing"), title), false);
});
