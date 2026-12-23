import type { SavedMeetingMinutes, ScrapePortalResult } from "@/lib/types";
import { scrapeLegistarMeetings, type ScrapeLegistarOptions } from "@/lib/sources/legistar";
import { scrapeMissingSfgovMeetings, type StoredMeetingSlot } from "@/lib/sources/sfgov";

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Legistar is San Francisco's main source. sf.gov only fills in Board and
 * committee meetings that neither Legistar nor the saved Legistar records have,
 * and minutes those meetings lack.
 */
export async function scrapeSanFranciscoMeetings(
  options: ScrapeLegistarOptions & {
    /** Meetings already saved; leave unset only when nothing will be saved. */
    loadStoredMeetings?: () => Promise<StoredMeetingSlot[]>;
  },
  sources = { scrapeLegistarMeetings, scrapeMissingSfgovMeetings }
): Promise<ScrapePortalResult> {
  const log = options.log || (() => undefined);
  // A limited run reads only part of Legistar, so everything else would look missing.
  if (options.limit) return sources.scrapeLegistarMeetings(options);

  const errors: string[] = [];
  let legistar: ScrapePortalResult | null = null;
  let legistarError: unknown = null;
  try {
    legistar = await sources.scrapeLegistarMeetings(options);
    errors.push(...(legistar.errors || []));
  } catch (error) {
    legistarError = error;
    errors.push(`San Francisco Legistar source failed: ${errorMessage(error)}`);
  }

  const meetings = [...(legistar?.meetings || [])];
  let savedMeetingMinutes: SavedMeetingMinutes[] = [];
  try {
    const storedMeetings = await options.loadStoredMeetings?.() || [];
    const sfgov = await sources.scrapeMissingSfgovMeetings({
      ...options,
      log,
      legistarMeetings: legistar?.meetings || [],
      storedMeetings
    });
    meetings.push(...sfgov.missing);
    savedMeetingMinutes = sfgov.savedMeetingMinutes;
  } catch (error) {
    errors.push(`San Francisco sf.gov source failed: ${errorMessage(error)}`);
  }

  if (legistarError && meetings.length === 0) throw legistarError;

  const upcoming = meetings.filter((meeting) => meeting.status === "Upcoming").length;
  return {
    source: legistar?.source || options.jurisdiction.sourceUrl,
    scrapedAt: new Date().toISOString(),
    totalMeetingCount: meetings.length,
    currentAndUpcomingCount: upcoming,
    archivedCount: meetings.length - upcoming,
    meetings,
    errors,
    savedMeetingMinutes
  };
}
