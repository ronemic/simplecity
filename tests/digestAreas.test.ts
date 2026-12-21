import assert from "node:assert/strict";
import test from "node:test";
import { confirmEmailSubscription, hashEmailToken, type EmailSubscriptionRow } from "@/lib/email/subscriptions";
import { loadDigestBatches } from "@/lib/email/digestBatches";

type Row = { id: string; subscriber_id: string; jurisdiction_slug: string; last_digest_sent_at: string };

const LAST_MONDAY = "2026-12-14T17:00:00.000Z";

function fakeDatabase(options: {
  status: "active" | "pending" | "unsubscribed";
  pending: string[];
  rows: Row[];
  failInsert?: boolean;
}) {
  const subscriber = {
    id: "subscriber-1",
    email: "resident@example.com",
    email_normalized: "resident@example.com",
    status: options.status,
    pending_jurisdiction_slugs: options.pending,
    confirmation_token_hash: hashEmailToken("token-1"),
    unsubscribe_token: "unsubscribe-1",
    confirmation_sent_at: null,
    confirmed_at: null,
    unsubscribed_at: null,
    created_at: null,
    updated_at: null
  };
  const db = { rows: options.rows.map((row) => ({ ...row })), nextId: 100 };

  const subscriptions = {
    select() {
      return {
        eq: async (_column: string, value: string) => ({
          data: db.rows.filter((row) => row.subscriber_id === value),
          error: null
        })
      };
    },
    delete() {
      const remove = (predicate: (row: Row) => boolean) => {
        db.rows = db.rows.filter((row) => !predicate(row));
        return { error: null };
      };
      return {
        eq: async (_column: string, value: string) => remove((row) => row.subscriber_id === value),
        in: async (_column: string, ids: string[]) => remove((row) => ids.includes(row.id))
      };
    },
    insert: async (rows: Array<Omit<Row, "id">>) => {
      if (options.failInsert) return { error: { message: "insert failed" } };
      for (const row of rows) db.rows.push({ ...row, id: `row-${db.nextId++}` });
      return { error: null };
    }
  };
  const subscribers = {
    select() {
      return { eq: () => ({ maybeSingle: async () => ({ data: subscriber, error: null }) }) };
    },
    update(values: Record<string, unknown>) {
      return {
        eq: () => ({
          select: () => ({ single: async () => ({ data: { ...subscriber, ...values }, error: null }) })
        })
      };
    }
  };

  return {
    db,
    client: {
      from(table: string) {
        if (table === "email_subscriptions") return subscriptions;
        if (table === "email_subscribers") return subscribers;
        throw new Error(`Unexpected table ${table}`);
      }
    } as never
  };
}

test("adding an area keeps the existing area's digest date", async () => {
  const { db, client } = fakeDatabase({
    status: "active",
    pending: ["foster-city", "mountain-view"],
    rows: [{ id: "row-1", subscriber_id: "subscriber-1", jurisdiction_slug: "foster-city", last_digest_sent_at: LAST_MONDAY }]
  });

  await confirmEmailSubscription("token-1", client);

  const fosterCity = db.rows.find((row) => row.jurisdiction_slug === "foster-city");
  assert.equal(fosterCity?.id, "row-1");
  // Cards created since last Monday's digest must still go out next Monday.
  assert.equal(fosterCity?.last_digest_sent_at, LAST_MONDAY);
  assert.ok(db.rows.some((row) => row.jurisdiction_slug === "mountain-view"));
  assert.equal(db.rows.length, 2);
});

test("removing an area drops only that area", async () => {
  const { db, client } = fakeDatabase({
    status: "active",
    pending: ["foster-city"],
    rows: [
      { id: "row-1", subscriber_id: "subscriber-1", jurisdiction_slug: "foster-city", last_digest_sent_at: LAST_MONDAY },
      { id: "row-2", subscriber_id: "subscriber-1", jurisdiction_slug: "mountain-view", last_digest_sent_at: LAST_MONDAY }
    ]
  });

  await confirmEmailSubscription("token-1", client);

  assert.deepEqual(db.rows.map((row) => [row.id, row.last_digest_sent_at]), [["row-1", LAST_MONDAY]]);
});

test("a failed save leaves an active subscriber's existing areas in place", async () => {
  const { db, client } = fakeDatabase({
    status: "active",
    pending: ["foster-city", "mountain-view"],
    rows: [{ id: "row-1", subscriber_id: "subscriber-1", jurisdiction_slug: "foster-city", last_digest_sent_at: LAST_MONDAY }],
    failInsert: true
  });

  await assert.rejects(() => confirmEmailSubscription("token-1", client));
  assert.deepEqual(db.rows.map((row) => row.id), ["row-1"]);
});

test("a returning unsubscribed reader starts their areas fresh", async () => {
  const { db, client } = fakeDatabase({
    status: "unsubscribed",
    pending: ["san-francisco"],
    rows: [{ id: "row-1", subscriber_id: "subscriber-1", jurisdiction_slug: "san-francisco", last_digest_sent_at: "2026-07-06T17:00:00.000Z" }]
  });

  const before = Date.now();
  await confirmEmailSubscription("token-1", client);

  assert.equal(db.rows.length, 1);
  assert.ok(Date.parse(db.rows[0].last_digest_sent_at) >= before);
});

function subscription(slug: string): EmailSubscriptionRow {
  return {
    id: `subscription-${slug}`,
    subscriber_id: "subscriber-1",
    jurisdiction_slug: slug,
    frequency: "weekly",
    last_digest_sent_at: LAST_MONDAY,
    created_at: LAST_MONDAY,
    updated_at: null
  } as EmailSubscriptionRow;
}

test("one area failing to load does not stop the subscriber's other areas", async () => {
  const exitCode = process.exitCode;
  const errors: unknown[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => errors.push(args.join(" "));
  try {
    const batches = await loadDigestBatches(
      [subscription("santa-barbara-county"), subscription("foster-city")],
      async (row) => {
        if (row.jurisdiction_slug === "santa-barbara-county") {
          throw new Error("Santa Barbara region Supabase configuration is missing.");
        }
        return ["card-1"];
      }
    );

    assert.deepEqual(batches.map((batch) => batch.subscription.jurisdiction_slug), ["foster-city"]);
    assert.match(String(errors[0]), /santa-barbara-county/);
    assert.equal(process.exitCode, 1);
  } finally {
    console.error = originalError;
    process.exitCode = exitCode;
  }
});

test("a subscriber whose every area fails is still reported as a failed send", async () => {
  await assert.rejects(
    () => loadDigestBatches([subscription("foster-city")], async () => {
      throw new Error("Invalid API key");
    }),
    /Invalid API key/
  );
});
