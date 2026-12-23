import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  repairReviewedOutcomes,
  type ReviewedOutcomePlan
} from "@/lib/db/reviewedOutcomeRepair";
import { decisionOutcomeTranslationFingerprint } from "@/lib/db/translationFingerprint";
import { decisionOutcomeTranslationIssues } from "@/lib/i18n/decisionOutcome";

type Row = Record<string, unknown>;

const plan = JSON.parse(
  readFileSync(
    new URL("../docs/audits/2026-12-22-san-francisco-stale-outcomes.json", import.meta.url),
    "utf8"
  )
) as ReviewedOutcomePlan;
const changes = plan.rows.filter((row) => row.action !== "keep");

/** In-memory tables with the updated_at trigger and the translation cascade. */
function fakeDatabase() {
  const tables: Record<string, Row[]> = {
    decision_outcomes: structuredClone(changes.map((change) => change.before as Row)),
    decision_outcome_translations: structuredClone(
      changes.flatMap((change) => change.translationsBefore as Row[])
    ),
    admin_audit_log: []
  };
  let writes = 0;
  const from = (table: string) => {
    let mutate: ((matched: Row[]) => void) | null = null;
    const filters: Array<(row: Row) => boolean> = [];
    const query = {
      select: () => query,
      in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), query),
      eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), query),
      update: (values: Row) => {
        mutate = (matched) => matched.forEach((row) => {
          for (const [key, value] of Object.entries(values)) if (key !== "raw_llm_json") row[key] = value;
          row.updated_at = "2026-12-23T00:00:00+00:00";
        });
        return query;
      },
      delete: () => {
        mutate = (matched) => {
          const ids = matched.map((row) => row.id);
          tables[table] = tables[table].filter((row) => !ids.includes(row.id));
          tables.decision_outcome_translations = tables.decision_outcome_translations.filter(
            (row) => !ids.includes(row.decision_outcome_id)
          );
        };
        return query;
      },
      insert: async (row: Row) => (tables[table].push(row), { error: null }),
      then: (resolve: (value: unknown) => void) => {
        const matched = tables[table].filter((row) => filters.every((filter) => filter(row)));
        const data = structuredClone(matched);
        if (mutate) {
          writes += 1;
          mutate(matched);
        }
        resolve({ data, error: null });
      }
    };
    return query;
  };
  return { db: { from } as never, tables, writes: () => writes };
}

const run = (db: never, execute: boolean) =>
  repairReviewedOutcomes(db, plan, { execute, adminEmail: "system:test" });

test("the San Francisco plan changes only rows reviewed as wrong", () => {
  assert.equal(plan.rows.length, 43);
  assert.equal(new Set(plan.rows.map((row) => row.outcomeId)).size, 43);
  assert.equal(changes.length, 39);
  assert.ok(changes.every((row) => row.verdict === "wrong"));
  assert.ok(plan.rows.every((row) => row.action !== "keep" || row.verdict !== "wrong"));
});

test("corrected San Francisco outcomes carry a Spanish translation the site will show", () => {
  const updates = changes.filter((change) => change.action === "update");
  assert.equal(updates.length, 8);
  for (const { after, translationAfter } of updates) {
    assert.deepEqual(decisionOutcomeTranslationIssues(after as never, translationAfter as never), []);
    assert.equal(
      translationAfter!.source_fingerprint,
      decisionOutcomeTranslationFingerprint(after as never)
    );
  }
});

test("a dry run writes nothing", async () => {
  const { db, tables, writes } = fakeDatabase();
  assert.deepEqual(await run(db, false), { deleted: 31, updated: 8, alreadyRepaired: 0 });
  assert.equal(writes(), 0);
  assert.equal(tables.admin_audit_log.length, 0);
});

test("the repair removes and corrects outcomes with their translations, once", async () => {
  const { db, tables, writes } = fakeDatabase();
  assert.deepEqual(await run(db, true), { deleted: 31, updated: 8, alreadyRepaired: 0 });
  assert.equal(tables.decision_outcomes.length, 8);
  assert.equal(tables.decision_outcome_translations.length, 8);
  assert.equal(tables.admin_audit_log.length, 39);
  for (const outcome of tables.decision_outcomes) {
    const translation = tables.decision_outcome_translations.find(
      (row) => row.decision_outcome_id === outcome.id
    );
    assert.equal(
      translation?.source_fingerprint,
      decisionOutcomeTranslationFingerprint(outcome as never)
    );
  }

  const written = writes();
  assert.deepEqual(await run(db, true), { deleted: 0, updated: 0, alreadyRepaired: 39 });
  assert.equal(writes(), written);
});

test("one changed outcome or translation stops the repair before any write", async () => {
  for (const table of ["decision_outcomes", "decision_outcome_translations"]) {
    const { db, tables, writes } = fakeDatabase();
    tables[table].at(-1)!.summary = "Edited after the review.";
    await assert.rejects(run(db, true), /changed since review; nothing was written/);
    assert.equal(writes(), 0);
  }
});

test("a repair cut short between an outcome and its translation can be finished", async () => {
  const { db, tables } = fakeDatabase();
  const update = changes.find((change) => change.action === "update")!;
  Object.assign(tables.decision_outcomes.find((row) => row.id === update.outcomeId)!, update.after, {
    updated_at: "2026-12-23T00:00:00+00:00"
  });
  assert.deepEqual(await run(db, true), { deleted: 31, updated: 8, alreadyRepaired: 0 });
  assert.equal(
    tables.decision_outcome_translations.find((row) => row.decision_outcome_id === update.outcomeId)?.headline,
    update.translationAfter!.headline
  );
});
