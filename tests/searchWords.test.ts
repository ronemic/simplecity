import assert from "node:assert/strict";
import test from "node:test";
import {
  PLACEHOLDER_TEXTS,
  isPlaceholderText,
  matchesSearch,
  normalizeSearchText
} from "@/lib/utils/searchWords";

test("text is compared without case, accents or punctuation", () => {
  assert.equal(normalizeSearchText("  FEB. 10 — 2026 "), "feb 10 2026");
  assert.ok(matchesSearch("Mejoras en CAÑADA Road", "canada"));
  assert.ok(matchesSearch("Canada Road", "Cañada"));
  assert.ok(matchesSearch("Short-term rental", "short term rent"));
});

test("words match from their start, never from the middle", () => {
  for (const [text, search] of [["Rental assistance", "rent"], ["Street trees", "tree"], ["Affordable housing", "hous"]]) {
    assert.ok(matchesSearch(text, search), search);
  }
  for (const [text, search] of [
    ["Street repair", "tree"], ["Current parents", "rent"], ["Usuarios y propietarios", "rios"], ["Police report", "port"]
  ]) {
    assert.equal(matchesSearch(text, search), false, search);
  }
});

test("short words match whole or as a plural", () => {
  for (const [text, search] of [["Bus route", "bus"], ["Electric buses", "bus"], ["Two ADUs", "adu"], ["AI policy", "ai"], ["Impact fees", "fee"]]) {
    assert.ok(matchesSearch(text, search), search);
  }
  for (const [text, search] of [["Local business", "bus"], ["Taxpayers", "tax"], ["Health care", "car"], ["Airport", "ai"], ["Feedback", "fee"]]) {
    assert.equal(matchesSearch(text, search), false, search);
  }
});

test("short words can match longer ones while a word is still being typed", () => {
  assert.ok(matchesSearch("Affordable housing", "hou", "unfinished-last"));
  assert.ok(matchesSearch("Affordable housing", "affordable hou", "unfinished-last"));
  assert.equal(matchesSearch("Business housing", "bus hou", "unfinished-last"), false);
  assert.ok(matchesSearch("January 12", "jan", "start"));
});

test("phrases match consecutive words in order", () => {
  assert.ok(matchesSearch("Ballot Measure A results", "measure a"));
  assert.equal(matchesSearch("Ballot measure adopted", "measure a"), false);
  assert.equal(matchesSearch("Housing policy element", "housing element"), false);
  assert.equal(matchesSearch("Element of housing", "housing element"), false);
});

test("numbers match whole, and fiscal years match either way they are written", () => {
  assert.equal(matchesSearch("Feb 24", "feb 4"), false);
  assert.ok(matchesSearch("Feb 4", "feb 4"));
  for (const text of ["FY 2026-27 budget", "Fiscal year 2026–2027"]) {
    assert.ok(matchesSearch(text, "2026-27"), text);
    assert.ok(matchesSearch(text, "2026-2027"), text);
  }
  assert.equal(matchesSearch("2026-28", "2026-27"), false);
});

test("a title reworded for display is found by both wordings", () => {
  assert.ok(matchesSearch("Establish Ad Hoc Committee", "temporary committee"));
  assert.ok(matchesSearch("Establish Ad Hoc Committee", "ad hoc"));
});

test("a single letter or no words matches everything", () => {
  assert.ok(matchesSearch("Budget", "s"));
  assert.ok(matchesSearch("Budget", "!!!"));
});

test("every placeholder is recognized and real text is not", () => {
  for (const text of PLACEHOLDER_TEXTS) assert.ok(isPlaceholderText(text), text);
  for (const text of [
    "Updates the official zoning map.",
    "The hearing was cancelled. No further details were provided in the source document."
  ]) {
    assert.equal(isPlaceholderText(text), false, text);
  }
});
