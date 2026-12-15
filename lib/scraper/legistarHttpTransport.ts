import type { BrowserContext } from "playwright";
import { installBrowserHttpTransport } from "@/lib/scraper/browserHttpTransport";

export async function installLegistarHttpTransport(context: BrowserContext, options: {
  fetchImpl?: typeof fetch;
  maxResponseBytes?: number;
  log?: (message: string) => void;
} = {}) {
  await installBrowserHttpTransport(context, {
    ...options,
    allowedHost: (hostname) => hostname === "legistar.com" || hostname.endsWith(".legistar.com")
  });
}
