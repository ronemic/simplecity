import { setTimeout as sleep } from "node:timers/promises";

const DEFAULT_SITE_DELAY_MS = 2_000;

function configuredDelayMs() {
  const raw = process.env.SCRAPER_SITE_DELAY_MS?.trim();
  if (!raw) return DEFAULT_SITE_DELAY_MS;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_SITE_DELAY_MS;
}

/**
 * Returns a function that spaces out request starts to each hostname. Slots are
 * reserved before waiting, so parallel callers queue instead of bursting.
 */
export function createSiteDelay(delayMs: () => number = configuredDelayMs) {
  const nextRequestAt = new Map<string, number>();
  return async (url: string) => {
    const interval = delayMs();
    if (interval <= 0) return;
    const { hostname } = new URL(url);
    const now = Date.now();
    const requestAt = Math.max(now, nextRequestAt.get(hostname) ?? 0);
    nextRequestAt.set(hostname, requestAt + interval);
    if (requestAt > now) await sleep(requestAt - now);
  };
}

/**
 * Call immediately before every page load, API request and document download,
 * and before creating its timeout, so queued time never counts against it.
 * A page's own scripts and images are not delayed.
 */
export const waitForSite = createSiteDelay();
