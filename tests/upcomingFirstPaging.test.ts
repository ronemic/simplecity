import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import test from "node:test";

test("upcoming-first pages show every decision once", async (t) => {
  // Next's data cache expects these outside a running server.
  Object.assign(globalThis, {
    AsyncLocalStorage,
    __incrementalCache: {
      generateSimpleCacheKey: async (key: string) => key,
      get: async () => null,
      set: async () => undefined,
      isOnDemandRevalidate: false
    }
  });
  for (const name of Object.keys(process.env)) if (/SUPABASE/.test(name)) delete process.env[name];
  Object.assign(process.env, {
    NEXT_PUBLIC_SOUTH_SAN_MATEO_SUPABASE_URL: "http://database.invalid",
    NEXT_PUBLIC_SOUTH_SAN_MATEO_SUPABASE_ANON_KEY: "test",
    SOUTH_SAN_MATEO_SUPABASE_SERVICE_ROLE_KEY: "test"
  });

  const day = 24 * 60 * 60 * 1000;
  const soon = new Date(Date.now() + 5 * day).toISOString();
  const row = (id: string, meetingId: string, at: string) => ({
    id, meeting_id: meetingId, jurisdiction_slug: "redwood-city", agenda_item: id, is_published: true,
    is_featured: false, status: "Upcoming vote", category_tags: [], decision_sort_at: at, created_at: at, updated_at: at,
    meetings: { id: meetingId, title: meetingId, status: meetingId === "upcoming" ? "Upcoming" : "Past", meeting_datetime: at, date_text: null, time_text: null }
  });
  const upcoming = Array.from({ length: 5 }, (_, index) => row(`upcoming-${index}`, "upcoming", soon));
  const rest = Array.from({ length: 30 }, (_, index) =>
    row(`rest-${index}`, "past", new Date(Date.now() - (index + 1) * day).toISOString())
  );

  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    const table = url.pathname.split("/").pop();
    if (table === "meetings") {
      return Response.json([{ id: "upcoming", status: "Upcoming", meeting_datetime: soon, date_text: null, time_text: null }]);
    }
    if (table !== "summary_cards") return Response.json([]);
    const rows = url.searchParams.get("meeting_id")?.startsWith("in.") ? upcoming : rest;
    const offset = Number(url.searchParams.get("offset") || 0);
    // PostgREST answers 416 when the offset is past the last row.
    if (offset > rows.length) {
      return Response.json(
        { code: "PGRST103", message: "Requested range not satisfiable", details: null, hint: null },
        { status: 416, headers: { "content-range": `*/${rows.length}` } }
      );
    }
    const page = rows.slice(offset, offset + Number(url.searchParams.get("limit") || 1000));
    return Response.json(page, {
      headers: { "content-range": `${offset}-${offset + page.length - 1}/${rows.length}` }
    });
  }) as typeof fetch;

  const { getDecisionCardPage } = await import("@/lib/db/queries");
  const pages = [];
  for (const page of [1, 2, 3]) {
    pages.push(await getDecisionCardPage({ jurisdiction: "redwood-city", sort: "upcoming", page }));
  }
  assert.deepEqual(pages.map((page) => page.totalCount), [35, 35, 35]);
  assert.deepEqual(
    pages.flatMap((page) => page.cards.map((card) => card.id)).sort(),
    [...upcoming, ...rest].map((card) => card.id).sort()
  );
});
