import assert from "node:assert/strict";
import test from "node:test";
import { withCorrectionLog } from "./support/correctionLog";
import { reconcileDecisionOutcomesForMeeting } from "@/lib/db/upsertDecisionOutcomes";
import type { LlmReadyMeeting } from "@/lib/types";

type Row = Record<string, unknown>;

const TITLES: Record<string, string> = {
  paving: "Adopt the Castro Street paving contract",
  playground: "Award the Rengstorff Park playground contract",
  roof: "Approve the library roof repair agreement",
  fees: "Set the community garden plot fees"
};

/** An in-memory decision_outcomes table with the two unique rules of the real one. */
function database(cardIds: string[]) {
  const cards: Row[] = cardIds.map((id) => ({
    id, source_item_id: id, agenda_item: TITLES[id], source_url: "https://example.com/agenda.pdf",
    created_at: "2026-07-01T00:00:00Z", is_published: true, status: "Upcoming vote"
  }));
  let outcomes: Row[] = [];
  let failUpserts: { code: string; message: string } | null = null;

  const conflict = (rows: Row[]) => {
    for (const [name, key] of [
      ["decision_outcomes_summary_card_id_key", (row: Row) => String(row.summary_card_id)],
      ["decision_outcomes_meeting_item_idx", (row: Row) => `${row.meeting_id}|${row.matched_item_key}`]
    ] as const) {
      if (new Set(rows.map(key)).size !== rows.length) {
        return { code: "23505", message: `duplicate key value violates unique constraint "${name}"` };
      }
    }
    return null;
  };
  const upsert = (rows: Row[], target: string) => {
    if (failUpserts) return { data: null, error: failUpserts };
    let next = outcomes;
    const saved: Row[] = [];
    // Postgres checks both rules after every row and undoes the statement on failure.
    for (const row of rows) {
      const match = next.find((existing) =>
        target.split(",").every((column) => existing[column] === row[column])
      );
      const updated = { id: match?.id || `outcome-${row.summary_card_id}`, ...row };
      next = match ? next.map((existing) => (existing === match ? updated : existing)) : [...next, updated];
      const error = conflict(next);
      if (error) return { data: null, error };
      saved.push(updated);
    }
    outcomes = next;
    return { data: saved, error: null };
  };

  const client = {
    from(table: string) {
      const isCards = table === "summary_cards";
      let change: Row | null = null;
      const filters: Array<(row: Row) => boolean> = [];
      const run = () => {
        const all = isCards ? cards : outcomes;
        const matched = all.filter((row) => filters.every((filter) => filter(row)));
        if (change && isCards) for (const row of matched) Object.assign(row, change);
        if (change && !isCards) {
          const next = outcomes.map((row) => (matched.includes(row) ? { ...row, ...change } : row));
          const error = conflict(next);
          if (error) return { data: null, error };
          outcomes = next;
        }
        return { data: matched, error: null };
      };
      const query = {
        select: () => query,
        update: (values: Row) => { change = values; return query; },
        eq: (column: string, value: unknown) => {
          if (!(isCards && column === "meeting_id")) filters.push((row) => row[column] === value);
          return query;
        },
        in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return query; },
        upsert: (rows: Row[], options: { onConflict: string }) => ({ select: async () => upsert(rows, options.onConflict) }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve)
      };
      return query;
    }
  };
  return {
    client: client as never,
    status: (id: string) => cards.find((card) => card.id === id)!.status,
    kinds: () => Object.fromEntries(outcomes.map((row) => [row.summary_card_id, row.kind])),
    ids: () => Object.fromEntries(outcomes.map((row) => [row.summary_card_id, row.id])),
    addCard: (id: string) => cards.push({
      ...cards[0], id, source_item_id: id, agenda_item: TITLES[id], status: "Upcoming vote"
    }),
    fail: (error: typeof failUpserts) => { failUpserts = error; }
  };
}

function meetingWith(items: Array<[id: string, agendaNumber: string, action: string]>) {
  return {
    id: "meeting-1", title: "City Council", meetingType: "City Council", status: "Past",
    jurisdictionSlug: "mountain-view", platform: "legistar", section: "Past Meetings",
    dateText: "July 14, 2026", timeText: "7:00 PM", rowText: "", documents: [],
    sourceUrl: "https://example.com/meeting", meetingDetailsUrl: "https://example.com/meeting",
    items: items.map(([id, agendaNumber, action]) => ({
      externalId: id, fileNumber: null, agendaNumber, itemType: "Contract", title: TITLES[id],
      action, result: action ? "Pass" : null, sourceUrl: `https://example.com/${id}`, rowText: `${agendaNumber} ${TITLES[id]}`
    }))
  } as unknown as LlmReadyMeeting;
}

const reconcile = (db: ReturnType<typeof database>, meeting: LlmReadyMeeting) =>
  reconcileDecisionOutcomesForMeeting(withCorrectionLog(db.client), "meeting-1", meeting);

const original: Parameters<typeof meetingWith>[0] = [
  ["paving", "4.1", "APPROVED"], ["playground", "4.2", "APPROVED"], ["roof", "4.3", "APPROVED"]
];

test("results are updated after an inserted item renumbers the agenda", async () => {
  const db = database(["paving", "playground", "roof"]);
  await reconcile(db, meetingWith(original));
  const ids = db.ids();

  db.addCard("fees");
  const result = await reconcile(db, meetingWith([
    ["fees", "4.1", "APPROVED"], ["paving", "4.2", "APPROVED"],
    ["playground", "4.3", "CONTINUED"], ["roof", "4.4", "APPROVED"]
  ]));

  assert.equal(result.outcomesUpserted, 4);
  assert.deepEqual(db.kinds(), { paving: "approved", playground: "continued", roof: "approved", fees: "approved" });
  assert.equal(db.status("playground"), "Tabled");
  // Each card keeps its own stored result, so translations and history stay attached.
  assert.deepEqual({ ...db.ids(), fees: undefined }, { ...ids, fees: undefined });
});

test("a removed item keeps the result it had when the others move up", async () => {
  const db = database(["paving", "playground", "roof"]);
  await reconcile(db, meetingWith(original));

  const renumbered = meetingWith([["playground", "4.1", "CONTINUED"], ["roof", "4.2", "APPROVED"]]);
  const expected = { paving: "approved", playground: "continued", roof: "approved" };
  assert.equal((await reconcile(db, renumbered)).outcomesUpserted, 2);
  assert.deepEqual(db.kinds(), expected);
  assert.equal((await reconcile(db, renumbered)).outcomesUpserted, 2);
  assert.deepEqual(db.kinds(), expected);
});

test("a failed save is reported instead of being taken for a missing table", async () => {
  const db = database(["paving"]);
  db.fail({ code: "42501", message: "permission denied for table decision_outcomes" });
  await assert.rejects(reconcile(db, meetingWith(original.slice(0, 1))), /Failed to upsert decision outcomes: permission denied/);

  db.fail({ code: "PGRST205", message: "Could not find the table 'public.decision_outcomes' in the schema cache" });
  assert.equal((await reconcile(db, meetingWith(original.slice(0, 1)))).outcomesUpserted, 0);
});
