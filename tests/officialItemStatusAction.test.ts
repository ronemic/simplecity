import assert from "node:assert/strict";
import test from "node:test";
import { cardStatusForOfficialItem, officialItemStatusSignal } from "@/lib/utils/officialItemStatus";

test("a passing vote on a continuance is a continued item, not an approval", () => {
  assert.equal(officialItemStatusSignal({ action: "CONTINUED", result: "Pass" }), "continued");
  assert.equal(cardStatusForOfficialItem({ action: "CONTINUED", result: "Pass" }), "Tabled");
});

test("a recessed meeting's Pass flag does not mark the item approved", () => {
  assert.equal(officialItemStatusSignal({ action: "MEETING RECESSED", result: "Pass" }), "continued");
});

test("approvals and referrals with a passing vote are unchanged", () => {
  assert.equal(officialItemStatusSignal({ action: "APPROVED", result: "Pass" }), "approved");
  assert.equal(officialItemStatusSignal({ action: "REFERRED", result: "Pass" }), "approved");
});
