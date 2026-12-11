import assert from "node:assert/strict";
import test from "node:test";
import { createGuadalupeFetch } from "@/lib/scraper/guadalupeFetch";

const api = "https://cityofguadalupe.org/wp-json/wp/v2/lsvrdocument?page=2";
const pdf = "https://cityofguadalupe.org/wp-content/uploads/2026/12/CC-Agenda.pdf";

test("ordinary Guadalupe retrieval keeps native HTTP without starting a browser", async () => {
  const client = createGuadalupeFetch({
    fetchImpl: async () => new Response("[]"),
    openSession: async () => { throw new Error("unexpected browser launch"); }
  });
  assert.equal(await (await client.fetch(api)).text(), "[]");
  await client.close();
  await assert.rejects(client.fetch(api), /closed/);
});

test("a denied API request retains one browser session for pagination and PDF downloads", async () => {
  let nativeRequests = 0;
  let opened = 0;
  let closed = 0;
  let cancelled = false;
  const browserUrls: string[] = [];
  const client = createGuadalupeFetch({
    fetchImpl: async () => {
      nativeRequests++;
      return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 403 });
    },
    openSession: async () => {
      opened++;
      return {
        fetch: async (url, init) => {
          browserUrls.push(String(url));
          assert.equal(new Headers(init?.headers).get("accept"), "application/json");
          return new Response(String(url).includes(".pdf") ? "%PDF-content" : "[]");
        },
        close: async () => { closed++; }
      };
    }
  });
  for (const url of [api, api.replace("page=2", "page=3"), pdf]) {
    await (await client.fetch(url, { headers: { Accept: "application/json" } })).text();
  }
  assert.deepEqual(browserUrls, [api, api.replace("page=2", "page=3"), pdf]);
  assert.equal(nativeRequests, 1);
  assert.equal(opened, 1);
  assert.equal(cancelled, true);
  await client.close();
  await client.close();
  assert.equal(closed, 1);
});

test("an HTTP 200 API challenge opens the browser, while transient HTTP errors stay retryable", async () => {
  let opened = 0;
  let requests = 0;
  const client = createGuadalupeFetch({
    fetchImpl: async () => ++requests === 1
      ? new Response("Unavailable", { status: 503 })
      : new Response("<title>One moment, please...</title>", { headers: { "content-type": "text/html" } }),
    openSession: async () => {
      opened++;
      return { fetch: async () => new Response("[]"), close: async () => undefined };
    }
  });
  assert.equal((await client.fetch(api)).status, 503);
  assert.equal(opened, 0);
  assert.equal(await (await client.fetch(api)).text(), "[]");
  assert.equal(opened, 1);
  await client.close();
});

test("browser access denials stay failures and failed startup is not repeatedly launched", async () => {
  const denied = createGuadalupeFetch({
    fetchImpl: async () => new Response("Access denied", { status: 403 }),
    openSession: async () => ({ fetch: async () => new Response("Access denied", { status: 403 }), close: async () => undefined })
  });
  assert.equal((await denied.fetch(api)).status, 403);
  await denied.close();
  let launches = 0;
  const broken = createGuadalupeFetch({
    fetchImpl: async () => new Response("Access denied", { status: 403 }),
    openSession: async () => { launches++; throw new Error("browser unavailable"); }
  });
  await assert.rejects(broken.fetch(api), /browser unavailable/);
  await assert.rejects(broken.fetch(api), /browser unavailable/);
  await broken.close();
  assert.equal(launches, 1);
});

test("Guadalupe retrieval rejects other origins, writes and already-aborted requests", async () => {
  let requests = 0;
  const client = createGuadalupeFetch({ fetchImpl: async () => { requests++; return new Response("[]"); } });
  for (const url of ["http://cityofguadalupe.org/", "https://cityofguadalupe.org.example.com/", "https://cityofguadalupe.org:8443/"]) {
    await assert.rejects(client.fetch(url), /official HTTPS site/);
  }
  await assert.rejects(client.fetch(api, { method: "POST" }), /only supports GET/);
  await assert.rejects(client.fetch(new Request(api, { method: "DELETE" })), /only supports GET/);
  await assert.rejects(client.fetch(api, { signal: AbortSignal.abort(new Error("test deadline")) }), /test deadline/);
  assert.equal(requests, 0);
  await client.close();
});
