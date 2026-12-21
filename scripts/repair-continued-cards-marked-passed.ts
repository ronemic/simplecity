import "@/lib/env/bootstrap";
import { readFile } from "node:fs/promises";
import {
  getServiceSupabaseClientForJurisdiction,
  type JurisdictionSlug
} from "@/lib/config/jurisdictions";
import { summaryCardTranslationFingerprint } from "@/lib/db/translationFingerprint";
import { writeAuditLog } from "@/lib/db/upsertMeetings";
import type { SummaryCardRow } from "@/lib/types";

// Fixed to the individually reviewed cards in the plan file. Each card's stored
// model input shows the official action for its meeting as a continuance, yet the
// card says Passed. This is not a general backfill.
type Plan = {
  from: "Passed";
  to: "Tabled";
  cards: Array<{ id: string; jurisdiction: JurisdictionSlug; agendaItem: string; officialAction: string }>;
};

const plan = JSON.parse(
  await readFile(
    new URL("../docs/audits/2026-12-21-continued-cards-marked-passed.json", import.meta.url),
    "utf8"
  )
) as Plan;
if (plan.from !== "Passed" || plan.to !== "Tabled" || plan.cards.length !== 51) {
  throw new Error("The reviewed plan does not match this repair.");
}
if (!plan.cards.every((card) => /^(?:continued|tabled)\b/i.test(card.officialAction.trim()))) {
  throw new Error("A planned card's official action is not a continuance.");
}

const execute = process.argv.includes("--execute");
const OFFICIAL_CONTINUANCE = /^Recommended action:\s*(?:continued|tabled)\b/im;
let toRepair = 0;
let alreadyRepaired = 0;

for (const jurisdiction of Array.from(new Set(plan.cards.map((card) => card.jurisdiction)))) {
  const db = getServiceSupabaseClientForJurisdiction(jurisdiction);
  const planned = plan.cards.filter((card) => card.jurisdiction === jurisdiction);
  const ids = planned.map((card) => card.id);
  const { data: cards, error } = await db.from("summary_cards").select("*").in("id", ids);
  if (error) throw new Error(error.message);
  const { data: translations, error: translationError } = await db
    .from("summary_card_translations")
    .select("summary_card_id,locale,status,source_fingerprint")
    .in("summary_card_id", ids);
  if (translationError) throw new Error(translationError.message);

  for (const plannedCard of planned) {
    const card = (cards || []).find((row) => row.id === plannedCard.id) as
      | (SummaryCardRow & { model_input_text?: string | null })
      | undefined;
    if (!card) throw new Error(`${plannedCard.id}: card no longer exists; refusing to continue.`);
    if (card.status === plan.to) {
      alreadyRepaired += 1;
      continue;
    }
    if (card.status !== plan.from) {
      throw new Error(`${card.id}: status is now ${card.status}; refusing to overwrite.`);
    }
    if (!OFFICIAL_CONTINUANCE.test(card.model_input_text || "")) {
      throw new Error(`${card.id}: stored input no longer shows a continuance.`);
    }

    toRepair += 1;
    const oldFingerprint = summaryCardTranslationFingerprint(card);
    const newFingerprint = summaryCardTranslationFingerprint({ ...card, status: plan.to });
    // Status is not translated text, so a translation that was current stays current.
    const currentTranslations = (translations || []).filter(
      (row) => row.summary_card_id === card.id && row.source_fingerprint === oldFingerprint
    );
    console.log(
      `${jurisdiction} ${card.id}: Passed -> Tabled (${plannedCard.officialAction.slice(0, 40)}) ` +
        `| ${currentTranslations.length} translation(s) carried | ${(card.agenda_item || "").slice(0, 60)}`
    );
    if (!execute) continue;

    const { data: updated, error: updateError } = await db
      .from("summary_cards")
      .update({ status: plan.to })
      .eq("id", card.id)
      .eq("status", plan.from)
      .select("id");
    if (updateError || updated?.length !== 1) {
      throw new Error(`${card.id}: ${updateError?.message || "concurrent change prevented repair"}`);
    }
    for (const translation of currentTranslations) {
      const { error: carryError } = await db
        .from("summary_card_translations")
        .update({ status: plan.to, source_fingerprint: newFingerprint })
        .eq("summary_card_id", card.id)
        .eq("locale", translation.locale)
        .eq("source_fingerprint", oldFingerprint);
      if (carryError) throw new Error(`${card.id}: ${carryError.message}`);
    }
    const { data: verified, error: verifyError } = await db
      .from("summary_cards")
      .select("status")
      .eq("id", card.id)
      .single();
    if (verifyError || verified?.status !== plan.to) throw new Error(`${card.id}: read-back failed.`);
    await writeAuditLog(db, {
      adminEmail: "system:repair-continued-cards-marked-passed",
      action: "repair_card_status",
      entityType: "summary_card",
      entityId: card.id,
      jurisdictionSlug: jurisdiction,
      before: { status: plan.from },
      after: { status: plan.to, officialAction: plannedCard.officialAction }
    });
  }
}

console.log(
  `${execute ? "Repaired" : "Would repair"} ${toRepair} card(s); ${alreadyRepaired} already repaired.`
);
if (!execute) console.log("Dry run only. Pass --execute to apply the reviewed plan.");
