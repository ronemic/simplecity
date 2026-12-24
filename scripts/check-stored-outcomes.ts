import "@/lib/env/bootstrap";
import { writeFile } from "node:fs/promises";
import {
  getJurisdictionBySlug,
  getServiceSupabaseClientForJurisdiction,
  KNOWN_JURISDICTION_SLUGS
} from "@/lib/config/jurisdictions";
import { loadStoredMeetingsWithDocuments } from "@/lib/db/storedMeetingDocuments";
import {
  findStoredOutcomeDifferences,
  readOnlyClient,
  type StoredOutcomeDifference
} from "@/lib/db/storedOutcomeCheck";
import { applySfgovMinutesActions } from "@/lib/sources/sfgov";

// Lists published decision results that differ from what the saved official
// records say today. Read-only: it never writes to a database, calls a language
// model or visits a government site.
//
//   npm run outcomes:check -- --out=stored-results.json
//   npm run outcomes:check -- --jurisdiction=mountain-view --days=90
const DEFAULT_DAYS = 365;
const LABELS: Record<StoredOutcomeDifference["type"], string> = {
  result: "different decision",
  details: "different headline, vote or date",
  missing: "result not shown",
  unsupported: "shown, but not found in the record"
};

function argument(name: string) {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length) || null;
}

async function main() {
  const days = Number(argument("days") || DEFAULT_DAYS);
  if (!Number.isFinite(days) || days <= 0) throw new Error("--days must be a positive number.");
  const requested = argument("jurisdiction");
  const slugs: readonly string[] = requested ? [requested] : KNOWN_JURISDICTION_SLUGS;
  const out = argument("out");
  const differences: StoredOutcomeDifference[] = [];
  const failed: string[] = [];

  for (const slug of slugs) {
    const jurisdiction = getJurisdictionBySlug(slug);
    if (!jurisdiction) throw new Error(`Unknown jurisdiction: ${slug}`);
    try {
      const supabase = readOnlyClient(getServiceSupabaseClientForJurisdiction(jurisdiction.slug));
      const meetings = (await loadStoredMeetingsWithDocuments(supabase, jurisdiction, {
        lookbackDays: days,
        documentTypes: ["Minutes", "Accessible Minutes"]
      })).filter((meeting) => meeting.status === "Past");
      const found: StoredOutcomeDifference[] = [];
      for (const meeting of meetings) {
        if (jurisdiction.slug === "san-francisco") applySfgovMinutesActions(meeting);
        found.push(...await findStoredOutcomeDifferences(supabase, meeting, jurisdiction));
      }
      differences.push(...found);
      const counts = Object.entries(LABELS).flatMap(([type, label]) => {
        const count = found.filter((difference) => difference.type === type).length;
        return count > 0 ? [`${count} ${label}`] : [];
      });
      console.log(`${jurisdiction.name}: ${meetings.length} past meeting(s); ${counts.join(", ") || "no differences"}`);
    } catch (error) {
      failed.push(slug);
      console.error(`${jurisdiction.name}: not checked: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const wrong = differences.filter((difference) => difference.type === "result");
  if (wrong.length > 0) console.log("\nThe site shows a different decision than the record:");
  for (const { jurisdiction, date, card, stored, official } of wrong) {
    console.log(`- ${jurisdiction}, ${date}: "${card.slice(0, 90)}" shows "${stored!.headline}"; the record says "${official!.headline}"`);
  }
  if (out) {
    await writeFile(out, `${JSON.stringify({ checkedAt: new Date().toISOString(), days, notChecked: failed, differences }, null, 2)}\n`);
    console.log(`\nSaved all ${differences.length} difference(s) to ${out}.`);
  } else if (differences.length > 0) {
    console.log("\nPass --out=<file> to save every difference with its source text.");
  }
  console.log("Nothing was changed in any database.");
  if (failed.length > 0) {
    console.error(`Incomplete: ${failed.join(", ")} could not be checked.`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
