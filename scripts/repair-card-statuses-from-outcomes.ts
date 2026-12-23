import "@/lib/env/bootstrap";
import { readFile, writeFile } from "node:fs/promises";
import {
  getServiceSupabaseClientForJurisdiction,
  KNOWN_JURISDICTION_SLUGS,
  type JurisdictionSlug
} from "@/lib/config/jurisdictions";
import {
  applyCardStatusChange,
  findCardStatusChanges,
  type OutcomeForStatusSync
} from "@/lib/db/cardStatusSync";
import { writeAuditLog } from "@/lib/db/upsertMeetings";

// Repairs published cards whose status still contradicts a recorded result. The
// pipeline now does this as results arrive, but it skips meetings whose source has
// not changed, so older cards need this once.
//
// A dry run saves every proposed change to the plan file for review. --execute
// applies only changes that are in that file and still hold in the database.
const PAGE_SIZE = 1000;

type PlannedChange = {
  cardId: string;
  jurisdiction: JurisdictionSlug;
  meetingDate: string;
  card: string;
  from: string;
  to: string;
  result: string;
};

const planPath = process.argv.find((value) => value.startsWith("--plan="))?.slice("--plan=".length);
if (!planPath) throw new Error("Pass --plan=<file> to say where the reviewed plan is kept.");
const execute = process.argv.includes("--execute");

async function pastOutcomes(jurisdiction: JurisdictionSlug) {
  const db = getServiceSupabaseClientForJurisdiction(jurisdiction);
  const outcomes: Array<OutcomeForStatusSync & { meetings: { date_text: string | null } }> = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await db
      .from("decision_outcomes")
      .select(
        "id,summary_card_id,kind,headline,source_text,match_method,match_score," +
          "meetings!inner(status,date_text),summary_cards!inner(is_published)"
      )
      .eq("jurisdiction_slug", jurisdiction)
      .eq("meetings.status", "Past")
      .eq("summary_cards.is_published", true)
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`${jurisdiction}: ${error.message}`);
    outcomes.push(...((data || []) as unknown as typeof outcomes));
    if ((data || []).length < PAGE_SIZE) return { db, outcomes };
  }
}

const reviewed = execute
  ? new Map(
      (JSON.parse(await readFile(planPath, "utf8")) as { changes: PlannedChange[] }).changes.map(
        (change) => [change.cardId, change]
      )
    )
  : null;
const planned: PlannedChange[] = [];
let applied = 0;
let notReviewed = 0;

for (const slug of KNOWN_JURISDICTION_SLUGS) {
  const { db, outcomes } = await pastOutcomes(slug);
  const dates = new Map(outcomes.map((row) => [row.summary_card_id, row.meetings.date_text]));
  let count = 0;
  for (const change of await findCardStatusChanges(db, outcomes)) {
    const review = reviewed?.get(change.card.id);
    if (reviewed && (review?.from !== change.from || review.to !== change.to)) {
      notReviewed += 1;
      continue;
    }
    count += 1;
    planned.push({
      cardId: change.card.id,
      jurisdiction: slug,
      meetingDate: dates.get(change.card.id) || "",
      card: String(change.card.agenda_item || "").replace(/\s+/g, " ").slice(0, 120),
      from: change.from,
      to: change.to,
      result: change.outcome.headline
    });
    if (!execute || !(await applyCardStatusChange(db, change))) continue;
    applied += 1;
    await writeAuditLog(db, {
      adminEmail: "system:repair-card-statuses-from-outcomes",
      action: "repair_card_status",
      entityType: "summary_card",
      entityId: change.card.id,
      jurisdictionSlug: slug,
      before: { status: change.from },
      after: { status: change.to, result: change.outcome.headline }
    });
  }
  console.log(`${slug}: ${count} of ${outcomes.length} card(s) with a result`);
}

if (execute) {
  console.log(`Updated ${applied} card status(es); skipped ${notReviewed} change(s) not in the plan.`);
} else {
  await writeFile(planPath, `${JSON.stringify({ changes: planned }, null, 1)}\n`);
  console.log(`Dry run: ${planned.length} change(s) saved to ${planPath}. Nothing was written to a database.`);
}
