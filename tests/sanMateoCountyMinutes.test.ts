import assert from "node:assert/strict";
import test from "node:test";
import { extractDecisionOutcome } from "@/lib/outcomes/extractDecisionOutcome";
import { sanMateoCountyMinutesResult } from "@/lib/outcomes/sanMateoCountyMinutes";
import type { AgendaItem, LlmReadyMeeting } from "@/lib/types";

// Layout and wording of the November 3, 2026 minutes, shortened. Items 40 to 42 are made up.
const MINUTES = `
November 3, 2026 BOARD OF SUPERVISORS Minutes - Final
ACTION TO SET AGENDA and TO APPROVE CONSENT AGENDA ITEMS
Motion to move item 4 before item 1, set agenda and approve consent items.
Motion: Gauthier / Second: Canepa
Yes:
Speier, Corzo, Mueller, Gauthier, and Canepa 5 - 
No:
0 
PRESENTATIONS AND AWARDS
3.
Presentation of a proclamation designating November 12 to 18, 2026 as Community 
Page 4
County of San Mateo

November 3, 2026 BOARD OF SUPERVISORS Minutes - Final
Foundation Week.
Motion: Mueller / Second: Gauthier
Yes:
Speier, Corzo, Mueller, Gauthier, and Canepa 5 - 
No:
0 
Enactment No: Proclamation/Hon. Resolution-5018
Motion to amend agenda to take closed session after item 3.
Motion: Canepa / Second: Gauthier
Yes: 4 - Corzo, Mueller, Gauthier, and Canepa
No: 0
Abstain: 1 - Speier
CONSENT AGENDA
21.
Approve corrections to the identified tax rolls.
24.
Receive and accept the Procurement Quarterly Report for the period of July 1, 2026 
through September 30, 2026. 
HEALTH
27.
Adopt a resolution authorizing an agreement with Fred Lui, MD to provide nephrology 
services through his practice group for the term of November 1, 2026 through October 31, 
2029 in an amount not to exceed $1,221,913.
Enactment No: Resolution-082199
32.
Recommendation to:
A) Approve an Appropriations Transfer Request (ATR) in the amount of $24,000
Enactment No: ATR-082204; Resolution-082205
40.
Approve an Appropriations Transfer Request in the amount of $10,000
Enactment No: ATR-082210
41.
Adopt a resolution authorizing an agreement with Example Services.
Motion to continue item: Canepa / Second: Speier
Enactment No: Resolution-082211
42.
Adopt a resolution authorizing an agreement with Sample Partners.
Yes: 4 - Speier, Mueller, Gauthier, and Canepa
No: 1 - Corzo
Enactment No: Resolution-082212
ADJOURNMENT
`;

const LUI = "Adopt a resolution authorizing an agreement with Fred Lui, MD to provide nephrology services through his practice group";

const result = (agendaNumber: string | null, title: string) =>
  sanMateoCountyMinutesResult({ agendaNumber, title } as AgendaItem, MINUTES)?.result ?? null;

test("an enactment number means the item was adopted", () => {
  assert.equal(result("27", LUI), "Adopted (Enactment No: Resolution-082199)");
  assert.equal(result("32.", "Recommendation to: A) Approve an Appropriations Transfer Request (ATR)"), "Adopted (Enactment No: ATR-082204; Resolution-082205)");
  assert.equal(result("40", "Approve an Appropriations Transfer Request in the amount of $10,000"), "Approved (Enactment No: ATR-082210)");
});

test("an item's own vote is kept, and a later motion's is not", () => {
  assert.equal(result("3", "Presentation of a proclamation designating November 12 to 18, 2026"), "Adopted 5-0 (Enactment No: Proclamation/Hon. Resolution-5018)");
  assert.equal(result("42", "Adopt a resolution authorizing an agreement with Sample Partners."), "Adopted 4-1 (Enactment No: Resolution-082212)");
});

test("no number, another title or a continued item gives no result", () => {
  assert.equal(result("21", "Approve corrections to the identified tax rolls."), null);
  assert.equal(result("24", "Receive and accept the Procurement Quarterly Report"), null);
  assert.equal(result("28", LUI), null);
  assert.equal(result("27", "Adopt a resolution authorizing an agreement with Example Services."), null);
  assert.equal(result(null, LUI), null);
  assert.equal(result("41", "Adopt a resolution authorizing an agreement with Example Services."), null);
});

test("a consent item whose Legistar row has no result shows as adopted", () => {
  const meeting = (row: Partial<AgendaItem>) => ({
    title: "Board of Supervisors", meetingType: "Board of Supervisors", jurisdictionSlug: "san-mateo-county",
    dateText: "11/3/2026", timeText: "9:00 AM", status: "Past",
    documents: [{ type: "Minutes", label: "Minutes", url: "https://sanmateocounty.legistar.com/View.ashx?M=M&ID=1337532", extractedText: MINUTES }],
    items: [{ externalId: "legistar-item-27", agendaNumber: "27.", title: LUI, rowText: LUI, ...row }]
  }) as unknown as LlmReadyMeeting;
  const card = { id: "card", source_item_id: "legistar-item-27", agenda_item: "Authorize nephrology services contract with Dr. Fred Lui", source_url: null };

  const outcome = extractDecisionOutcome(card, meeting({ action: "Not applicable", result: "Not applicable" }));
  assert.equal(outcome?.kind, "approved");
  assert.equal(outcome?.headline, "Adopted");
  assert.equal(outcome?.vote, null);
  // A result that Legistar does record still comes first.
  assert.match(extractDecisionOutcome(card, meeting({ action: "approved", result: "Pass" }))?.sourceText || "", /^approved \| Pass$/);
});
