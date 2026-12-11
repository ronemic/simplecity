import { chromium } from "playwright";
import { createBrowserDocumentFetch } from "@/lib/scraper/browserDocumentFetch";

const ORIGIN = "https://cityofguadalupe.org";
type BrowserSession = { fetch: typeof fetch; close: () => Promise<void> };

async function openBrowserSession(headful: boolean, log: (message: string) => void): Promise<BrowserSession> {
  const browser = await chromium.launch({ headless: !headful });
  try {
    const page = await browser.newPage();
    await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded", timeout: 45_000 });
    // Imunify360 needs a normal navigation with JavaScript and cookies before
    // background API/PDF requests can reach WordPress on greylisted runner IPs.
    await page.waitForFunction(() => /Guadalupe/i.test(document.title), null, { timeout: 45_000 });
    await page.evaluate("globalThis.__name = (value) => value");
    log("Guadalupe official-site browser session established.");
    return { fetch: createBrowserDocumentFetch(page, ORIGIN, log, 250), close: () => browser.close() };
  } catch (error) {
    await browser.close();
    throw new Error("Guadalupe browser session could not reach the official site; Imunify360 may require the runner IP to be allowlisted.", { cause: error });
  }
}

/** Use native HTTP normally, retaining one browser session after a bot denial. */
export function createGuadalupeFetch(options: {
  headful?: boolean;
  fetchImpl?: typeof fetch;
  openSession?: () => Promise<BrowserSession>;
  log?: (message: string) => void;
} = {}): { fetch: typeof fetch; close: () => Promise<void> } {
  const log = options.log || (() => undefined);
  let session: Promise<BrowserSession> | undefined;
  let closed = false;
  return {
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (![ORIGIN, "https://www.cityofguadalupe.org"].includes(url.origin)) {
        throw new Error("Guadalupe requests must stay on the official HTTPS site.");
      }
      if ((init?.method || (input instanceof Request ? input.method : "GET")) !== "GET") throw new Error("Guadalupe source retrieval only supports GET.");
      if (closed) throw new Error("Guadalupe HTTP session is closed.");
      init?.signal?.throwIfAborted();
      // Both official hostnames serve the same records; keep browser fetches
      // on the canonical origin without changing stored document URLs.
      url.hostname = "cityofguadalupe.org";
      if (session) return (await session).fetch(url.toString(), init);
      const response = await (options.fetchImpl || fetch)(url.toString(), init);
      const isApi = url.pathname === "/wp-json/wp/v2/lsvrdocument" || url.searchParams.get("rest_route") === "/wp/v2/lsvrdocument";
      const isChallenge = response.status === 403 || (isApi && response.ok && /text\/html/i.test(response.headers.get("content-type") || ""));
      if (!isChallenge) return response;
      await response.body?.cancel();
      log("Guadalupe HTTP access was challenged; opening the official site in a browser session.");
      session ||= options.openSession ? options.openSession() : openBrowserSession(options.headful ?? false, log);
      return (await session).fetch(url.toString(), init);
    },
    close: async () => {
      if (closed) return;
      closed = true;
      await session?.then((value) => value.close(), () => undefined);
    }
  };
}
