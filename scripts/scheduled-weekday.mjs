// Prints the weekday (1 = Monday ... 7 = Sunday) a workflow run belongs to.
//
// GitHub starts scheduled runs hours late, up to 22 hours in December 2026, so
// the clock can already say Tuesday when Monday's run begins. Stepping back by
// the cron's own hour and minute gives the day the run was scheduled for, as
// long as it starts within 24 hours. A run started by hand has no schedule and
// uses the current Pacific day.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * @param {string | undefined} schedule The run's cron, such as "30 16 * * *" (UTC).
 * @param {Date} now
 */
export function scheduledWeekday(schedule, now) {
  if (!schedule) {
    const pacificDay = now.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
    return new Date(`${pacificDay}T00:00:00Z`).getUTCDay() || 7;
  }
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(schedule);
  if (!daily) throw new Error(`Expected a cron that runs once a day, got "${schedule}".`);
  const minutesIntoDay = Number(daily[2]) * 60 + Number(daily[1]);
  return new Date(now.getTime() - minutesIntoDay * 60_000).getUTCDay() || 7;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  const event = eventPath ? JSON.parse(readFileSync(eventPath, "utf8")) : {};
  console.log(scheduledWeekday(event.schedule, new Date()));
}
