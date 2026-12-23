import "@/lib/env/bootstrap";
import { readFile } from "node:fs/promises";
import { getServiceSupabaseClientForJurisdiction } from "@/lib/config/jurisdictions";
import {
  repairReviewedOutcomes,
  type ReviewedOutcomePlan
} from "@/lib/db/reviewedOutcomeRepair";

// Fixed to the 43 individually reviewed San Francisco outcomes in the plan
// file. This is not a cleanup of every outcome the parser no longer produces:
// three of these were correct.
const plan = JSON.parse(
  await readFile(
    new URL("../docs/audits/2026-12-22-san-francisco-stale-outcomes.json", import.meta.url),
    "utf8"
  )
) as ReviewedOutcomePlan;
if (plan.jurisdiction !== "san-francisco" || plan.rows.length !== 43) {
  throw new Error("The reviewed plan does not match this repair.");
}

const execute = process.argv.includes("--execute");
const result = await repairReviewedOutcomes(
  getServiceSupabaseClientForJurisdiction(plan.jurisdiction),
  plan,
  { execute, adminEmail: "system:repair-san-francisco-stale-outcomes", log: console.log }
);
console.log(
  `${execute ? "Deleted" : "Would delete"} ${result.deleted} and ${execute ? "corrected" : "correct"} ` +
    `${result.updated} outcome(s); ${result.alreadyRepaired} already repaired.`
);
if (!execute) console.log("Dry run only. Pass --execute to apply the reviewed plan.");
