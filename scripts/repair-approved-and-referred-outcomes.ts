import "@/lib/env/bootstrap";
import { readFile } from "node:fs/promises";
import { getServiceSupabaseClientForJurisdiction } from "@/lib/config/jurisdictions";
import { decisionOutcomeTranslationFingerprint } from "@/lib/db/translationFingerprint";
import { writeAuditLog } from "@/lib/db/upsertMeetings";
import {
  classifyDecisionOutcome,
  outcomeHeadline
} from "@/lib/outcomes/extractDecisionOutcome";

// Fixed to the reviewed outcomes in the plan file: Santa Barbara County
// "Approved and Referred" items stored as referred/continued before the parser
// learned that this wording means approved. Only these rows are touched; the
// meeting's other outcomes and cached explanations are left alone.
type Plan = {
  jurisdiction: "santa-barbara-county";
  outcomes: Array<{ id: string; summaryCardId: string; sourceText: string }>;
};

const plan = JSON.parse(
  await readFile(
    new URL("../docs/audits/2026-12-21-approved-and-referred-outcomes.json", import.meta.url),
    "utf8"
  )
) as Plan;
if (plan.jurisdiction !== "santa-barbara-county" || plan.outcomes.length !== 6) {
  throw new Error("The reviewed plan does not match this repair.");
}

const execute = process.argv.includes("--execute");
const db = getServiceSupabaseClientForJurisdiction(plan.jurisdiction);
const ids = plan.outcomes.map((outcome) => outcome.id);
const { data: rows, error } = await db
  .from("decision_outcomes")
  .select("id,summary_card_id,kind,headline,summary,vote,next_step,source_text")
  .in("id", ids);
if (error) throw new Error(error.message);
const { data: translations, error: translationError } = await db
  .from("decision_outcome_translations")
  .select("decision_outcome_id,locale,headline,summary,source_fingerprint")
  .in("decision_outcome_id", ids);
if (translationError) throw new Error(translationError.message);

let toRepair = 0;
let alreadyRepaired = 0;
for (const planned of plan.outcomes) {
  const row = (rows || []).find((candidate) => candidate.id === planned.id);
  if (!row || row.summary_card_id !== planned.summaryCardId || row.source_text !== planned.sourceText) {
    throw new Error(`${planned.id}: stored outcome changed since review; refusing to continue.`);
  }
  const kind = classifyDecisionOutcome(row.source_text || "");
  if (kind !== "approved") throw new Error(`${row.id}: the parser does not classify this as approved.`);
  const headline = outcomeHeadline(kind, row.source_text || "");
  if (row.kind === kind && row.headline === headline) {
    alreadyRepaired += 1;
    continue;
  }
  if (row.kind !== "continued" || row.headline !== "Referred" || !/ was referred\.$/.test(row.summary)) {
    throw new Error(`${row.id}: stored outcome is not the reviewed referred text; refusing to overwrite.`);
  }

  const after = {
    kind,
    headline,
    summary: row.summary.replace(/ was referred\.$/, ` was ${headline.toLowerCase()}.`)
  };
  const oldFingerprint = decisionOutcomeTranslationFingerprint(row);
  const newFingerprint = decisionOutcomeTranslationFingerprint({ ...row, ...after });
  const spanish = (translations || []).filter(
    (translation) =>
      translation.decision_outcome_id === row.id &&
      translation.locale === "es" &&
      translation.source_fingerprint === oldFingerprint &&
      / fue (?:remitido|derivado)\.$/.test(translation.summary)
  );
  toRepair += 1;
  console.log(
    `${row.id}: ${row.kind}/${row.headline} -> ${after.kind}/${after.headline} | ${spanish.length} Spanish translation(s) updated | ${after.summary.slice(0, 90).replace(/\s+/g, " ")}`
  );
  if (!execute) continue;

  const { data: updated, error: updateError } = await db
    .from("decision_outcomes")
    .update(after)
    .eq("id", row.id)
    .eq("kind", "continued")
    .eq("headline", "Referred")
    .select("id");
  if (updateError || updated?.length !== 1) {
    throw new Error(`${row.id}: ${updateError?.message || "concurrent change prevented repair"}`);
  }
  for (const translation of spanish) {
    const { error: translationUpdateError } = await db
      .from("decision_outcome_translations")
      .update({
        headline: "Aprobado",
        summary: translation.summary.replace(/ fue (?:remitido|derivado)\.$/, " fue aprobado."),
        source_fingerprint: newFingerprint
      })
      .eq("decision_outcome_id", row.id)
      .eq("locale", "es")
      .eq("source_fingerprint", oldFingerprint);
    if (translationUpdateError) throw new Error(`${row.id}: ${translationUpdateError.message}`);
  }
  const { data: verified } = await db
    .from("decision_outcomes")
    .select("kind,headline,summary")
    .eq("id", row.id)
    .single();
  if (verified?.kind !== after.kind || verified?.headline !== after.headline || verified?.summary !== after.summary) {
    throw new Error(`${row.id}: read-back failed.`);
  }
  await writeAuditLog(db, {
    adminEmail: "system:repair-approved-and-referred-outcomes",
    action: "repair_decision_outcome",
    entityType: "decision_outcome",
    entityId: row.id,
    jurisdictionSlug: plan.jurisdiction,
    before: { kind: row.kind, headline: row.headline, summary: row.summary },
    after
  });
}

console.log(
  `${execute ? "Repaired" : "Would repair"} ${toRepair} outcome(s); ${alreadyRepaired} already repaired.`
);
if (!execute) console.log("Dry run only. Pass --execute to apply the reviewed plan.");
