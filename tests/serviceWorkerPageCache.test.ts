import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("the service worker saves a visited page for offline reading", async () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const saved = new Map<string, string>();
  const cache = {
    put: async (request: { url: string }, response: Response) => {
      saved.set(request.url, await response.text());
    },
    match: async () => undefined
  };
  const page = new Response("<h1>Decisions</h1>", { headers: { "content-type": "text/html" } });
  Object.defineProperty(page, "type", { value: "basic" });
  vm.runInNewContext(fs.readFileSync("public/sw.js", "utf8"), {
    URL,
    Response,
    caches: {
      // Opening a cache takes real time; the browser starts reading the page first.
      open: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return cache;
      },
      match: async () => undefined
    },
    fetch: async () => page,
    self: {
      location: { origin: "https://simplecity.example" },
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener)
    }
  });

  const request = { method: "GET", mode: "navigate", url: "https://simplecity.example/decisions" };
  const background: Array<Promise<unknown>> = [];
  let answer: Promise<Response> | undefined;
  listeners.get("fetch")!({
    request,
    preloadResponse: Promise.resolve(undefined),
    respondWith: (response: Promise<Response>) => { answer = response; },
    waitUntil: (work: Promise<unknown>) => { background.push(work); }
  });

  assert.equal(await (await answer!).text(), "<h1>Decisions</h1>");
  await Promise.all(background);
  assert.deepEqual([...saved], [[request.url, "<h1>Decisions</h1>"]]);
});
