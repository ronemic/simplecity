import assert from "node:assert/strict";
import test from "node:test";
import { fetchLegistarApiJson } from "@/lib/sources/legistar";

const url = "https://webapi.legistar.com/v1/goleta/events";

test("Legistar API uses the HTTP client's default user-agent", async () => {
  await fetchLegistarApiJson(url, { fetchImpl: async (_url, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("accept"), "application/json");
    assert.equal(headers.has("user-agent"), false);
    return new Response("[]");
  } });
});

test("Legistar API recovers from connection errors, HTTP 500 and invalid JSON", async () => {
  let attempts = 0;
  const events = [{ EventId: 123 }];
  const result = await fetchLegistarApiJson(url, {
    retryDelayMs: 0,
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError("fetch failed");
      if (attempts === 2) return new Response("SQL connection unavailable", { status: 500 });
      if (attempts === 3) return new Response("<html>Unavailable</html>");
      return new Response(JSON.stringify(events));
    }
  });
  assert.deepEqual(result, events);
  assert.equal(attempts, 4);
});

test("persistent Legistar outages stay failures after bounded retries", async () => {
  let attempts = 0;
  await assert.rejects(fetchLegistarApiJson(url, {
    retryDelayMs: 0,
    fetchImpl: async () => { attempts += 1; return new Response("Unavailable", { status: 500 }); }
  }), /Legistar API 500/);
  assert.equal(attempts, 4);
});

test("Legistar access denials fail at once instead of retrying the refusal", async () => {
  for (const status of [401, 403, 404]) {
    let attempts = 0;
    await assert.rejects(fetchLegistarApiJson(url, {
      retryDelayMs: 0,
      fetchImpl: async () => { attempts += 1; return new Response("Access Denied", { status }); }
    }), new RegExp(`Legistar API ${status}`));
    assert.equal(attempts, 1, `status ${status}`);
  }
});

test("Legistar rate limiting is still retried", async () => {
  let attempts = 0;
  const result = await fetchLegistarApiJson(url, {
    retryDelayMs: 0,
    fetchImpl: async () => {
      attempts += 1;
      return attempts === 1 ? new Response("Slow down", { status: 429 }) : new Response("[]");
    }
  });
  assert.deepEqual(result, []);
  assert.equal(attempts, 2);
});
