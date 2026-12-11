import assert from "node:assert/strict";
import test from "node:test";
import type { BrowserContext, Route } from "playwright";
import { installLegistarHttpTransport } from "@/lib/scraper/legistarHttpTransport";

async function harness(options: Parameters<typeof installLegistarHttpTransport>[1] = {}) {
  let handler!: (route: Route) => Promise<void>;
  const context = { route: async (_pattern: string, callback: typeof handler) => { handler = callback; } } as unknown as BrowserContext;
  await installLegistarHttpTransport(context, options);
  return async (url = "https://sfgov.legistar.com/Calendar.aspx", method = "GET", body: Buffer | null = null) => {
    let fulfilled: Parameters<Route["fulfill"]>[0];
    let continued = false;
    let aborted = false;
    const route = {
      request: () => ({
        url: () => url,
        method: () => method,
        postDataBuffer: () => body,
        allHeaders: async () => ({
          "user-agent": "Mozilla/5.0 HeadlessChrome/148.0.0.0", "sec-ch-ua": '"HeadlessChrome"', "sec-ch-ua-platform": '"Linux"',
          host: "sfgov.legistar.com", "accept-encoding": "gzip", "content-length": "99",
          cookie: "ASP.NET_SessionId=session", referer: url, "content-type": "application/x-www-form-urlencoded"
        })
      }),
      fulfill: async (result: typeof fulfilled) => { fulfilled = result; },
      continue: async () => { continued = true; },
      abort: async () => { aborted = true; }
    } as unknown as Route;
    await handler(route);
    return { fulfilled, continued, aborted };
  };
}

test("native HTTP preserves calendar form submissions, cookies and redirects", async () => {
  const run = await harness({ fetchImpl: async (url, init) => {
    assert.equal(url, "https://sfgov.legistar.com/Calendar.aspx");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("user-agent"), "Mozilla/5.0 Chrome/148.0.0.0");
    for (const name of ["sec-ch-ua", "sec-ch-ua-platform", "host", "content-length", "accept-encoding"]) {
      assert.equal(headers.has(name), false, name);
    }
    assert.equal(headers.get("cookie"), "ASP.NET_SessionId=session");
    assert.equal(headers.get("referer"), url);
    assert.equal(init?.method, "POST");
    assert.equal(Buffer.from(init?.body as ArrayBuffer).toString(), "__VIEWSTATE=state&year=2026");
    assert.equal(init?.redirect, "manual");
    const responseHeaders = new Headers({ location: "/Calendar.aspx", "content-encoding": "gzip", "content-length": "999" });
    responseHeaders.append("set-cookie", "ASP.NET_SessionId=next; Path=/; HttpOnly");
    responseHeaders.append("set-cookie", "Setting-Year=2026; Expires=Fri, 31 Dec 2027 00:00:00 GMT; Path=/");
    return new Response("redirect", { status: 302, headers: responseHeaders });
  } });
  const result = await run(undefined, "POST", Buffer.from("__VIEWSTATE=state&year=2026"));
  assert.equal(result.fulfilled?.status, 302);
  assert.equal(result.fulfilled?.headers?.location, "/Calendar.aspx");
  assert.equal(result.fulfilled?.headers?.["content-encoding"], undefined);
  assert.equal(result.fulfilled?.headers?.["content-length"], undefined);
  assert.equal(result.fulfilled?.headers?.["set-cookie"], "ASP.NET_SessionId=next; Path=/; HttpOnly\nSetting-Year=2026; Expires=Fri, 31 Dec 2027 00:00:00 GMT; Path=/");
  assert.equal(result.aborted, false);
});

test("only HTTPS Legistar hosts use the native transport", async () => {
  let fetched = 0;
  const run = await harness({ fetchImpl: async () => { fetched++; return new Response("calendar"); } });
  for (const url of ["https://example.org/", "https://legistar.com.example.org/", "https://notlegistar.com/", "http://sfgov.legistar.com/"]) {
    assert.equal((await run(url)).continued, true);
  }
  for (const url of ["https://legistar.com/", "https://sfgov.legistar.com/Calendar.aspx", "https://webapi.legistar.com/v1/goleta/events"]) {
    assert.equal((await run(url)).fulfilled?.status, 200);
  }
  assert.equal(fetched, 3);
});

test("access denials remain HTTP failures and network errors abort the browser request", async () => {
  const denied = await harness({ fetchImpl: async () => new Response("Access Denied", { status: 403 }) });
  assert.equal((await denied()).fulfilled?.status, 403);
  const broken = await harness({ fetchImpl: async () => { throw new TypeError("fetch failed"); } });
  assert.equal((await broken()).aborted, true);
});

test("oversized responses cancel their stream and abort the browser request", async () => {
  let cancelled = false;
  const run = await harness({ maxResponseBytes: 3, fetchImpl: async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(4)); },
    cancel() { cancelled = true; }
  })) });
  assert.equal((await run()).aborted, true);
  assert.equal(cancelled, true);
});
