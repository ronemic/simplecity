import assert from "node:assert/strict";
import test from "node:test";
import {
  cardStatusForOfficialItem,
  correctedCardStatus,
  officialItemStatusSignal
} from "@/lib/utils/officialItemStatus";

test("a passing vote on a continuance is a continued item, not an approval", () => {
  assert.equal(officialItemStatusSignal({ action: "CONTINUED", result: "Pass" }), "continued");
  assert.equal(cardStatusForOfficialItem({ action: "CONTINUED", result: "Pass" }), "Tabled");
});

test("a recessed meeting's Pass flag does not mark the item approved", () => {
  assert.equal(officialItemStatusSignal({ action: "MEETING RECESSED", result: "Pass" }), "continued");
});

test("an approval with a passing vote is approved", () => {
  for (const action of ["APPROVED", "ADOPTED", "FINALLY PASSED", "Approved and Referred", "RECOMMENDED"]) {
    assert.equal(cardStatusForOfficialItem({ action, result: "Pass" }), "Passed", action);
  }
});

test("a passing vote to turn down, refer or file an item did not approve it", () => {
  assert.equal(officialItemStatusSignal({ action: "DISAPPROVED", result: "Pass" }), "failed");
  for (const action of ["REFERRED", "RE-REFERRED", "FILED", "HEARD AND FILED", "Received and filed"]) {
    assert.equal(officialItemStatusSignal({ action, result: "Pass" }), "not_decided", action);
    assert.equal(cardStatusForOfficialItem({ action, result: "Pass" }), "Information only", action);
    // Agenda text that only mentions a referral records no result.
    assert.equal(cardStatusForOfficialItem({ action, result: null }), null, action);
  }
});

test("a card's status is corrected only where the record contradicts it", () => {
  const corrected = (status: string, action: string, result: string, meetingStatus = "Past") =>
    correctedCardStatus(status, { action, result }, meetingStatus);

  assert.equal(corrected("Upcoming vote", "ADOPTED", "Pass"), "Passed");
  assert.equal(corrected("Under discussion", "CONTINUED", "Pass"), "Tabled");
  assert.equal(corrected("Passed", "CONTINUED", "Pass"), "Tabled");
  assert.equal(corrected("Passed", "DISAPPROVED", "Pass"), "Information only");
  assert.equal(corrected("Routine approval", "APPROVED", "Pass"), "Routine approval");
  assert.equal(corrected("Information only", "APPROVED", "Pass"), "Information only");
  // Nobody has voted at an upcoming meeting, whatever its agenda says.
  assert.equal(corrected("Upcoming vote", "ADOPTED", "Pass", "Upcoming"), "Upcoming vote");
  assert.equal(corrected("Upcoming vote", "withdrawn", "", "Upcoming"), "Cancelled");
  assert.equal(corrected("Information only", "withdrawn", "", "Past"), "Information only");
});
