import assert from "node:assert/strict";
import test from "node:test";
import { getHighlightExcerpt, splitHighlightMatches } from "@/lib/utils/highlightText";

test("finds every search match without changing the original casing", () => {
  assert.deepEqual(splitHighlightMatches("Road work on ROAD 101", "road"), [
    { text: "Road", isMatch: true },
    { text: " work on ", isMatch: false },
    { text: "ROAD", isMatch: true },
    { text: " 101", isMatch: false }
  ]);
});

test("ignores punctuation and empty searches", () => {
  assert.deepEqual(splitHighlightMatches("Budget (2026) update", "(2026)"), [
    { text: "Budget (", isMatch: false },
    { text: "2026", isMatch: true },
    { text: ") update", isMatch: false }
  ]);
  assert.deepEqual(splitHighlightMatches("Road work", "  "), [
    { text: "Road work", isMatch: false }
  ]);
});

test("normalizes punctuation differences when highlighting visible text", () => {
  assert.deepEqual(splitHighlightMatches("Feb 10", "feb."), [
    { text: "Feb", isMatch: true },
    { text: " 10", isMatch: false }
  ]);
  assert.deepEqual(splitHighlightMatches("Fiscal year 2026‑27", "2026-27"), [
    { text: "Fiscal year ", isMatch: false },
    { text: "2026‑27", isMatch: true }
  ]);
});

test("builds a compact excerpt around a match in otherwise hidden text", () => {
  const text = `${"Earlier context ".repeat(20)}street repairs will begin next month. ${"Later context ".repeat(20)}`;
  const excerpt = getHighlightExcerpt(text, "street", 120);

  assert.ok(excerpt?.startsWith("…"));
  assert.ok(excerpt?.endsWith("…"));
  assert.ok(excerpt?.includes("street repairs"));
  assert.ok((excerpt?.length || 0) <= 122);
});

test("highlights only what the search matched", () => {
  assert.deepEqual(splitHighlightMatches("Street trees", "tree"), [
    { text: "Street ", isMatch: false },
    { text: "tree", isMatch: true },
    { text: "s", isMatch: false }
  ]);
  assert.deepEqual(splitHighlightMatches("Business on bus routes", "bus"), [
    { text: "Business on ", isMatch: false },
    { text: "bus", isMatch: true },
    { text: " routes", isMatch: false }
  ]);
  assert.equal(splitHighlightMatches("January 12", "jan", "start")[0].isMatch, true);
  assert.equal(splitHighlightMatches("Housing plan", "hou")[0].isMatch, false);
  assert.equal(splitHighlightMatches("Housing plan", "hou", "unfinished-last")[0].text, "Hou");
});
