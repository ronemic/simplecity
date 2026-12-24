import assert from "node:assert/strict";
import test from "node:test";
import {
  CONFIRMATION_RESEND_COOLDOWN_MS,
  confirmationResendWaitMs,
  createOrRefreshSubscription,
  EmailSubscriptionRateLimitError
} from "@/lib/email/subscriptions";
import { ResendEmailError } from "@/lib/email/resend";
import { subscribeLimitMessage } from "@/lib/email/subscribeLimitMessage";

const sentAt = "2026-12-21T05:06:29.187Z";
const sentMs = Date.parse(sentAt);

test("a confirmed email does not hold a wait before the next change", () => {
  // The real case: confirmed 13 seconds after the email, then tried to add areas.
  assert.equal(
    confirmationResendWaitMs(
      { confirmation_sent_at: sentAt, confirmed_at: "2026-12-21T05:06:42.322Z" },
      sentMs + 60_000
    ),
    0
  );
});

test("an unused confirmation email holds a short wait", () => {
  const subscriber = { confirmation_sent_at: sentAt, confirmed_at: null };
  assert.equal(confirmationResendWaitMs(subscriber, sentMs + 30_000), CONFIRMATION_RESEND_COOLDOWN_MS - 30_000);
  assert.equal(confirmationResendWaitMs(subscriber, sentMs + CONFIRMATION_RESEND_COOLDOWN_MS), 0);
  assert.ok(CONFIRMATION_RESEND_COOLDOWN_MS <= 2 * 60 * 1000);
});

test("an earlier confirmation does not lift the wait for a newer email", () => {
  // An active subscriber asked for a change: the old confirmation predates the new email.
  assert.ok(
    confirmationResendWaitMs(
      { confirmation_sent_at: sentAt, confirmed_at: "2026-07-04T23:30:00.000Z" },
      sentMs + 10_000
    ) > 0
  );
});

test("a subscriber with no confirmation email has no wait", () => {
  assert.equal(confirmationResendWaitMs({ confirmation_sent_at: null, confirmed_at: null }), 0);
});

test("limit messages say why and how long to wait, in both languages", () => {
  assert.equal(
    subscribeLimitMessage("en", "confirmation-recent", 75),
    "We just sent a confirmation email to this address. Check your inbox, or request another in 2 minutes."
  );
  assert.match(subscribeLimitMessage("en", "confirmation-recent", 20), /in 1 minute\.$/);
  assert.match(subscribeLimitMessage("en", "daily-limit", 3600), /today's limit.*in 1 hour\.$/);
  assert.match(subscribeLimitMessage("en", "daily-limit", 3590), /in 1 hour\.$/);
  assert.match(subscribeLimitMessage("en", "confirmation-recent", 3540), /in 59 minutes\.$/);
  assert.match(subscribeLimitMessage("en", undefined, 3600), /too many requests from this network/);
  assert.match(subscribeLimitMessage("es", "confirmation-recent", 75), /en 2 minutos\.$/);
  assert.match(subscribeLimitMessage("es", "daily-limit", 7200), /límite diario.*en 2 horas\.$/);
  assert.doesNotMatch(subscribeLimitMessage("en", "daily-limit", undefined), /NaN/);
});

test("a confirmation email that fails to send does not block the next try", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { key: process.env.RESEND_API_KEY, from: process.env.RESEND_FROM_EMAIL };
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalEnv.key === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalEnv.key;
    if (originalEnv.from === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = originalEnv.from;
  });
  process.env.RESEND_API_KEY = "test-key";
  process.env.RESEND_FROM_EMAIL = "SimpleCity <updates@example.com>";

  let row: Record<string, unknown> | null = null;
  const supabase = {
    from() {
      let change: Record<string, unknown> | null = null;
      const filters: Array<[string, unknown]> = [];
      const run = () => {
        const matches = Boolean(row) && filters.every(([column, value]) => row![column] === value);
        if (matches && change) row = { ...row, ...change };
        return { data: matches ? row : null, error: null };
      };
      const query = {
        select: () => query,
        insert: (value: Record<string, unknown>) => {
          row = { id: "subscriber-1", confirmed_at: null, ...value };
          return query;
        },
        update: (value: Record<string, unknown>) => { change = value; return query; },
        eq: (column: string, value: unknown) => { filters.push([column, value]); return query; },
        maybeSingle: async () => run(),
        single: async () => run(),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve)
      };
      return query;
    }
  };

  let sent = 0;
  let outage = true;
  globalThis.fetch = (async () => {
    if (outage) return new Response("rate limited", { status: 429 });
    sent += 1;
    return Response.json({ id: "email-1" });
  }) as typeof fetch;
  const subscribe = () => createOrRefreshSubscription(
    { email: "resident@example.com", jurisdictions: ["san-mateo-city"] },
    supabase as never
  );

  await assert.rejects(subscribe, ResendEmailError);
  outage = false;
  await subscribe();
  assert.equal(sent, 1);
  // The email that did go out still holds the wait.
  await assert.rejects(subscribe, EmailSubscriptionRateLimitError);
});
