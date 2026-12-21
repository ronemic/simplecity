import assert from "node:assert/strict";
import test from "node:test";
import { isPageFurnitureLine, stripPageFurniture } from "@/lib/llm/pageFurniture";

test("Legistar print footers and bare page numbers are page furniture", () => {
  for (const line of [
    "County of Santa Barbara Printed on 12/14/2026",
    "City of Goleta Printed on 10/1/2026",
    "City of Mountain ViewPrinted on 8/14/2026",
    "Printed at 10:44 am on 4/3/26",
    "Page 4 Printed at 10:23 pm on 4/9/26",
    "Page 2 of 7 Printed on 9/17/2026",
    "Page 1 of 4",
    "  Page 12  "
  ]) assert.equal(isPageFurnitureLine(line), true, line);
});

test("sentences that mention printing or pages are kept", () => {
  for (const line of [
    "Recommended action: Approve the notice printed on 12/1/2026 in the newspaper.",
    "Item context: Sponsors: Walton; Chan Ordinance amending the Administrative Code, as printed on 6/2/2026",
    "Linked supporting-report context: Page 1 of 4 City of Redwood City 1017 Middlefield Road",
    "10/06/2026 City of Lompoc City Council Agenda Page 2 of 6",
    "Adjourned to Tuesday, December 15, 2026",
    "Page"
  ]) assert.equal(isPageFurnitureLine(line), false, line);
});

test("stripping removes only furniture lines and leaves the rest untouched", () => {
  const text = [
    "BOARD OF SUPERVISORS Agenda",
    "County of Santa Barbara Printed on 12/14/2026",
    "1. Approve the budget transfer.",
    "Page 3 of 40",
    "",
    "2. Receive the report."
  ].join("\n");
  assert.equal(
    stripPageFurniture(text),
    ["BOARD OF SUPERVISORS Agenda", "1. Approve the budget transfer.", "", "2. Receive the report."].join("\n")
  );
  assert.equal(stripPageFurniture("No footers here."), "No footers here.");
});
