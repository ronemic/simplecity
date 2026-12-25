import assert from "node:assert/strict";
import test from "node:test";
import {
  categoryFromSlug,
  matchesDecisionFilters,
  normalizedDecisionSearchFields
} from "@/lib/utils/decisionFilters";
import { SCHOOL_CATEGORIES } from "@/lib/constants";
import type { SummaryCardRow } from "@/lib/types";

const card = {
  agenda_item: "Approve protected bicycle lanes",
  what_is_happening: ["The city will vote on a safer street design."],
  why_it_matters: "The project changes how residents travel downtown.",
  who_it_affects: ["Downtown commuters", "Families with children"],
  category_tags: ["Transportation", "Public Safety"],
  meetings: {
    meeting_type: "City Council",
    title: "City Council - Feb. 10, 2026",
    date_text: "Feb. 10, 2026"
  }
} as SummaryCardRow;

test("resolves decision category URL slugs", () => {
  assert.equal(categoryFromSlug("parks-environment"), "Parks & Environment");
  assert.equal(
    categoryFromSlug("school-buildings-grounds", SCHOOL_CATEGORIES),
    "School Buildings & Grounds"
  );
  assert.equal(categoryFromSlug("parks-environment", SCHOOL_CATEGORIES), undefined);
  assert.equal(categoryFromSlug("not-a-category"), undefined);
});

test("filters decisions by category and search together", () => {
  assert.equal(matchesDecisionFilters(card, "bicycle", "Transportation"), true);
  assert.equal(matchesDecisionFilters(card, "commuters", "Public Safety"), true);
  assert.equal(matchesDecisionFilters(card, "bicycle", "Housing"), false);
  assert.equal(matchesDecisionFilters(card, "airport", "Transportation"), false);
});

test("does not treat category labels as free-text search matches", () => {
  assert.equal(matchesDecisionFilters(card, "pub"), false);
  assert.equal(matchesDecisionFilters(card, "public safety"), false);
  assert.equal(matchesDecisionFilters(card, "protected bicycle"), true);
});

test("decision search only checks the four public summary fields", () => {
  assert.equal(matchesDecisionFilters(card, "bicycle"), true);
  assert.equal(matchesDecisionFilters(card, "safer street"), true);
  assert.equal(matchesDecisionFilters(card, "residents travel"), true);
  assert.equal(matchesDecisionFilters(card, "families"), true);
  assert.equal(matchesDecisionFilters(card, "city council"), false);
  assert.equal(matchesDecisionFilters(card, "feb 10"), false);
});

test("decision search normalizes punctuation and case", () => {
  assert.equal(matchesDecisionFilters(card, "PROTECTED"), true);
  assert.equal(matchesDecisionFilters(card, "protected!"), true);
});

test("decision search ignores a hidden meeting title that contains the query", () => {
  const hiddenTitleOnly = {
    ...card,
    meetings: {
      ...card.meetings,
      title: "City Council - Feb. 4, 2026",
      date_text: "Feb. 24, 2026"
    }
  } as SummaryCardRow;

  assert.equal(matchesDecisionFilters(hiddenTitleOnly, "feb 4"), false);
});

test("decision search ignores placeholder text shown instead of a summary", () => {
  const placeholder = {
    ...card,
    why_it_matters: "SimpleCity could not verify a generated summary for this item. The official agenda text is shown instead.",
    who_it_affects: ["Not listed in the source document."]
  } as SummaryCardRow;

  for (const search of ["official", "summary", "source document", "listed"]) {
    assert.equal(matchesDecisionFilters(placeholder, search), false, search);
  }
  assert.equal(matchesDecisionFilters(placeholder, "bicycle"), true);
  assert.equal(normalizedDecisionSearchFields(placeholder).length, 2);
});
