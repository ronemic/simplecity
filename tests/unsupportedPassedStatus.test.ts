import assert from "node:assert/strict";
import test from "node:test";
import { validateSimpleCitySummary, validationOptionsForMeeting } from "../lib/llm/validateSummary";
import type { LlmReadyMeeting } from "../lib/types";

const SOURCE = "https://city.example/agenda.pdf";

function meeting(rowText: string, extra: Partial<LlmReadyMeeting> = {}, item: Record<string, unknown> = {}) {
  return {
    title: "Planning Commission",
    meetingType: "Planning Commission",
    status: "Past",
    dateText: "September 1, 2026",
    timeText: null,
    sourceUrl: SOURCE,
    source: SOURCE,
    meetingDetailsUrl: null,
    documents: [{ type: "Agenda", label: "Agenda", url: SOURCE, extractedText: rowText }],
    llmInputText: rowText,
    extractionNotes: [],
    items: [{
      externalId: "item-1", fileNumber: null, agendaNumber: "1", itemType: null,
      title: "River Terrace development amendment", action: null, result: null, sourceUrl: SOURCE, rowText, ...item
    }],
    ...extra
  } as unknown as LlmReadyMeeting;
}

function statusOf(source: LlmReadyMeeting, status = "Passed") {
  const issues: Array<{ outcome?: string; reason: string }> = [];
  const card = {
    sourceItemId: source.items?.length ? "item-1" : null,
    agendaItem: "River Terrace development amendment",
    whatIsHappening: ["The commission will hold a public hearing on the River Terrace development amendment."],
    whyItMatters: "The amendment changes what can be built at River Terrace.",
    whoItAffects: ["residents"],
    categoryTags: ["Housing"],
    status,
    commentWindow: { opens: "Not listed in the source document.", closes: "Not listed in the source document." },
    howToAct: {
      attend: "Not listed in the source document.",
      email: "Not listed in the source document.",
      submitComment: "Not listed in the source document."
    },
    source: SOURCE,
    confidence: "medium"
  };
  const result = validateSimpleCitySummary({
    meetingSummary: { title: source.title, dateTime: "September 1, 2026", meetingType: source.meetingType, status: "Past", source: SOURCE },
    cards: [card]
  }, validationOptionsForMeeting(source, (issue) => issues.push(issue)));
  assert.equal(result.cards.length, 1, JSON.stringify(issues));
  return result.cards[0].status;
}

const AGENDA_ONLY =
  "1. River Terrace development amendment. Recommendation: hold a public hearing on the River Terrace development amendment and introduce the ordinance for first reading.";

test("a past item with only its agenda on file awaits its result instead of claiming it passed", () => {
  assert.equal(statusOf(meeting(AGENDA_ONLY)), "Upcoming vote");
});

test("Passed stands when a source could record the vote", () => {
  // The item's own official result.
  assert.equal(statusOf(meeting(AGENDA_ONLY, {}, { action: "Approved", result: "Pass" })), "Passed");
  // A marked agenda that states the action in the item's text.
  assert.equal(statusOf(meeting(`${AGENDA_ONLY} Motion carried 5-0.`)), "Passed");
  assert.equal(statusOf(meeting(`${AGENDA_ONLY} ACTION: Approved`)), "Passed");
});

test("minutes on file do not back a result the item's own text does not show", () => {
  // San Francisco, 12/14 and 12/15/2026: the minutes recorded other items' votes.
  const minutes = { type: "Minutes", label: "Minutes", url: "https://city.example/minutes.pdf", extractedText: "Minutes of the meeting." };
  assert.equal(statusOf(meeting(AGENDA_ONLY, {
    documents: [{ type: "Agenda", label: "Agenda", url: SOURCE, extractedText: AGENDA_ONLY }, minutes]
  } as unknown as Partial<LlmReadyMeeting>)), "Upcoming vote");
  // Without separate items the whole meeting is one text, and the minutes may hold the vote.
  const whole = { documents: [minutes], items: [] } as unknown as Partial<LlmReadyMeeting>;
  assert.equal(statusOf(meeting(AGENDA_ONLY, whole)), "Passed");
});

test("Tabled needs a source that shows the item was put off", () => {
  assert.equal(statusOf(meeting(AGENDA_ONLY), "Tabled"), "Upcoming vote");
  assert.equal(statusOf(meeting(`${AGENDA_ONLY} Continued to October 6.`), "Tabled"), "Tabled");
  assert.equal(statusOf(meeting(AGENDA_ONLY, {}, { action: "CONTINUED", result: "Pass" }), "Tabled"), "Tabled");
});

test("other statuses of a past agenda-only item are left alone", () => {
  assert.equal(statusOf(meeting(AGENDA_ONLY), "Information only"), "Information only");
  assert.equal(statusOf(meeting(AGENDA_ONLY), "Under discussion"), "Under discussion");
});
