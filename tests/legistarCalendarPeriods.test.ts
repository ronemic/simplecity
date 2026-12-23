import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright";
import {
  additionalLegistarPeriods,
  legistarDateIsInPeriod,
  showLegistarCalendarPeriod
} from "@/lib/sources/legistar";

const december = new Date("2026-12-23T20:00:00Z");
const january = new Date("2027-01-04T20:00:00Z");
const june = new Date("2026-06-15T20:00:00Z");

test("a daily run also reads next month, across the year boundary", () => {
  assert.deepEqual(additionalLegistarPeriods("This Month", {}, december), ["Next Month"]);
  assert.deepEqual(additionalLegistarPeriods("This Month", {}, june), ["Next Month"]);
  assert.deepEqual(additionalLegistarPeriods("This Year", {}, december), ["Next Month"]);
  assert.deepEqual(additionalLegistarPeriods("This Year", {}, june), []);
  assert.deepEqual(additionalLegistarPeriods("This Month", { monthsForward: 0 }, december), []);
});

test("the weekly refresh reaches into the neighboring year when its window does", () => {
  assert.deepEqual(additionalLegistarPeriods("This Year", { monthsBack: 3 }, december), ["Next Month"]);
  assert.deepEqual(additionalLegistarPeriods("This Year", { monthsBack: 3 }, january), ["Last Year"]);
  assert.deepEqual(additionalLegistarPeriods("This Year", { monthsBack: 3 }, june), []);
  assert.deepEqual(additionalLegistarPeriods("This Year", { allVisible: true }, december), []);
});

test("next month is worked out in Pacific time", () => {
  const stillDecember = new Date("2027-01-01T05:00:00Z");
  assert.equal(legistarDateIsInPeriod("1/5/2027", "Next Month", stillDecember), true);
  assert.equal(legistarDateIsInPeriod("12/8/2026", "Next Month", december), false);
  assert.equal(legistarDateIsInPeriod("1/5/2028", "Next Month", december), false);
  assert.equal(legistarDateIsInPeriod("11/3/2026", "Last Year", january), true);
});

function calendarPage(grids: string[]) {
  let reads = 0;
  const locator = (selector: string) => ({
    count: async () => 1,
    click: async () => undefined,
    inputValue: async () => "Next Month",
    innerText: async () =>
      selector.endsWith("gridCalendar") ? grids[Math.min(reads++, grids.length - 1)] : ""
  });
  return {
    page: {
      url: () => "https://city.legistar.com/Calendar.aspx",
      locator,
      waitForLoadState: async () => undefined,
      waitForTimeout: async () => undefined
    } as unknown as Page,
    reads: () => reads
  };
}

function monthOffset(offset: number) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", year: "numeric", month: "numeric"
  }).formatToParts(new Date());
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const date = new Date(Date.UTC(get("year"), get("month") - 1 + offset, 5));
  return `City Council ${date.getUTCMonth() + 1}/5/${date.getUTCFullYear()}`;
}

test("waits until the grid lists next month, not just the menu", async () => {
  const { page, reads } = calendarPage([monthOffset(0), monthOffset(0), monthOffset(1)]);
  assert.equal(await showLegistarCalendarPeriod(page, "Next Month", () => undefined), true);
  assert.equal(reads(), 3);
});

test("a grid that never changes is reported and not read as next month", async () => {
  const logs: string[] = [];
  const { page } = calendarPage([monthOffset(0)]);
  assert.equal(await showLegistarCalendarPeriod(page, "Next Month", (line) => logs.push(line)), false);
  assert.match(logs[0], /Could not show Next Month/);
});

test("an empty next month counts as shown", async () => {
  const { page } = calendarPage(["No records were found."]);
  assert.equal(await showLegistarCalendarPeriod(page, "Next Month", () => undefined), true);
});
