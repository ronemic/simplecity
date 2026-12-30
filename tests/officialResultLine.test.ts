import assert from "node:assert/strict";
import test from "node:test";
import type { LlmReadyMeeting } from "@/lib/types";
import {
  classifyDecisionOutcome,
  extractDecisionOutcome,
  extractResultText
} from "../lib/outcomes/extractDecisionOutcome";

const ROLL_CALL = "AYES: Arenas, Duong, Lee, Ellenberg, Abe-Koga";

test("a failed first motion does not replace the item's official RESULT line", () => {
  // Santa Clara County, May 19 (14.a), Oct 29 (6) and Oct 29 (10), 2026.
  for (const minutes of [
    `The substitute motion failed for lack of a second. The Board received the report.\n14.a RESULT: RECEIVED [UNANIMOUS]\n${ROLL_CALL}`,
    `Chairperson Arenas made a motion to receive the report. The motion failed for lack of a second.\n6 RESULT: RECEIVED [UNANIMOUS]\n${ROLL_CALL}`,
    `The motion failed for lack of a second. The Committee forwarded the item to the Board with recommendations provided by the Committee members.\n10 RESULT: FORWARDED [UNANIMOUS]`,
    `The motion failed for lack of a second. The Board declared intent to deny the petition.\n10.b RESULT: DECLARED INTENT TO DENY [UNANIMOUS]`
  ]) {
    assert.equal(extractResultText(minutes), null, minutes);
  }
});

test("other official results and motions read as before", () => {
  const recorded = extractResultText(
    `The substitute motion failed for lack of a second.\n14.a RESULT: APPROVED [UNANIMOUS]\n${ROLL_CALL}`
  );
  assert.equal(classifyDecisionOutcome(recorded || ""), "approved");
  // One sub-item received and another approved: the item has a decision.
  assert.match(
    extractResultText(`71.a RESULT: RECEIVED\n\nb. Appoint members.\n71.b RESULT: APPROVED [UNANIMOUS]\n${ROLL_CALL}`) || "",
    /APPROVED/
  );
  // Direction given alongside a received report is still reported.
  assert.match(
    extractResultText("The Board directed Administration to return in May.\n9 RESULT: RECEIVED [UNANIMOUS]") || "",
    /directed Administration/
  );
  // Minutes without an official RESULT line still use the recorded motion.
  assert.match(extractResultText("The motion failed for lack of a second.") || "", /motion failed/);
});

test("a wrapped policy number does not end an item before its RESULT line", () => {
  // Santa Clara County, September 15, 2026, item 41.
  const minutes = `41. Approve Fifth Amendment to Agreement with Concern relating to providing
Employee Assistance Program services to County employees, that has been reviewed and approved by County
Counsel as to form and legality. An exception to Board of Supervisors Policy
5.4.5.4, Length of Term of Contracts, has been approved by the Office of
Countywide Contracting Management. (LA) (ID# 129823)
41 RESULT: APPROVED [UNANIMOUS]
MOVER: Margaret Abe-Koga, Supervisor
${ROLL_CALL}

42. Amend classification plan to abolish the classifications of Assistant Medical
Examiner - Coroner - Non-Board Certified. (ID# 130060)
42 RESULT: ADOPTED [4 TO 0]`;
  const title = "Approve Fifth Amendment to Agreement with Concern relating to providing Employee Assistance Program services to County employees";
  const outcome = extractDecisionOutcome(
    { id: "card-41", source_item_id: "item-41", agenda_item: title, source_url: null },
    {
      jurisdictionSlug: "santa-clara-county",
      title: "Board of Supervisors",
      meetingType: "Regular Meeting",
      status: "Past",
      dateText: "September 15, 2026",
      items: [{ externalId: "item-41", agendaNumber: "41", title, rowText: title }],
      documents: [{ type: "Minutes", label: "Minutes", url: "https://example.gov/minutes", extractedText: minutes }]
    } as unknown as LlmReadyMeeting
  );
  assert.equal(outcome?.headline, "Approved unanimously");
  assert.match(outcome?.sourceText || "", /^APPROVED \[UNANIMOUS\]/);
  assert.doesNotMatch(outcome?.sourceText || "", /4 TO 0/);
});
