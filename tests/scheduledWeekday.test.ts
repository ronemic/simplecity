import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = new URL("../scripts/scheduled-weekday.mjs", import.meta.url);
const { scheduledWeekday } = await import(script.href) as {
  scheduledWeekday: (schedule: string | undefined, now: Date) => number;
};
const weekday = (schedule: string | undefined, now: string) => scheduledWeekday(schedule, new Date(now));

test("a late scheduled run keeps the weekday it was scheduled for", () => {
  // Real start times: these four skipped Monday's longer lookback on December 28, 2026.
  assert.equal(weekday("0 15 * * *", "2026-12-29T00:04:30Z"), 1);
  assert.equal(weekday("30 15 * * *", "2026-12-29T00:16:09Z"), 1);
  assert.equal(weekday("15 16 * * *", "2026-12-29T00:36:57Z"), 1);
  assert.equal(weekday("30 16 * * *", "2026-12-29T00:42:27Z"), 1);
  // Monday, December 14 ran 21 hours late, past midnight Pacific as well.
  assert.equal(weekday("30 16 * * *", "2026-12-15T13:00:00Z"), 1);
});

test("a run on time, or late from Sunday, is read correctly", () => {
  assert.equal(weekday("0 10 * * *", "2026-12-28T10:00:00Z"), 1);
  assert.equal(weekday("0 10 * * *", "2026-12-28T09:59:59Z"), 7);
  assert.equal(weekday("30 16 * * *", "2026-12-14T08:08:00Z"), 7);
  assert.equal(weekday("0 10 * * *", "2026-12-29T16:45:00Z"), 2);
});

test("a run started by hand uses the current Pacific day", () => {
  assert.equal(weekday(undefined, "2026-12-29T01:00:00Z"), 1);
  assert.equal(weekday(undefined, "2026-12-28T07:00:00Z"), 7);
  assert.equal(weekday(undefined, "2026-12-28T08:00:00Z"), 1);
});

test("the script reads the schedule from GitHub's event file", () => {
  const folder = mkdtempSync(join(tmpdir(), "scheduled-weekday-"));
  try {
    const eventPath = join(folder, "event.json");
    // A cron a few minutes ahead of now was last due yesterday.
    const ahead = new Date(Date.now() + 5 * 60_000);
    writeFileSync(eventPath, JSON.stringify({ schedule: `${ahead.getUTCMinutes()} ${ahead.getUTCHours()} * * *` }));
    const printed = execFileSync(process.execPath, [fileURLToPath(script)], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_EVENT_PATH: eventPath }
    });
    const yesterday = new Date(ahead.getTime() - 24 * 60 * 60_000).getUTCDay() || 7;
    assert.equal(printed, `${yesterday}\n`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("every workflow with a Monday lookback uses the scheduled day of a daily cron", () => {
  const folder = new URL("../.github/workflows/", import.meta.url);
  let checked = 0;
  for (const name of readdirSync(folder)) {
    const workflow = readFileSync(new URL(name, folder), "utf8");
    assert.doesNotMatch(workflow, /date (?:-u )?\+%u/, `${name} reads the clock instead of the schedule`);
    if (!workflow.includes("scheduled-weekday.mjs")) continue;
    checked += 1;
    for (const [, cron] of workflow.matchAll(/cron: "([^"]+)"/g)) {
      assert.doesNotThrow(() => scheduledWeekday(cron, new Date()), `${name}: ${cron}`);
    }
  }
  assert.equal(checked, 6);
});
