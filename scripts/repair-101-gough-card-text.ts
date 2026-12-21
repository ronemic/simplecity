import "@/lib/env/bootstrap";
import { getServiceSupabaseClientForJurisdiction } from "@/lib/config/jurisdictions";
import { summaryCardTranslationFingerprint } from "@/lib/db/translationFingerprint";
import { writeAuditLog } from "@/lib/db/upsertMeetings";

// One reviewed card: the November 4, 2026 Budget and Finance Committee card for
// the 101 Gough Street loan. The committee continued the item (official action
// CONTINUED); the board approved it later, on November 18 and December 1. Its
// summary described that later approval as if it happened at this meeting.
const CARD_ID = "6b95f7de-8d48-4ccc-878e-5b49b7505e3d";
const EN_BEFORE =
  "The city approved a loan of up to $15,850,000 for the project.\n" +
  "The loan will fund acquisition and rehabilitation of 23 affordable rental units at 101 Gough Street as transitional housing for extremely low‑income households.";
const EN_AFTER =
  "The Budget and Finance Committee continued the proposed loan of up to $15,850,000 for the project to a later meeting.\n" +
  "The loan would fund acquisition and rehabilitation of 23 affordable rental units at 101 Gough Street as transitional housing for extremely low‑income households.";
const ES_BEFORE =
  "La ciudad aprobó un préstamo de hasta $15,850,000 para el proyecto.\n" +
  "El préstamo financiará la adquisición y rehabilitación de 23 unidades de alquiler asequibles en 101 Gough Street como vivienda transitoria para hogares de ingresos extremadamente bajos.";
const ES_AFTER =
  "El Comité de Presupuesto y Finanzas pospuso a una reunión posterior el préstamo propuesto de hasta $15,850,000 para el proyecto.\n" +
  "El préstamo financiaría la adquisición y rehabilitación de 23 unidades de alquiler asequibles en 101 Gough Street como vivienda transitoria para hogares de ingresos extremadamente bajos.";

const execute = process.argv.includes("--execute");
const db = getServiceSupabaseClientForJurisdiction("san-francisco");
const { data: card, error } = await db.from("summary_cards").select("*").eq("id", CARD_ID).single();
if (error || !card) throw new Error(error?.message || "Card not found.");

if (card.what_is_happening === EN_AFTER) {
  console.log("Already repaired.");
  process.exit(0);
}
if (card.what_is_happening !== EN_BEFORE || card.status !== "Tabled") {
  throw new Error("The card changed since review; refusing to overwrite.");
}

const { data: translations, error: translationError } = await db
  .from("summary_card_translations")
  .select("locale,what_is_happening,source_fingerprint")
  .eq("summary_card_id", CARD_ID);
if (translationError) throw new Error(translationError.message);
const oldFingerprint = summaryCardTranslationFingerprint(card);
const newFingerprint = summaryCardTranslationFingerprint({ ...card, what_is_happening: EN_AFTER });
const spanish = (translations || []).find(
  (row) => row.locale === "es" && row.source_fingerprint === oldFingerprint && row.what_is_happening === ES_BEFORE
);
if (!spanish) throw new Error("The Spanish translation changed since review; refusing to overwrite.");

console.log(`Would replace the summary of ${CARD_ID} in English and Spanish:\n  ${EN_AFTER.split("\n")[0]}\n  ${ES_AFTER.split("\n")[0]}`);
if (!execute) {
  console.log("Dry run only. Pass --execute to apply.");
  process.exit(0);
}

const { data: updated, error: updateError } = await db
  .from("summary_cards")
  .update({ what_is_happening: EN_AFTER })
  .eq("id", CARD_ID)
  .eq("what_is_happening", EN_BEFORE)
  .select("id");
if (updateError || updated?.length !== 1) throw new Error(updateError?.message || "Concurrent change prevented repair.");
const { error: spanishError } = await db
  .from("summary_card_translations")
  .update({ what_is_happening: ES_AFTER, source_fingerprint: newFingerprint })
  .eq("summary_card_id", CARD_ID)
  .eq("locale", "es")
  .eq("source_fingerprint", oldFingerprint);
if (spanishError) throw new Error(spanishError.message);
await writeAuditLog(db, {
  adminEmail: "system:repair-101-gough-card-text",
  action: "repair_card_summary",
  entityType: "summary_card",
  entityId: CARD_ID,
  jurisdictionSlug: "san-francisco",
  before: { what_is_happening: EN_BEFORE },
  after: { what_is_happening: EN_AFTER }
});
console.log("Repaired and logged.");
