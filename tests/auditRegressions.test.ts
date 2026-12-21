import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { getActiveSubscribersForDigest } from "@/lib/email/subscriptions";
import { sendNewPostsDigestEmail } from "@/lib/email/newPosts";
import { buildDownloadFilename } from "@/lib/scraper/primegov";
import type { PrimeGovMeeting } from "@/lib/types";
import { readFollowedCards } from "@/lib/follows/followedCardsClient";
import { readSavedSantaBarbaraInterests } from "@/lib/interests/santaBarbaraClient";
import { writeAuditLog } from "@/lib/db/upsertMeetings";
import { officialSourceFallbackSummary } from "@/lib/llm/agendaItemCoverage";
import { statusLabel } from "@/lib/i18n";
import { scrapeSantaBarbaraCityMeetings } from "@/lib/sources/santa-barbara-city";
import { getJurisdictionBySlug } from "@/lib/config/jurisdictions";
import type { LlmReadyMeeting } from "@/lib/types";

test("digest reads active subscribers past PostgREST's 1000-row cap", async () => {
  const all = Array.from({ length: 1500 }, (_, index) => ({
    id: `s-${String(index).padStart(4, "0")}`,
    status: "active",
    created_at: new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString(),
    email_subscriptions: [{ frequency: "weekly", jurisdiction_slug: "mountain-view" }]
  }));
  // Behaves like PostgREST: an unbounded select returns at most 1000 rows.
  const builder = (range?: [number, number]) => {
    const query = {
      select: () => query,
      eq: () => query,
      order: () => query,
      range: (from: number, to: number) => builder([from, to]),
      then: (resolve: (value: unknown) => void) =>
        resolve({ data: range ? all.slice(range[0], range[1] + 1) : all.slice(0, 1000), error: null })
    };
    return query;
  };
  const supabase = { from: () => builder() };

  const subscribers = await getActiveSubscribersForDigest("weekly", supabase as never);
  assert.equal(subscribers.length, 1500);
});

test("digest emails carry an idempotency key and one-click unsubscribe headers", async () => {
  const previous = { ...process.env };
  process.env.RESEND_API_KEY = "test-key";
  process.env.RESEND_FROM_EMAIL = "SimpleCity <updates@simplecity.example>";
  const originalFetch = globalThis.fetch;
  let sent: { headers: Record<string, string>; body: Record<string, unknown> } | null = null;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    sent = { headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) };
    return new Response(JSON.stringify({ id: "email-1" }), { status: 200 });
  }) as typeof fetch;
  try {
    await sendNewPostsDigestEmail({
      to: "resident@example.com",
      cards: [],
      appUrl: "https://simplecity.example",
      selectionLabel: "Mountain View",
      unsubscribeUrl: "https://simplecity.example/api/email/unsubscribe?token=tok",
      idempotencyKey: "digest-s-1-2026-12-21"
    } as never);
  } finally {
    globalThis.fetch = originalFetch;
    process.env = previous;
  }
  assert.ok(sent);
  const request = sent as { headers: Record<string, string>; body: Record<string, unknown> };
  assert.equal(request.headers["Idempotency-Key"], "digest-s-1-2026-12-21");
  assert.deepEqual(request.body.headers, {
    "List-Unsubscribe": "<https://simplecity.example/api/email/unsubscribe?token=tok>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
  });
});

test("a scraped PrimeGov document id cannot add path segments to a download path", () => {
  const meeting = { section: "Archived Meetings", title: "Council", dateText: "Jul 20, 2026" } as PrimeGovMeeting;
  const filename = buildDownloadFilename(
    meeting,
    "Agenda",
    "https://city.primegov.com/Portal/Meeting?id=..%2F..%2F..%2Ftmp%2Fevil"
  );
  const docsDir = "/data/docs";
  const resolved = path.join(docsDir, `${filename}.pdf`);
  assert.equal(path.dirname(resolved), docsDir, resolved);
});

test("blocked site storage does not crash followed-card and interest reads", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: Object.defineProperty({}, "localStorage", {
      get() {
        throw new DOMException("The operation is insecure.", "SecurityError");
      }
    })
  });
  try {
    assert.deepEqual(readFollowedCards(), []);
    assert.deepEqual(readSavedSantaBarbaraInterests(), []);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "window", descriptor);
    else delete (globalThis as { window?: unknown }).window;
  }
});

test("a failed audit-log insert is reported, not ignored", async () => {
  const supabase = {
    from: () => ({ insert: async () => ({ error: { message: "permission denied" } }) })
  };
  await assert.rejects(
    writeAuditLog(supabase as never, { adminEmail: "repair-script", action: "delete", entityType: "meeting" }),
    /permission denied/
  );
});

test("a fallback summary does not store the English meeting title as Spanish", () => {
  const meeting = {
    id: "m1", title: "City Council Regular Meeting", meetingType: "City Council",
    dateText: "December 9, 2026", status: "Upcoming", items: []
  } as unknown as LlmReadyMeeting;
  const summary = officialSourceFallbackSummary(meeting, []);
  assert.equal(summary.translations?.es?.meeting, undefined);
});

test("Menlo Park meeting statuses have Spanish labels", () => {
  assert.equal(statusLabel("es", "Notice"), "Aviso");
  assert.notEqual(statusLabel("es", "Staff Report Release"), "Staff Report Release");
});

test("one unreadable Santa Barbara city agenda does not discard the other meetings", async () => {
  const jurisdiction = getJurisdictionBySlug("santa-barbara-city");
  assert.ok(jurisdiction);
  const inventory = '<script>showSearchResults(new SearchResults({"Meetings":[' +
    '{"ID":1,"Name":"Regular City Council Meeting","MeetingTypeName":"Council","Time":"2026-12-08T14:00:00-08:00","TimeString":"12/8/2026 2:00:00 PM","IsAgendaAvailable":true,"IsMinutesAvailable":false},' +
    '{"ID":2,"Name":"Regular City Council Meeting","MeetingTypeName":"Council","Time":"2026-12-15T14:00:00-08:00","TimeString":"12/15/2026 2:00:00 PM","IsAgendaAvailable":true,"IsMinutesAvailable":false}' +
    ']}));</script>';
  const agenda = `<html><body>${"Regular meeting agenda text. ".repeat(20)}</body></html>`;
  const fetchImpl = (async (url: string) => {
    if (/meetingId=1&/.test(String(url))) return new Response("Not found", { status: 404 });
    if (/ViewAgenda/.test(String(url))) return new Response(agenda);
    return new Response(inventory);
  }) as typeof fetch;

  const result = await scrapeSantaBarbaraCityMeetings({
    jurisdiction: jurisdiction!,
    fetchImpl,
    retryDelayMs: 0,
    monthsBack: 2,
    monthsForward: 2
  } as never);

  assert.deepEqual(result.meetings.map((meeting) => meeting.externalId), ["santa-barbara-city-onbase-2"]);
  assert.match(String((result as { errors?: string[] }).errors?.[0]), /Agenda ingestion incomplete/);
});

/** A tiny in-memory PostgREST stand-in that, like the real one, caps an unranged select at 1000 rows. */
function fakePostgrest(tables: Record<string, Array<Record<string, unknown>>>) {
  const deleted: Array<{ table: string; ids: unknown[] }> = [];
  function query(table: string) {
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    const orders: string[] = [];
    let range: [number, number] | null = null;
    let head = false;
    let mode: "select" | "delete" = "select";
    let deleteIds: unknown[] = [];
    const builder = {
      select(_columns?: string, options?: { head?: boolean }) { head = Boolean(options?.head); return builder; },
      eq(column: string, value: unknown) { filters.push((row) => row[column] === value); return builder; },
      neq(column: string, value: unknown) { filters.push((row) => row[column] !== value); return builder; },
      lt(column: string, value: string) { filters.push((row) => String(row[column] ?? "") < value); return builder; },
      gte(column: string, value: string) { filters.push((row) => String(row[column] ?? "") >= value); return builder; },
      not(column: string) { filters.push((row) => row[column] !== null && row[column] !== undefined); return builder; },
      in(column: string, values: unknown[]) {
        if (mode === "delete" && column === "id") deleteIds = values;
        filters.push((row) => values.includes(row[column]));
        return builder;
      },
      order(column: string) { orders.push(column); return builder; },
      range(from: number, to: number) { range = [from, to]; return builder; },
      delete() { mode = "delete"; return builder; },
      then(resolve: (value: unknown) => void) {
        if (mode === "delete") {
          deleted.push({ table, ids: deleteIds });
          return resolve({ error: null });
        }
        let rows = (tables[table] || []).filter((row) => filters.every((filter) => filter(row)));
        if (orders.length) {
          rows = [...rows].sort((a, b) => String(a[orders[0]]).localeCompare(String(b[orders[0]])));
        }
        if (head) return resolve({ count: rows.length, data: null, error: null });
        rows = range ? rows.slice(range[0], range[1] + 1) : rows.slice(0, 1000);
        resolve({ data: rows, error: null });
      }
    };
    return builder;
  }
  return { client: { from: query }, deleted };
}

test("duplicate-meeting cleanup protects a meeting whose content is past the 1000-row cap", async () => {
  const { reconcileMeetingRecords } = await import("@/lib/db/reconcileMeetings");
  const calendarUrl = "https://city.legistar.com/Calendar.aspx";
  const jurisdiction = { slug: "test-city", platform: "legistar", legistarUrl: calendarUrl } as never;
  const meetings: Array<Record<string, unknown>> = [];
  const documents: Array<Record<string, unknown>> = [];
  for (let index = 0; index < 250; index += 1) {
    const datetime = new Date(Date.UTC(2025, 0, 1 + index, 18)).toISOString();
    meetings.push(
      { id: `dup-${String(index).padStart(3, "0")}`, jurisdiction_slug: "test-city", title: "City Council Regular Meeting", meeting_datetime: datetime, section: "Unknown", source_url: calendarUrl, status: "Past" },
      { id: `canon-${String(index).padStart(3, "0")}`, jurisdiction_slug: "test-city", title: "City Council", meeting_datetime: datetime, section: "Past Meetings", source_url: "https://city.legistar.com/MeetingDetail.aspx?ID=" + index, status: "Past" }
    );
    // Five documents per duplicate: 1250 rows, so the last ones fall past the cap.
    for (let doc = 0; doc < 5; doc += 1) {
      documents.push({ id: `doc-${String(index).padStart(3, "0")}-${doc}`, meeting_id: `dup-${String(index).padStart(3, "0")}` });
    }
  }
  const { client } = fakePostgrest({ meetings, documents, summary_cards: [], meeting_translations: [] });

  const report = await reconcileMeetingRecords(client as never, jurisdiction, { dryRun: true });

  // Every duplicate owns documents, so none may be scheduled for deletion.
  assert.equal(report.duplicatePairs.length, 0, `would delete ${report.duplicatePairs.length} meetings with documents`);
  assert.equal(report.protectedDuplicatesSkipped, 250);
});
