import { isDeepStrictEqual } from "node:util";
import type { SupabaseClient } from "@supabase/supabase-js";
import { writeAuditLog } from "@/lib/db/upsertMeetings";

type Row = Record<string, unknown>;

export type ReviewedOutcomeRow = {
  outcomeId: string;
  cardId: string;
  card: string;
  verdict: "correct" | "wrong" | "unclear";
  action: "keep" | "delete" | "update";
  reason: string;
  /** The full stored rows at review time; absent on rows that are kept. */
  before?: Row & { id: string; updated_at: string };
  translationsBefore?: Array<Row & { id: string; updated_at: string }>;
  /** Only the columns a correction changes. */
  after?: Row;
  translationAfter?: Row;
};

export type ReviewedOutcomePlan = {
  reviewed: string;
  jurisdiction: string;
  rows: ReviewedOutcomeRow[];
};

const TRANSLATION_COLUMNS =
  "id,decision_outcome_id,locale,headline,summary,vote,next_step,source_fingerprint,translation_status,translated_at,reviewed_at,created_at,updated_at";

/** Everything but updated_at, which the table's trigger moves on each write. */
function matchesAfter(current: Row, before: Row, after: Row) {
  const expected: Row = { ...before, ...after };
  return Object.keys(expected).every(
    (key) => key === "updated_at" || isDeepStrictEqual(current[key], expected[key])
  );
}

/**
 * Apply individually reviewed corrections and deletions to stored outcomes and
 * their translations. Every row is compared with its reviewed state before the
 * first write, so one changed row stops the whole run. A run that was cut short
 * can be repeated: rows already in their final state are skipped.
 */
export async function repairReviewedOutcomes(
  db: SupabaseClient,
  plan: ReviewedOutcomePlan,
  options: { execute: boolean; adminEmail: string; log?: (message: string) => void }
) {
  const log = options.log || (() => undefined);
  const changes = plan.rows.filter((row) => row.action !== "keep");
  for (const change of changes) {
    if (
      change.verdict !== "wrong" ||
      change.before?.id !== change.outcomeId ||
      change.before.summary_card_id !== change.cardId ||
      !change.translationsBefore ||
      (change.action === "update") !== Boolean(change.after && change.translationAfter)
    ) {
      throw new Error(`${change.outcomeId}: the plan entry is incomplete.`);
    }
  }

  const ids = changes.map((change) => change.outcomeId);
  const outcomes = await db.from("decision_outcomes").select("*").in("id", ids);
  if (outcomes.error) throw new Error(outcomes.error.message);
  const translations = await db
    .from("decision_outcome_translations")
    .select(TRANSLATION_COLUMNS)
    .in("decision_outcome_id", ids);
  if (translations.error) throw new Error(translations.error.message);

  const pending = changes.map((change) => {
    const before = change.before!;
    const current = ((outcomes.data || []) as Row[]).find((row) => row.id === change.outcomeId);
    const currentTranslations = ((translations.data || []) as Row[]).filter(
      (row) => row.decision_outcome_id === change.outcomeId
    );
    // Deleting an outcome cascades to its translations.
    if (!current && change.action === "delete") {
      return { change, outcomePending: false, translationsPending: [] };
    }
    const outcomeDone = Boolean(
      current && change.after && matchesAfter(current, before, change.after)
    );
    if (!outcomeDone && !isDeepStrictEqual(current, before)) {
      throw new Error(`${change.outcomeId}: stored outcome changed since review; nothing was written.`);
    }
    if (currentTranslations.length !== change.translationsBefore!.length) {
      throw new Error(`${change.outcomeId}: stored translations changed since review; nothing was written.`);
    }
    const translationsPending = change.translationsBefore!.filter((reviewed) => {
      const stored = currentTranslations.find((row) => row.id === reviewed.id);
      if (stored && change.translationAfter && matchesAfter(stored, reviewed, change.translationAfter)) {
        return false;
      }
      if (!isDeepStrictEqual(stored, reviewed)) {
        throw new Error(`${change.outcomeId}: stored translation changed since review; nothing was written.`);
      }
      return true;
    });
    return { change, outcomePending: !outcomeDone, translationsPending };
  });

  const result = { deleted: 0, updated: 0, alreadyRepaired: 0 };
  for (const { change, outcomePending, translationsPending } of pending) {
    if (!outcomePending && translationsPending.length === 0) {
      result.alreadyRepaired += 1;
      log(`${change.outcomeId}: already repaired`);
      continue;
    }
    const before = change.before!;
    result[change.action === "delete" ? "deleted" : "updated"] += 1;
    log(
      `${change.outcomeId}: ${change.action} "${before.headline}"` +
        `${change.after ? ` -> "${change.after.headline}"` : ""} | ` +
        `${translationsPending.length} translation(s) | ${change.card.slice(0, 70).replace(/\s+/g, " ")}`
    );
    if (!options.execute) continue;

    if (outcomePending) {
      // The updated_at filter makes a write that raced this run match no row.
      const mutation = change.after
        ? db.from("decision_outcomes").update(change.after)
        : db.from("decision_outcomes").delete();
      const { data, error } = await mutation
        .eq("id", change.outcomeId)
        .eq("updated_at", before.updated_at)
        .select("id");
      if (error || data?.length !== 1) {
        throw new Error(`${change.outcomeId}: ${error?.message || "a concurrent change prevented the repair"}`);
      }
    }
    if (change.action === "update") {
      for (const translation of translationsPending) {
        // The stored model output describes the replaced text.
        const { data, error } = await db
          .from("decision_outcome_translations")
          .update({ ...change.translationAfter, raw_llm_json: null })
          .eq("id", translation.id)
          .eq("updated_at", translation.updated_at)
          .select("id");
        if (error || data?.length !== 1) {
          throw new Error(`${change.outcomeId}: ${error?.message || "a concurrent change prevented the translation repair"}`);
        }
      }
    } else {
      const left = await db
        .from("decision_outcome_translations")
        .select("id")
        .eq("decision_outcome_id", change.outcomeId);
      if (left.error || left.data?.length) {
        throw new Error(`${change.outcomeId}: ${left.error?.message || "translations were left behind"}`);
      }
    }
    await writeAuditLog(db, {
      adminEmail: options.adminEmail,
      action: change.action === "delete" ? "delete_decision_outcome" : "repair_decision_outcome",
      entityType: "decision_outcome",
      entityId: change.outcomeId,
      jurisdictionSlug: plan.jurisdiction,
      before: { outcome: before, translations: change.translationsBefore },
      after: change.after ? { ...change.after, reason: change.reason } : { reason: change.reason }
    });
  }
  return result;
}
