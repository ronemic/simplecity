import assert from "node:assert/strict";
import test from "node:test";
import {
  agendaItemsRequiringCards,
  completeAgendaItemCoverage,
  officialSourceFallbackSummary,
  uncoveredAgendaItems
} from "@/lib/llm/agendaItemCoverage";
import { generateSummaryForMeeting } from "@/lib/llm/groq";
import type { AgendaItem, LlmReadyMeeting, SimpleCitySummary } from "@/lib/types";
import { officialSourceFallbackReason } from "@/lib/utils/summaryFallback";
import { officialSourceFallbackInfo } from "@/components/SummaryCard";

function item(id: string, title: string): AgendaItem {
  return {
    externalId: id,
    fileNumber: null,
    agendaNumber: id,
    itemType: null,
    title,
    action: null,
    result: null,
    sourceUrl: `https://example.test/items/${id}`,
    rowText: title
  };
}

function meeting(items: AgendaItem[]): LlmReadyMeeting {
  return {
    id: "meeting-1",
    externalId: "meeting-1",
    section: "Upcoming Meetings",
    title: "Subdivision Committee Meeting",
    dateText: "August 10, 2026",
    meetingType: "Subdivision Committee",
    rowText: "Meeting",
    status: "Upcoming",
    sourceType: "CivicClerk",
    sourceUrl: "https://example.test/meeting",
    hasHtmlAgenda: false,
    hasPdf: true,
    documents: [],
    items,
    extractionNotes: [],
    llmInputText: "Current meeting agenda items",
    publicCommentsInputText: null
  };
}

function emptySummary(): SimpleCitySummary {
  return {
    meetingSummary: {
      title: "Meeting",
      date: "August 10, 2026",
      status: "Upcoming",
      oneSentenceSummary: "Meeting"
    },
    cards: []
  };
}

test("requires cards for substantive official items but not routine meeting administration", () => {
  const source = meeting([
    item("1", "Call to Order"),
    item("2", "Approve Minutes"),
    item("3", "Lands of Smith subdivision application"),
    item("4", "Public Comment"),
    item("5", "Adjournment")
  ]);

  assert.deepEqual(
    agendaItemsRequiringCards(source).map((agendaItem) => agendaItem.externalId),
    ["3"]
  );
});

test("does not create decision cards for structural agenda headings", () => {
  const source = meeting([
    item("1", "RESOLUTIONS FOR ADOPTION"),
    item("2", "NEW BUSINESS"),
    item("3", "OLD BUSINESS"),
    item("4", "REPORTS"),
    item("5", "STUDY SESSION"),
    item("6", "Adopt a resolution funding the after-school bus program")
  ]);

  assert.deepEqual(
    agendaItemsRequiringCards(source).map((agendaItem) => agendaItem.externalId),
    ["6"]
  );
});

test("measures coverage by stable source item id instead of meeting card count", () => {
  const source = meeting([item("2A", "First application"), item("2B", "Second application")]);
  const summary = officialSourceFallbackSummary(source, [source.items![0]]);

  assert.deepEqual(
    uncoveredAgendaItems(source, summary).map((agendaItem) => agendaItem.externalId),
    ["2B"]
  );
});

test("school-district fallback cards infer a school-specific topic", () => {
  const source = {
    ...meeting([item("6.2", "Playground asphalt repairs at Oak School")]),
    jurisdictionSlug: "los-altos-school-district"
  };

  const summary = officialSourceFallbackSummary(source, source.items!);

  assert.deepEqual(summary.cards[0].categoryTags, ["School Buildings & Grounds"]);
});

test("retries only uncovered items and publishes an official-source fallback when retry stays empty", async () => {
  const source = meeting([item("2A", "First application"), item("2B", "Second application")]);
  const first = officialSourceFallbackSummary(source, [source.items![0]]);
  const retried: string[] = [];

  const completed = await completeAgendaItemCoverage(
    source,
    { summary: first, raw: { first: true } },
    {
      generate: async (retryMeeting) => {
        retried.push(retryMeeting.items![0].externalId);
        return { summary: emptySummary(), raw: { retry: true } };
      }
    }
  );

  assert.deepEqual(retried, ["2B", "2B"]);
  assert.deepEqual(completed.fallbackItemIds, ["2B"]);
  assert.deepEqual(completed.summary.cards.map((card) => card.sourceItemId), ["2A", "2B"]);
  assert.equal(completed.summary.cards[1].confidence, "low");
  assert.equal(completed.fallbackReasons["2B"], "summary_omitted");
  assert.equal(completed.summary.translations?.es?.cards.length, 2);
});

test("stops after a recovery request that could not reach the provider", async () => {
  const source = meeting([
    item("3A", "Sidewalk repair contract"),
    item("3B", "Park restroom renovation"),
    item("3C", "Fee schedule update"),
    item("3D", "Transit shelter agreement")
  ]);
  let attempts = 0;

  const completed = await completeAgendaItemCoverage(
    source,
    { summary: emptySummary(), raw: { first: true } },
    {
      generate: async () => {
        attempts += 1;
        throw new Error("429 rate-limited");
      }
    }
  );

  // Recovery already runs through the batching summarizer, so a throw means every
  // batch failed. Small-batch retries would spend more requests on the same
  // failure instead of publishing the official-source fallback.
  assert.equal(attempts, 1);
  assert.deepEqual(completed.fallbackItemIds, ["3A", "3B", "3C", "3D"]);
  assert.equal(completed.fallbackReasons["3A"], "generation_failed");
  assert.equal(completed.retryErrors.length, 1);
});

test("still retries residual items the provider omitted from a usable response", async () => {
  const source = meeting([
    item("4A", "Sidewalk repair contract"),
    item("4B", "Park restroom renovation")
  ]);
  const retried: string[][] = [];

  const completed = await completeAgendaItemCoverage(
    source,
    { summary: emptySummary(), raw: { first: true } },
    {
      generate: async (retryMeeting) => {
        retried.push((retryMeeting.items || []).map((value) => value.externalId));
        return { summary: emptySummary(), raw: { retry: true } };
      }
    }
  );

  assert.deepEqual(retried, [["4A", "4B"], ["4A", "4B"]]);
  assert.deepEqual(completed.fallbackItemIds, ["4A", "4B"]);
});

test("labels fallback items whose generated cards failed validation", async () => {
  const source = meeting([item("7B", "Library roof replacement contract")]);
  const rejectedRaw = {
    simplecityValidation: {
      issues: [{ outcome: "reject", reason: "Unsupported value" }]
    }
  };

  const completed = await completeAgendaItemCoverage(
    source,
    { summary: emptySummary(), raw: rejectedRaw },
    {
      generate: async () => ({ summary: emptySummary(), raw: rejectedRaw })
    }
  );

  assert.equal(completed.fallbackReasons["7B"], "validation_failed");
  assert.equal(
    completed.summary.cards[0].whyItMatters,
    "SimpleCity could not verify a generated summary for this item. The official agenda text is shown instead."
  );
  assert.deepEqual(completed.summary.cards[0].whatIsHappening, [
    "Library roof replacement contract"
  ]);
});

test("labels fallback items when summary generation failed", async () => {
  const source = meeting([item("7B", "Library roof replacement contract")]);

  const completed = await completeAgendaItemCoverage(source, null, {
    initialGenerationFailed: true
  });

  assert.equal(completed.fallbackReasons["7B"], "generation_failed");
  assert.equal(
    completed.summary.cards[0].whyItMatters,
    "SimpleCity could not generate a summary for this item. The official agenda text is shown instead."
  );
});

test("retries residual omitted items in one bounded small batch before using fallbacks", async () => {
  const source = meeting([
    item("4A", "First application"),
    item("4B", "Second application"),
    item("4C", "Third application")
  ]);
  const generatedItemGroups: string[][] = [];

  const completed = await completeAgendaItemCoverage(source, null, {
    generate: async (retryMeeting) => {
      generatedItemGroups.push(retryMeeting.items!.map((agendaItem) => agendaItem.externalId));
      if (generatedItemGroups.length > 1) {
        return { summary: emptySummary(), raw: { residual: true } };
      }
      return {
        summary: officialSourceFallbackSummary(retryMeeting, retryMeeting.items!.slice(0, 2)),
        raw: { recovered: true }
      };
    }
  });

  assert.deepEqual(generatedItemGroups, [["4A", "4B", "4C"], ["4C"]]);
  assert.deepEqual(completed.retriedItemIds, ["4A", "4B", "4C"]);
  assert.deepEqual(completed.fallbackItemIds, ["4C"]);
  assert.deepEqual(completed.summary.cards.map((card) => card.sourceItemId), ["4A", "4B", "4C"]);
});

test("an item whose official titles conflict costs no request and says why it has no summary", async () => {
  const conflicting = { ...item("1", "Presentation of awards"), extractionError: "Conflicting agenda titles for 1" };
  const requested: string[][] = [];
  const result = await completeAgendaItemCoverage(
    meeting([conflicting, item("2", "Library lease")]),
    { summary: emptySummary(), raw: {} },
    {
      generate: async (retryMeeting) => {
        requested.push((retryMeeting.items || []).map((entry) => entry.externalId));
        return { summary: emptySummary(), raw: {} };
      }
    }
  );

  assert.ok(requested.length > 0);
  assert.ok(requested.every((ids) => !ids.includes("1")));
  assert.equal(result.fallbackReasons["1"], "source_conflict");
  assert.equal(result.fallbackReasons["2"], "summary_omitted");

  // Readers, ranking, retries and the translation backfill all find fallback
  // cards by this text, so it has to be recognized in both languages.
  const english = result.summary.cards.find((card) => card.sourceItemId === "1")!;
  const spanish = result.summary.translations?.es?.cards[result.summary.cards.indexOf(english)];
  assert.equal(officialSourceFallbackReason(english.whyItMatters), "source_conflict");
  assert.equal(officialSourceFallbackReason(spanish?.whyItMatters), "source_conflict");
  const card = { why_it_matters: english.whyItMatters };
  assert.equal(officialSourceFallbackInfo(card, "en")?.label, "Official sources disagree");
  assert.equal(officialSourceFallbackInfo(card, "es")?.label, "Las fuentes oficiales no coinciden");
});

test("a meeting with only conflicting items makes no request at all", async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    throw new Error("no request expected");
  };
  try {
    const result = await generateSummaryForMeeting(
      meeting([{ ...item("1", "Awards"), extractionError: "Conflicting agenda titles for 1" }])
    );
    assert.equal(requests, 0);
    assert.deepEqual(result.summary.cards, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("only the item whose card was rejected is labelled as unverified", async () => {
  const result = await completeAgendaItemCoverage(
    meeting([item("1", "Library lease"), item("2", "Park contract")]),
    {
      summary: emptySummary(),
      raw: {
        simplecityValidation: {
          issues: [
            { reason: "Unsupported values", sourceItemId: "1", outcome: "reject" },
            { reason: "Participation details removed", sourceItemId: "2", outcome: "warning" }
          ]
        }
      }
    }
  );
  assert.deepEqual(result.fallbackReasons, { 1: "validation_failed", 2: "summary_omitted" });
});
