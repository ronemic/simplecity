import assert from "node:assert/strict";
import test from "node:test";
import { fetchGuadalupeDocumentPage } from "@/lib/sources/guadalupe";

const url = "https://cityofguadalupe.org/wp-json/wp/v2/lsvrdocument?page=2";
const posts = [{ id: 123, date: "2026-11-24T10:00:00", title: { rendered: "CC Agenda 11-24-2026" } }];

test("retries an HTTP 200 HTML response before accepting the official document inventory", async () => {
  let attempts = 0;
  const logs: string[] = [];
  const result = await fetchGuadalupeDocumentPage(url, {
    retryDelayMs: 0,
    log: (message) => logs.push(message),
    fetchImpl: async (target, init) => {
      assert.equal(target, url);
      assert.equal(new Headers(init?.headers).get("accept"), "application/json");
      assert.equal(new Headers(init?.headers).has("user-agent"), false);
      assert.equal(init?.cache, "no-store");
      attempts += 1;
      return attempts === 1
        ? new Response("<!DOCTYPE html><title>Temporarily unavailable</title>", { headers: { "content-type": "text/html" } })
        : new Response(JSON.stringify(posts), { headers: { "content-type": "application/json", "x-wp-totalpages": "3" } });
    }
  });
  assert.deepEqual(result, { posts, totalPages: 3 });
  assert.equal(attempts, 2);
  assert.equal(logs.length, 1);
});

test("retries transient HTTP failures and invalid payloads within the same bounded request", async () => {
  let attempts = 0;
  const result = await fetchGuadalupeDocumentPage(url, {
    retryDelayMs: 0,
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) return new Response("Unavailable", { status: 503 });
      if (attempts === 2) return new Response(JSON.stringify({ message: "temporary error" }));
      return new Response("[]");
    }
  });
  assert.deepEqual(result, { posts: [], totalPages: 1 });
  assert.equal(attempts, 3);
});

test("reports persistent non-JSON responses after four attempts without inventing an empty inventory", async () => {
  let attempts = 0;
  await assert.rejects(fetchGuadalupeDocumentPage(url, {
    retryDelayMs: 0,
    fetchImpl: async () => {
      attempts += 1;
      return new Response("<!DOCTYPE html><title>Maintenance</title>", { headers: { "content-type": "text/html" } });
    }
  }), /Guadalupe document API returned invalid JSON \(HTTP 200, Content-Type: text\/html\)/);
  assert.equal(attempts, 4);
});
