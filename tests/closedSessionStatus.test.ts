import assert from "node:assert/strict";
import test from "node:test";
import { applyClosedSessionStatusPolicy } from "@/lib/llm/closedSessionPolicy";
import { officialSourceFallbackSummary } from "@/lib/llm/agendaItemCoverage";
import { icBoardSectionTitles } from "@/lib/sources/ic-board";
import { isClosedSessionAgendaItem } from "@/lib/utils/officialItemStatus";
import type { AgendaItem, LlmReadyMeeting, SimpleCityCard, SimpleCitySummary } from "@/lib/types";

// Section heading lines as they appear in MVLA's December 14, 2026 print agenda.
const MVLA_AGENDA_TEXT = [
  "\t3.0\tPublic Comment\t",
  "3.1\t\ncheckbox root item\nPublic Comment on Items Scheduled for Discussion in Closed Session\tInfo",
  "\t4.0\tClosed Session Agenda at 6:00 p.m.\t",
  "4.3\t\ncheckbox root item\nConsideration of Student Discipline or Other Confidential Student Matter\tAction",
  "\t5.0\tAdjourn to Closed Session\t",
  "\t13.0\tConsolidated Agenda\tAction",
  "\t17.0\tResume Closed Session if Needed\t",
  "\t18.0\tReconvene Open Session and Report Out Action Taken in Second Closed Session\t"
].join("\n");

test("ic-Board section headings are read from the agenda text", () => {
  const sections = icBoardSectionTitles(MVLA_AGENDA_TEXT);
  assert.equal(sections.get("4"), "Closed Session Agenda at 6:00 p.m.");
  assert.equal(sections.get("13"), "Consolidated Agenda");
  assert.equal(sections.get("17"), "Resume Closed Session if Needed");
  assert.equal(sections.has("4.3"), false);
});

test("closed-session items are told apart from public items that mention closed session", () => {
  const sections = icBoardSectionTitles(MVLA_AGENDA_TEXT);
  const closed = (number: string) => isClosedSessionAgendaItem({ itemType: `${sections.get(number)} — Info/Action` });
  assert.equal(closed("4"), true);
  assert.equal(closed("17"), true);
  assert.equal(closed("3"), false);
  assert.equal(closed("13"), false);
  assert.equal(closed("18"), false);
  assert.equal(isClosedSessionAgendaItem({ itemType: "Closed Session" }), true);
  assert.equal(isClosedSessionAgendaItem({ itemType: "Action" }), false);
  assert.equal(isClosedSessionAgendaItem({}), false);
});

const item = (externalId: string, itemType: string, title: string): AgendaItem => ({
  externalId, agendaNumber: externalId, title, itemType, fileNumber: null, action: null, result: null,
  recommendedAction: "Information/action.", sourceUrl: `https://example.test/${externalId}`, rowText: title, attachments: []
});
const discipline = item("4.3", "Closed Session Agenda at 6:00 p.m. — Action", "Consideration of Student Discipline");
const labor = item("4.2", "Closed Session Agenda at 6:00 p.m. — Info/Action", "Conference with Labor Negotiator");
const budget = item("15.2", "Business/Action Items — Action", "Approve the First Interim Budget");
const meeting = {
  id: "m", title: "Regular Board Meeting", status: "Upcoming", jurisdictionSlug: "mvla-school-district",
  dateText: "December 14, 2026", meetingType: "Regular Board Meeting", sourceUrl: "https://example.test",
  items: [discipline, labor, budget], extractionNotes: [], documents: [], llmInputText: ""
} as unknown as LlmReadyMeeting;

const card = (sourceItemId: string, status: string) => ({ sourceItemId, agendaItem: sourceItemId, status } as SimpleCityCard);

test("closed-session cards never promise a public vote", () => {
  const summary = {
    meetingSummary: { title: "", date: "", status: "Upcoming", oneSentenceSummary: "" },
    cards: [card("4.3", "Upcoming vote"), card("4.2", "Information only"), card("15.2", "Upcoming vote"), card("4.3", "Routine approval")],
    translations: { es: { cards: [{ status: "Upcoming vote" }, { status: "Information only" }, { status: "Upcoming vote" }, { status: "Routine approval" }] } }
  } as unknown as SimpleCitySummary;
  const result = applyClosedSessionStatusPolicy(meeting, summary);
  assert.deepEqual(result.cards.map((c) => c.status), ["Under discussion", "Information only", "Upcoming vote", "Under discussion"]);
  assert.deepEqual(result.translations?.es?.cards.map((c) => c?.status), ["Under discussion", "Information only", "Upcoming vote", "Under discussion"]);
  // A reported-out result stays.
  const passed = { ...summary, cards: [card("4.3", "Passed")], translations: undefined };
  assert.equal(applyClosedSessionStatusPolicy(meeting, passed).cards[0].status, "Passed");
});

test("fallback cards for closed-session items are not upcoming votes", () => {
  const consider = item("4.4", "Closed Session — Action", "Approve settlement of existing litigation");
  const fallback = officialSourceFallbackSummary({ ...meeting, items: [consider, budget] }, [consider, budget]);
  assert.deepEqual(fallback.cards.map((c) => c.status), ["Under discussion", "Upcoming vote"]);
});
