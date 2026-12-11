import type { BrowserContext } from "playwright";

const MAX_RESPONSE_BYTES = 50 * 1024 * 1024;

async function responseBody(response: Response, maxBytes: number) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) throw new Error(`Legistar page resource exceeded ${maxBytes} bytes.`);
      chunks.push(Buffer.from(chunk.value));
    }
    return Buffer.concat(chunks, bytes);
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

/**
 * Load public Legistar pages and their scripts through Node's HTTP client while
 * retaining browser URLs, cookies and form submissions. Chromium's connection
 * and the former custom user-agent receive access-denied pages from the edge;
 * native HTTP can read the same public content. Keep a browser-compatible
 * user-agent because ASP.NET otherwise emits markup that breaks its own widgets.
 * Other hosts stay in Chromium.
 */
export async function installLegistarHttpTransport(context: BrowserContext, options: {
  fetchImpl?: typeof fetch;
  maxResponseBytes?: number;
  log?: (message: string) => void;
} = {}) {
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.protocol !== "https:" || !(url.hostname === "legistar.com" || url.hostname.endsWith(".legistar.com"))) {
      await route.continue();
      return;
    }
    try {
      const headers = new Headers(await request.allHeaders());
      const userAgent = headers.get("user-agent");
      if (userAgent) headers.set("user-agent", userAgent.replace(/HeadlessChrome/g, "Chrome"));
      // Let the HTTP client supply transport headers; browser client hints would
      // contradict the normalized user-agent and trigger another access denial.
      for (const name of ["host", "connection", "content-length", "accept-encoding"]) headers.delete(name);
      for (const name of [...headers.keys()]) {
        if (name.startsWith("sec-ch-ua")) headers.delete(name);
      }
      const data = request.postDataBuffer();
      const response = await (options.fetchImpl || fetch)(url.toString(), {
        method: request.method(),
        headers,
        body: data ? new Uint8Array(data).buffer : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(30_000)
      });
      const body = await responseBody(response, options.maxResponseBytes ?? MAX_RESPONSE_BYTES);
      const responseHeaders = Object.fromEntries(response.headers);
      // fetch has already decompressed the body. Preserve distinct Set-Cookie
      // fields using Playwright's newline-separated representation.
      for (const name of ["content-encoding", "content-length", "transfer-encoding"]) delete responseHeaders[name];
      const cookies = response.headers.getSetCookie();
      if (cookies.length) responseHeaders["set-cookie"] = cookies.join("\n");
      await route.fulfill({ status: response.status, headers: responseHeaders, body });
    } catch (error) {
      options.log?.(`Legistar HTTP request failed for ${url}: ${error instanceof Error ? error.message : String(error)}`);
      await route.abort("failed").catch(() => undefined);
    }
  });
}
