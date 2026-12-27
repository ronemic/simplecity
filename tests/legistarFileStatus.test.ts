import assert from "node:assert/strict";
import test from "node:test";
import { officialSourceFallbackSummary } from "@/lib/llm/agendaItemCoverage";
import { agendaItemInputHash, selectAgendaItemsForGeneration, withAgendaItemInputHash } from "@/lib/llm/agendaItemReuse";
import { applyOfficialStatusPolicy } from "@/lib/llm/officialStatusPolicy";
import { validationOptionsForMeeting } from "@/lib/llm/validateSummary";
import { formatAgendaItemContexts } from "@/lib/scraper/agendaItemContext";
import type { AgendaItem, LlmReadyMeeting } from "@/lib/types";
import { rowTextWithoutFinalFileStatus } from "@/lib/utils/legistarFileStatus";
import { claimsUnrecordedResult } from "@/lib/utils/officialItemStatus";

const TITLE = "Resolution approving a contract with Stantec Consulting Services, Inc. for up to $15,000,000.";
const row = (fileStatus: string, rest = "Action details Video") =>
  `260926 1 Contract - Stantec Resolution ${fileStatus ? `${fileStatus} ` : ""}${TITLE} ${rest}`;

function boardItem(overrides: Partial<AgendaItem> = {}): AgendaItem {
  return {
    externalId: "legistar-item-1", fileNumber: "260926", agendaNumber: null, itemType: "Resolution",
    title: TITLE, action: null, result: "Action details",
    sourceUrl: "https://sfgov.legistar.com/LegislationDetail.aspx?ID=1&GUID=A", rowText: row(""), ...overrides
  };
}

function board(item: AgendaItem, status: "Past" | "Upcoming" = "Past"): LlmReadyMeeting {
  return {
    id: "meeting", section: status === "Past" ? "Past Meetings" : "Upcoming Meetings", title: "Board of Supervisors",
    dateText: "10/6/2026", meetingType: "Board of Supervisors", rowText: "Board of Supervisors", status,
    sourceType: "Agenda PDF", sourceUrl: "https://example.test/agenda.pdf", hasHtmlAgenda: false, hasPdf: true,
    documents: [], items: [item], extractionNotes: [], publicCommentsInputText: null,
    llmInputText: formatAgendaItemContexts([item])
  };
}

function savedCard(item: AgendaItem) {
  return {
    source_item_id: item.externalId,
    model_input_text: formatAgendaItemContexts([item]),
    raw_llm_json: withAgendaItemInputHash(null, agendaItemInputHash(board(item), item))
  };
}

test("a file's final status is taken out of the agenda item's row", () => {
  for (const fileStatus of ["Passed", "Filed", "Killed", "Failed"]) {
    assert.equal(rowTextWithoutFinalFileStatus(row(fileStatus), { fileStatus, title: TITLE }), row(""));
  }
  // The result recorded for this meeting comes after the title and stays.
  const voted = "ADOPTED Pass Action details Video";
  assert.equal(rowTextWithoutFinalFileStatus(row("Passed", voted), { fileStatus: "Passed", title: TITLE }), row("", voted));
});

test("stages a file is still in, and rows without a file status, are left as they are", () => {
  for (const fileStatus of ["Pending Committee Action", "Unfinished Business-Final Passage", "New Business"]) {
    assert.equal(rowTextWithoutFinalFileStatus(row(fileStatus), { fileStatus, title: TITLE }), row(fileStatus));
  }
  const sanMateo = "26-374 1 1. Proclamation Presentation of a proclamation. adopted Pass Action details Video";
  assert.equal(rowTextWithoutFinalFileStatus(sanMateo, { fileStatus: null, title: "Presentation of a proclamation." }), sanMateo);
  assert.equal(
    rowTextWithoutFinalFileStatus("1 Bill Passed by Senate Hearing Passed Hearing on it", { fileStatus: "Passed", title: "Hearing on it" }),
    "1 Bill Passed by Senate Hearing Hearing on it"
  );
});

test("an item only introduced at a meeting cannot be called passed because its file passed later", () => {
  const evidence = (rowText: string) => {
    const options = validationOptionsForMeeting(board(boardItem({ rowText })));
    return claimsUnrecordedResult(
      "Passed",
      options.officialActionForCard!("legistar-item-1", TITLE) || {},
      options.sourceTextForCard!("legistar-item-1", TITLE)!
    );
  };
  assert.equal(evidence(row("Passed")), false);
  assert.equal(evidence(rowTextWithoutFinalFileStatus(row("Passed"), { fileStatus: "Passed", title: TITLE })), true);
});

test("the status on a file's own page is never this meeting's result", () => {
  const item = boardItem({ result: null, status: "Passed" });
  const options = validationOptionsForMeeting(board(item));
  assert.deepEqual(options.officialActionForCard!(item.externalId, TITLE), { action: null, result: null });
  assert.doesNotMatch(options.sourceTextForCard!(item.externalId, TITLE)!, /Passed/);

  for (const meeting of [board(item), board(item, "Upcoming")]) {
    const fallback = officialSourceFallbackSummary(meeting, [item]);
    assert.notEqual(fallback.cards[0].status, "Passed");
    assert.equal(applyOfficialStatusPolicy(meeting, fallback).cards[0].status, fallback.cards[0].status);
  }
  // The meeting's own result still counts.
  const voted = boardItem({ action: "ADOPTED", result: "Pass", status: "Pending Committee Action" });
  assert.equal(officialSourceFallbackSummary(board(voted), [voted]).cards[0].status, "Passed");
});

test("a card is not rewritten because its file moved on", () => {
  const selected = (saved: AgendaItem, now: AgendaItem) =>
    selectAgendaItemsForGeneration(board(now), [savedCard(saved)]).meeting.items!.length;
  const now = boardItem();
  for (const before of ["Passed", "Pending Committee Action", "Unfinished Business-Final Passage"]) {
    assert.equal(selected(boardItem({ rowText: row(before) }), now), 0, before);
    assert.equal(selected(now, boardItem({ rowText: row(before) })), 0, before);
  }
  assert.equal(selected(boardItem({ rowText: row("Mayors Office") }), boardItem({ rowText: row("30 Day Rule") })), 0);

  // The meeting's result can be posted, or be out of reach, in the same run.
  const voted = { action: "ADOPTED", result: "Pass" };
  const votedRow = "ADOPTED Pass Action details Video";
  assert.equal(selected(boardItem({ rowText: row("New Business") }), boardItem({ ...voted, rowText: row("", votedRow) })), 0);
  assert.equal(selected(boardItem({ ...voted, rowText: row("Passed") }), now), 0);

  // What the agenda asks for still counts, and so does the same wording elsewhere.
  assert.equal(selected(boardItem({ rowText: row("Passed") }), boardItem({ rowText: `${row("")} Revised amount: $20,000,000.` })), 1);
  assert.equal(selected(boardItem({ rowText: row("Passed").replace("Stantec Resolution", "Second Amendment Resolution") }), now), 1);
  const elsewhere = { sourceUrl: "https://city.example/agenda.pdf" };
  assert.equal(selected(boardItem({ ...elsewhere, rowText: row("Passed") }), boardItem(elsewhere)), 1);
});
