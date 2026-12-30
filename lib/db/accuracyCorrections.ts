import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Corrections that a person or the accuracy check proved against the official
 * source. They are recorded in admin_audit_log, and they hold for as long as the
 * official text they were made from does. Without this, any run that rewrites a
 * card for another reason, such as a change to our own prompt or parser, puts the
 * old mistake back.
 */
export const ACCURACY_CORRECTION = "accuracy_correction";
export const UNDO_ACCURACY_CORRECTION = "undo_accuracy_correction";
/** Logged when changed official text replaced a correction, so it can be rechecked. */
export const ACCURACY_CORRECTION_SUPERSEDED = "accuracy_correction_superseded";

const CORRECTION_ACTIONS = new Set([
  ACCURACY_CORRECTION,
  UNDO_ACCURACY_CORRECTION,
  ACCURACY_CORRECTION_SUPERSEDED
]);
const NOT_FIELDS = new Set(["sourceUrl", "reason"]);
// Keeps an id filter well inside the request URL limit.
const ID_BATCH = 100;

type CorrectionLogRow = {
  action: string;
  entity_type: string;
  entity_id: string;
  created_at: string;
  after: Record<string, unknown> | null;
};

/** Fields still held by a correction, given one row's log entries, oldest first. */
export function activeCorrectionFields(entries: Array<Pick<CorrectionLogRow, "action" | "after">>) {
  const fields = new Set<string>();
  for (const entry of entries) {
    if (entry.action === ACCURACY_CORRECTION_SUPERSEDED) {
      fields.clear();
      continue;
    }
    for (const field of Object.keys(entry.after || {})) {
      if (NOT_FIELDS.has(field)) continue;
      if (entry.action === UNDO_ACCURACY_CORRECTION) fields.delete(field);
      else fields.add(field);
    }
  }
  return fields;
}

/** The corrected fields of each given row. Rows without a correction are left out. */
export async function loadActiveCorrections(
  supabase: SupabaseClient,
  table: "summary_cards" | "decision_outcomes",
  ids: string[]
): Promise<Map<string, Set<string>>> {
  const entriesById = new Map<string, CorrectionLogRow[]>();
  for (let start = 0; start < ids.length; start += ID_BATCH) {
    const { data, error } = await supabase
      .from("admin_audit_log")
      .select("action,entity_type,entity_id,after,created_at")
      .in("entity_id", ids.slice(start, start + ID_BATCH));
    // Going on without them would overwrite corrected text, so stop here instead.
    if (error) throw new Error(`Failed to read accuracy corrections: ${error.message}`);
    const entries = ((data || []) as CorrectionLogRow[])
      .filter((entry) => entry.entity_type === table && CORRECTION_ACTIONS.has(entry.action))
      .sort((left, right) => Date.parse(left.created_at) - Date.parse(right.created_at));
    for (const entry of entries) {
      entriesById.set(entry.entity_id, [...(entriesById.get(entry.entity_id) || []), entry]);
    }
  }
  const active = new Map<string, Set<string>>();
  for (const [id, entries] of entriesById) {
    const fields = activeCorrectionFields(entries);
    if (fields.size > 0) active.set(id, fields);
  }
  return active;
}

/** The corrected fields that `after` changes, as before/after for the audit log, or null. */
export function supersededFields(
  fields: Iterable<string>,
  before: Record<string, unknown>,
  after: Record<string, unknown>
) {
  const changed = [...fields].filter(
    (field) => field in after &&
      JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null)
  );
  if (changed.length === 0) return null;
  const pick = (row: Record<string, unknown>) =>
    Object.fromEntries(changed.map((field) => [field, row[field] ?? null]));
  return { before: pick(before), after: pick(after) };
}
