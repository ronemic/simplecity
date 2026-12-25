import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

/** A PostgREST `imatch` value as the equivalent JavaScript expression. */
function databaseRegExp(value: string) {
  const word = "\\p{L}\\p{N}_";
  return new RegExp(value.replaceAll("\\\\", "\\")
    .replaceAll("\\m", `(?<![${word}])`).replaceAll("\\M", `(?![${word}])`)
    .replaceAll("\\w", `[${word}]`).replaceAll("\\W", `[^${word}]`), "iu");
}

// Exercise the real query module with deterministic database responses and no
// persistent Next cache, so query counts cannot be hidden by a warm cache.
async function queryHarness() {
  const calls: Array<{ table: string; ids: string[]; slug?: string; columns?: string; range?: [number, number] }> = [];
  const failures: Array<{ code: string; message: string }> = [];
  const slugs = ["foster-city", "los-altos"];
  const rows = slugs.flatMap((slug, city) => Array.from({ length: 6 }, (_, index) => ({
    id: `${slug}-${index}`, jurisdiction_slug: slug, agenda_item: index === 2 ? "Park renovation" : "Road repair",
    category_tags: [index === 2 ? "Parks & Recreation" : "Transportation"], what_is_happening: ["Review the project"],
    why_it_matters: "Residents", who_it_affects: [], is_published: true,
    status: "Upcoming vote", meetings: null,
    created_at: `2026-09-${String(20 - index * 2 - city).padStart(2, "0")}T12:00:00Z`
  })));
  type Row = (typeof rows)[number];
  // Applies the filters the query module sends, so matching is tested too.
  const orPredicate = (filter: string) => {
    const conditions = [...filter.matchAll(/([a-z_]+)(?:->>(\d+))?\.imatch\."((?:[^"\\]|\\.)*)"/g)].map(
      ([, column, index, pattern]) => ({ column: column as keyof Row, index, pattern: databaseRegExp(pattern) })
    );
    assert.ok(conditions.length > 0, `unexpected filter ${filter}`);
    return (row: Row) => conditions.some(({ column, index, pattern }) => {
      const value = row[column];
      return pattern.test(String((index === undefined ? value : (value as string[])?.[Number(index)]) ?? ""));
    });
  };
  const supabase = {
    from(table: string) {
      const call: (typeof calls)[number] = { table, ids: [] };
      const predicates: Array<(row: Row) => boolean> = [];
      let range: [number, number] | undefined;
      const query = {
        select(columns: string) { call.columns = columns; return query; },
        eq(column: string, value: string) {
          if (column === "jurisdiction_slug") { call.slug = value; predicates.push((row) => row.jurisdiction_slug === value); }
          if (column === "matched_outcome.kind") predicates.push(() => value === "approved");
          return query;
        },
        in(column: string, values: string[]) {
          if (column === "summary_card_id") call.ids = values;
          if (column === "jurisdiction_slug") predicates.push((row) => values.includes(row.jurisdiction_slug));
          if (column === "id") predicates.push((row) => values.includes(row.id));
          return query;
        },
        or(filter: string) { predicates.push(orPredicate(filter)); return query; },
        contains(column: string, values: string[]) {
          if (column === "category_tags") predicates.push((row) => values.every((value) => row.category_tags.includes(value)));
          return query;
        },
        not() { return query; }, order() { return query; }, limit() { return query; },
        range(from: number, to: number) { range = [from, to]; call.range = range; return query; },
        maybeSingle() { return query; },
        then(resolve: (value: unknown) => unknown) {
          calls.push(call);
          if (table === "decision_outcomes") {
            return Promise.resolve(resolve({ data: call.ids.length
              ? call.ids.map((id) => ({ summary_card_id: id, kind: "approved", headline: "Approved" }))
              : { decided_at: "2026-09-01" }, error: null }));
          }
          const failure = failures.shift();
          if (failure) return Promise.resolve(resolve({ data: null, count: null, error: failure }));
          // The database orders rows; the harness lists them newest first already.
          const matching = rows.filter((row) => predicates.every((predicate) => predicate(row)))
            .sort((left, right) => right.created_at.localeCompare(left.created_at));
          return Promise.resolve(resolve({ data: range ? matching.slice(range[0], range[1] + 1) : matching,
            count: matching.length, error: null }));
        }
      };
      return query;
    }
  };
  const file = new URL("../lib/db/queries.ts", import.meta.url);
  const source = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const dependencies = new Map<string, unknown>();
  for (const [, name] of source.matchAll(/require\("([^"]+)"\)/g)) {
    if (dependencies.has(name)) continue;
    if (name === "next/cache") {
      dependencies.set(name, { unstable_cache: (fn: unknown) => fn });
      continue;
    }
    const dependency = await import(name.startsWith("@/") ? new URL(`../${name.slice(2)}.ts`, import.meta.url).href : name);
    if (name === "@/lib/config/jurisdictions") {
      const jurisdictions = dependency.getJurisdictions().filter((item: { slug: string }) => slugs.includes(item.slug));
      const selected = (selection: string) => jurisdictions.filter((item: { slug: string }) => selection === "all" || item.slug === selection);
      dependencies.set(name, { ...dependency,
        getPublicSupabaseClientsForSelection: (selection: string) => selected(selection).map((jurisdiction: unknown) => ({ jurisdiction, supabase })),
        getPublicSupabaseProjectsForSelection: (selection: string) => [{ jurisdictions: selected(selection), supabase }]
      });
    } else dependencies.set(name, dependency);
  }
  const queryModule = { exports: {} as typeof import("@/lib/db/queries") };
  new Function("require", "module", "exports", source)((name: string) => dependencies.get(name), queryModule, queryModule.exports);
  return { queries: queryModule.exports, calls, failures };
}

test("aggregate pagination enriches only the displayed rows, once per database", async () => {
  const { queries, calls } = await queryHarness();
  const result = await queries.getDecisionCardPage({ jurisdiction: "all", page: 2, pageSize: 2 });
  assert.deepEqual(result.cards.map((card) => card.id), ["foster-city-1", "los-altos-1"]);
  assert.equal(result.totalCount, 12);
  assert.equal(result.pageCount, 6);
  assert.ok(result.cards.every((card) => card.outcome?.kind === "approved"));
  assert.deepEqual(calls.filter((call) => call.table === "decision_outcomes").map((call) => call.ids),
    [["foster-city-1", "los-altos-1"]]);
});

test("search preserves matches and loads full outcomes only for its displayed page", async () => {
  const { queries, calls } = await queryHarness();
  const result = await queries.getDecisionCardPage({ jurisdiction: "all", search: "park", pageSize: 1 });
  assert.equal(result.totalCount, 2);
  assert.equal(result.cards[0].id, "foster-city-2");
  assert.equal(result.cards[0].outcome?.kind, "approved");
  assert.deepEqual(calls.filter((call) => call.table === "decision_outcomes").map((call) => call.ids), [["foster-city-2"]]);
});

test("a search asks each database once, for no more cards than the page shows", async () => {
  const { queries, calls } = await queryHarness();
  const searches = [
    { jurisdiction: "all", search: "r", expected: 12 },
    { jurisdiction: "all", search: "road", expected: 10 },
    { jurisdiction: "all", result: "approved", expected: 12 },
    { jurisdiction: "los-altos", search: "road", expected: 5 }
  ] as const;
  for (const { expected, ...search } of searches) {
    calls.length = 0;
    const page = await queries.getDecisionCardPage({ ...search, pageSize: 2 });
    assert.equal(page.totalCount, expected);
    assert.deepEqual(calls.filter((call) => call.table === "summary_cards").map((call) => call.range), [[0, 1]]);
  }
});

test("a short word that matches nothing is treated as the start of a longer one", async () => {
  const { queries } = await queryHarness();
  const unfinished = await queries.getDecisionCardPage({ jurisdiction: "all", search: "roa" });
  assert.equal(unfinished.totalCount, 10);
  assert.equal(unfinished.shortWords, "unfinished-last");
  assert.equal((await queries.getDecisionCardPage({ jurisdiction: "all", search: "ark" })).totalCount, 0);
});

test("a search retries a timed-out query once and never reports a failure as no results", async () => {
  const { queries, failures } = await queryHarness();
  const timeout = { code: "57014", message: "canceling statement due to statement timeout" };
  failures.push(timeout);
  assert.equal((await queries.getDecisionCardPage({ jurisdiction: "all", search: "park" })).totalCount, 2);
  failures.push(timeout, timeout);
  await assert.rejects(queries.getDecisionCardPage({ jurisdiction: "all", search: "park" }), /unavailable/);
});

test("result filtering retains outcomes and correct counts", async () => {
  const { queries } = await queryHarness();
  const result = await queries.getDecisionCardPage({ jurisdiction: "all", search: "park", result: "approved", pageSize: 1 });
  assert.equal(result.totalCount, 2);
  assert.equal(result.cards[0].outcome?.kind, "approved");
});

test("search with a category returns only that category's matches", async () => {
  const { queries } = await queryHarness();
  const result = await queries.getDecisionCardPage({ jurisdiction: "all", search: "road", category: "Transportation", pageSize: 2 });
  assert.equal(result.totalCount, 10);
  assert.equal(result.cards.length, 2);
  assert.ok(result.cards.every((card) => card.category_tags?.includes("Transportation")));

  const none = await queries.getDecisionCardPage({ jurisdiction: "all", search: "park", category: "Transportation", pageSize: 2 });
  assert.equal(none.totalCount, 0);
  const housing = await queries.getDecisionCardPage({ jurisdiction: "all", search: "road", category: "Housing", pageSize: 2 });
  assert.equal(housing.totalCount, 0);
});

test("single-city freshness never queries unrelated jurisdictions", async () => {
  const { queries, calls } = await queryHarness();
  const result = await queries.getDecisionResultFreshness("", "los-altos");
  assert.deepEqual(Object.keys(result), ["los-altos"]);
  assert.deepEqual(calls.map((call) => call.slug), ["los-altos"]);
});
