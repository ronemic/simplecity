import {
  downloadOfficialSiteDocuments,
  getJurisdictionDocumentsDir
} from "@/lib/scraper/downloadDocuments";
import type { JurisdictionConfig } from "@/lib/config/jurisdictions";
import { classifyAgendaItemAttachment } from "@/lib/scraper/itemAttachments";
import type { ScrapePortalOptions } from "@/lib/scraper/primegov";
import { extractPdfTextForMeetings } from "@/lib/scraper/pdfText";
import { waitForSite } from "@/lib/scraper/siteDelay";
import { selectLegistarDocumentsForDownload } from "@/lib/sources/legistar";
import { minutesRecordedDay } from "@/lib/outcomes/minutesRecordedDay";
import type { AgendaItem, PrimeGovDocument, PrimeGovMeeting, SavedMeetingMinutes } from "@/lib/types";
import { CIVIC_TIME_ZONE, civicCalendarDay } from "@/lib/utils/date";
import { withEffectiveSourceMeetingStatus } from "@/lib/utils/meetingStatus";
import { getMeetingWindow } from "@/lib/utils/meetingWindow";
import { cleanText } from "@/lib/utils/slug";
import { isSanFranciscoMinutes, SFGOV_ITEM_ID_PREFIX, SFGOV_ORIGIN } from "@/lib/utils/sourceItemIdentity";

/**
 * San Francisco's own site lists Board of Supervisors meetings that its Legistar
 * calendar can be missing. Only pages on www.sf.gov are read: its robots.txt
 * allows them, while api.sf.gov, the JSON API behind the pages, disallows all
 * automated access. The rendered pages embed the same data as JSON.
 */
const SFGOV_EVENTS_PATH = "/departments--board-supervisors/events";
// www.sf.gov/documents/... redirects to the city's media host.
const SFGOV_DOCUMENT_HOSTS = new Set(["www.sf.gov", "media.api.sf.gov"]);
export const SFGOV_USER_AGENT = "SimpleCity/1.0 (+https://simplecity.app)";
export const SFGOV_MEETING_ID_PREFIX = "san-francisco:sfgov-meeting:";
const SFGOV_REQUEST_TIMEOUT_MS = 30_000;
const SFGOV_REQUEST_ATTEMPTS = 3;
// Ten events per page, about half of them Assessment Appeals Boards.
const SFGOV_MAX_LIST_PAGES = 30;

const BOARD_OF_SUPERVISORS = "Board of Supervisors";
const COVERED_COMMITTEES = [
  "Budget and Appropriations Committee",
  "Budget and Finance Committee",
  "Government Audit and Oversight Committee",
  "Land Use and Transportation Committee",
  "Public Safety and Neighborhood Services Committee",
  "Rules Committee"
];

export type SfgovEvent = {
  id: number;
  title: string;
  live?: boolean;
  cancelled?: boolean;
  overview?: string | null;
  meta: { slug: string };
  date_time?: Array<{
    value?: { is_all_day?: boolean; start_date?: string | null; start_time?: string | null };
  }>;
  meeting_location?: Array<{ type?: string; value?: { line1?: string | null; line2?: string | null } }>;
  primary_agency?: { title?: string | null } | null;
};

type SfgovDependencies = {
  fetchImpl?: typeof fetch;
  now?: Date;
};

type SfgovOptions = Pick<
  ScrapePortalOptions,
  "monthsBack" | "monthsForward" | "documentOutputDir" | "shouldStop" | "log"
> & SfgovDependencies & { jurisdiction: JurisdictionConfig };

/**
 * The body a Legistar or stored meeting belongs to. Legistar names joint
 * sessions after every participant ("Joint Special Meeting - Public Safety and
 * Neighborhood Services Committee and Commission on ..."), so a committee is
 * recognized anywhere in the name.
 */
export function coveredSanFranciscoBody(name?: string | null) {
  const value = cleanText(name || "").toLowerCase();
  if (value === BOARD_OF_SUPERVISORS.toLowerCase()) return BOARD_OF_SUPERVISORS;
  return COVERED_COMMITTEES.find((committee) => value.includes(committee.toLowerCase())) || null;
}

/** sf.gov also files Youth Commission and task force "Rules Committee" pages, so match exactly. */
function eventBody(event: SfgovEvent) {
  const agency = cleanText(event.primary_agency?.title || "").toLowerCase();
  return [BOARD_OF_SUPERVISORS, ...COVERED_COMMITTEES].find((body) => body.toLowerCase() === agency) || null;
}

export function parseSfgovPageProps(html: string): Record<string, unknown> {
  const json = html.match(/<script\b(?=[^>]*\s+id\s*=\s*["']__NEXT_DATA__["'])[^>]*>([\s\S]*?)<\/script\s*>/i)?.[1];
  const props = json ? JSON.parse(json)?.props?.pageProps : null;
  if (!props || typeof props !== "object") throw new Error("sf.gov page did not contain its meeting data.");
  return props;
}

// x-amzn-waf-action names a bot check ("challenge" or "captcha") in front of the site.
const SFGOV_DIAGNOSTIC_HEADERS = ["content-type", "server", "x-cache", "x-amz-cf-pop", "x-amzn-waf-action", "retry-after"];

/** What sf.gov sent instead of a meeting page, so a run log alone can explain the failure. */
function describeUnreadablePage(response: Response, html: string) {
  const text = decodeHtml(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")).slice(0, 200);
  return [
    `HTTP ${response.status}`,
    ...SFGOV_DIAGNOSTIC_HEADERS.flatMap((name) => {
      const value = response.headers.get(name);
      return value ? [`${name}: ${value}`] : [];
    }),
    response.redirected ? `redirected to ${new URL(response.url).pathname}` : null,
    `${Buffer.byteLength(html)} bytes`,
    text ? `page text: "${text}"` : "no page text"
  ].filter(Boolean).join("; ");
}

class SfgovHttpError extends Error {
  constructor(readonly status: number) { super(`HTTP ${status}`); }
}

async function fetchSfgovPageProps(path: string, dependencies: SfgovDependencies) {
  const fetchImpl = dependencies.fetchImpl || fetch;
  const url = new URL(path, SFGOV_ORIGIN).toString();

  for (let attempt = 1; ; attempt += 1) {
    await waitForSite(url);
    let retryable = true;
    try {
      const response = await fetchImpl(url, {
        headers: { Accept: "text/html", "User-Agent": SFGOV_USER_AGENT },
        signal: AbortSignal.timeout(SFGOV_REQUEST_TIMEOUT_MS)
      });
      if (response.url && new URL(response.url).hostname !== new URL(SFGOV_ORIGIN).hostname) {
        retryable = false;
        throw new Error(`redirected to ${response.url}`);
      }
      const accessAction = response.headers.get("x-amzn-waf-action")?.toLowerCase();
      if (accessAction === "challenge" || accessAction === "captcha") {
        retryable = false;
        const html = await response.text();
        throw new Error(
          `sf.gov requires bot verification; approved automated access is needed. Received ${describeUnreadablePage(response, html)}.`
        );
      }
      if (!response.ok) {
        // A refusal is an answer, not an outage: never retry around it.
        retryable = response.status >= 500;
        throw new SfgovHttpError(response.status);
      }
      const html = await response.text();
      try {
        return parseSfgovPageProps(html);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`${reason} Received ${describeUnreadablePage(response, html)}.`);
      }
    } catch (error) {
      if (!retryable || attempt >= SFGOV_REQUEST_ATTEMPTS) {
        throw new Error(`Could not read ${url}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
    }
  }
}

/** Midnight is sf.gov's placeholder for "no time entered". */
function eventClockTime(event: SfgovEvent) {
  const value = event.date_time?.[0]?.value;
  const match = value?.is_all_day ? null : value?.start_time?.match(/^(\d{2}):(\d{2})/);
  if (!match || (match[1] === "00" && match[2] === "00")) return null;
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`;
}

function eventDay(event: SfgovEvent) {
  return event.date_time?.[0]?.value?.start_date?.match(/^\d{4}-\d{2}-\d{2}$/)?.[0] || null;
}

/** The Pacific calendar day as "2026-12-16", comparable with `eventDay`. */
function pacificDay(date: Date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: CIVIC_TIME_ZONE }).format(date);
}

export function sfgovEventToMeeting(
  event: SfgovEvent,
  jurisdiction: Pick<JurisdictionConfig, "name" | "slug" | "platform">,
  now = new Date()
): PrimeGovMeeting | null {
  const bodyName = eventBody(event);
  const day = eventDay(event);
  if (!bodyName || !day || event.live === false) return null;

  const [year, month, date] = day.split("-").map(Number);
  const pageUrl = `${SFGOV_ORIGIN}/${event.meta.slug}`;
  const address = event.meeting_location?.find((location) => location.type === "address")?.value;
  const meeting: PrimeGovMeeting = {
    externalId: `${SFGOV_MEETING_ID_PREFIX}${event.id}`,
    jurisdictionName: jurisdiction.name,
    jurisdictionSlug: jurisdiction.slug,
    platform: jurisdiction.platform,
    section: "Upcoming Meetings",
    status: "Upcoming",
    title: bodyName,
    dateText: `${month}/${date}/${year}`,
    timeText: eventClockTime(event),
    meetingType: bodyName,
    bodyName,
    location: cleanText([address?.line1, address?.line2].filter(Boolean).join(", ")) || null,
    rowText: "",
    source: `${SFGOV_ORIGIN}${SFGOV_EVENTS_PATH}/past`,
    sourceUrl: pageUrl,
    sectionUrl: `${SFGOV_ORIGIN}${SFGOV_EVENTS_PATH}/past`,
    meetingDetailsUrl: pageUrl,
    hasHtmlAgenda: false,
    hasPdf: false,
    documents: []
  };
  meeting.rowText = cleanText(
    [event.title, meeting.dateText, meeting.timeText, event.cancelled ? "Cancelled" : null].filter(Boolean).join(" ")
  );
  if (event.cancelled) return { ...meeting, status: "Cancelled" };
  return withEffectiveSourceMeetingStatus(meeting, now);
}

function decodeHtml(value: string) {
  return cleanText(
    value
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&quot;/g, '"')
      .replace(/&#(?:39|x27);/gi, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
  );
}

/** Reads a meeting page's document list; anything not about this meeting's agenda is skipped. */
export function parseSfgovMeetingDocuments(overview: string) {
  const documents: Array<
    Pick<PrimeGovDocument, "type" | "label" | "url" | "agendaItemNumber" | "isAgendaItemAttachment">
  > = [];

  for (const match of overview.matchAll(/<a\s([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = match[1].match(/(?:^|\s)href="([^"]+)"/i)?.[1];
    const label = decodeHtml(match[2]);
    if (!href || !label) continue;
    let url: URL;
    try {
      url = new URL(decodeHtml(href), SFGOV_ORIGIN);
    } catch {
      continue;
    }
    if (url.origin !== SFGOV_ORIGIN || !url.pathname.startsWith("/documents/")) continue;

    const item = label.match(/^item\s+(?:no\.\s*)?0*(\d{1,3})\b/i);
    if (item) {
      documents.push({
        type: classifyAgendaItemAttachment(label),
        label,
        url: url.toString(),
        agendaItemNumber: item[1],
        isAgendaItemAttachment: true
      });
    } else if (/\bcancell?ation\b/i.test(label)) {
      documents.push({ type: "Notice of Cancellation", label, url: url.toString() });
    } else if (/^agenda\b/i.test(label)) {
      documents.push({ type: "Agenda", label, url: url.toString() });
    } else if (/^minutes\b/i.test(label) || /_minutes[^/]*\.pdf$/i.test(url.pathname)) {
      // The clerk has mislabeled minutes "Meeting (PDF)"; the file name is right.
      documents.push({ type: "Minutes", label: "Minutes", url: url.toString() });
    }
  }
  return documents;
}

async function loadSfgovMeetingDocuments(
  meeting: PrimeGovMeeting,
  pageUrl: string,
  dependencies: SfgovDependencies,
  onlyType?: PrimeGovDocument["type"]
) {
  const page = (await fetchSfgovPageProps(pageUrl, dependencies)).page as { overview?: string | null } | undefined;
  const known = new Set(meeting.documents.map((document) => document.url));
  for (const document of parseSfgovMeetingDocuments(page?.overview || "")) {
    if (known.has(document.url) || (onlyType && document.type !== onlyType)) continue;
    known.add(document.url);
    meeting.documents.push({
      ...document,
      jurisdictionName: meeting.jurisdictionName,
      jurisdictionSlug: meeting.jurisdictionSlug,
      platform: meeting.platform,
      ...(document.isAgendaItemAttachment ? { parentDocumentUrl: pageUrl } : {})
    });
  }
  meeting.hasPdf = meeting.documents.length > 0;
}

/** Board and committee events on sf.gov inside the meeting window, newest last. */
export async function listSfgovMeetingEvents(options: SfgovOptions) {
  const now = options.now || new Date();
  // Longer lookbacks refresh Legistar results; a fallback only needs recent meetings.
  const window = getMeetingWindow(
    { monthsBack: Math.min(options.monthsBack ?? 1, 1), monthsForward: options.monthsForward },
    now
  );
  const startDay = pacificDay(new Date(window.start));
  const endDay = pacificDay(new Date(window.end));
  const events = new Map<number, SfgovEvent>();

  for (const list of ["upcoming", "past"] as const) {
    for (let page = 1; page <= SFGOV_MAX_LIST_PAGES; page += 1) {
      if (options.shouldStop?.()) throw new Error("the pipeline deadline is near");
      let props: Record<string, unknown>;
      try {
        props = await fetchSfgovPageProps(`${SFGOV_EVENTS_PATH}/${list}?page=${page}`, options);
      } catch (error) {
        // The archive can end with a 404 despite advertising more results.
        // Only accept this after a readable first page; refusals and outages
        // still propagate so incomplete ingestion cannot look successful.
        if (page > 1 && error instanceof Error &&
            error.cause instanceof SfgovHttpError && error.cause.status === 404) {
          options.log?.(`sf.gov ${list} archive ended at page ${page} (HTTP 404).`);
          break;
        }
        throw error;
      }
      // Past the last page sf.gov omits the list; on page 1 that means the page changed.
      if (page === 1 && !Array.isArray(props.events)) throw new Error(`sf.gov ${list} meetings page had no meeting list.`);
      const pageEvents = (props.events || []) as SfgovEvent[];
      for (const event of pageEvents) {
        const day = eventDay(event);
        if (day && day >= startDay && day < endDay) events.set(event.id, event);
      }
      const total = Number(props.total) || 0;
      const days = pageEvents.map(eventDay).filter((day): day is string => Boolean(day));
      const leftWindow = days.length > 0 &&
        (list === "past" ? days.every((day) => day < startDay) : days.every((day) => day >= endDay));
      if (pageEvents.length === 0 || page * 10 >= total || leftWindow) break;
    }
  }
  return [...events.values()].sort((left, right) => String(eventDay(left)).localeCompare(String(eventDay(right))));
}

export type MeetingSlot = Pick<PrimeGovMeeting, "dateText" | "timeText" | "meetingType" | "bodyName">;
export type StoredMeetingSlot = MeetingSlot & {
  id?: string;
  externalId?: string | null;
  /** Whether readable minutes are already saved; unset when that was not looked up. */
  hasMinutes?: boolean;
  /** Labels of saved minutes that a later recessed session of this meeting recorded. */
  recessedMinutesLabels?: string[];
};

function slotKey(meeting: MeetingSlot) {
  const body = coveredSanFranciscoBody(meeting.bodyName) || coveredSanFranciscoBody(meeting.meetingType);
  const day = civicCalendarDay(meeting.dateText);
  return body && day ? `${body}|${day}` : null;
}

function slotMinutes(meeting: MeetingSlot) {
  const match = [meeting.dateText, meeting.timeText].filter(Boolean).join(" ")
    .match(/\b(\d{1,2}):(\d{2})\s*([ap])\.?m/i);
  if (!match) return null;
  return (Number(match[1]) % 12) * 60 + Number(match[2]) + (match[3].toLowerCase() === "p" ? 720 : 0);
}

/**
 * Pairs the same meeting across two sources: same body and day, closest start
 * time first. A lone meeting on both sides is the same one even when a clerk
 * moved its time; a second session that day stays unpaired.
 */
export function pairSanFranciscoMeetings<L extends MeetingSlot, R extends MeetingSlot>(left: L[], right: R[]) {
  const candidates = left.flatMap((leftMeeting) => {
    const key = slotKey(leftMeeting);
    if (!key) return [];
    return right.filter((rightMeeting) => slotKey(rightMeeting) === key).map((rightMeeting) => {
      const leftTime = slotMinutes(leftMeeting);
      const rightTime = slotMinutes(rightMeeting);
      const distance = leftTime === null || rightTime === null ? 24 * 60 : Math.abs(leftTime - rightTime);
      return { leftMeeting, rightMeeting, distance };
    });
  }).sort((a, b) => a.distance - b.distance);

  const pairs = new Map<L, R>();
  const used = new Set<R>();
  for (const { leftMeeting, rightMeeting } of candidates) {
    if (pairs.has(leftMeeting) || used.has(rightMeeting)) continue;
    pairs.set(leftMeeting, rightMeeting);
    used.add(rightMeeting);
  }
  return pairs;
}

function hasOwnAgenda(meeting: PrimeGovMeeting) {
  return meeting.status === "Cancelled" || Boolean(meeting.items?.length) ||
    meeting.documents.some((document) => ["Agenda", "Accessible Agenda", "Agenda Packet"].includes(document.type));
}

function hasOwnMinutes(meeting: PrimeGovMeeting) {
  return meeting.documents.some((document) => ["Minutes", "Accessible Minutes"].includes(document.type));
}

const RECESSED_MINUTES_LABEL = "Minutes of recessed session ";

/**
 * When the recessed session behind these minutes met; null for a meeting's own
 * minutes. The label carries it because the label is saved with the document.
 */
export function recessedSessionDateText(document: Pick<PrimeGovDocument, "label">) {
  return document.label.startsWith(RECESSED_MINUTES_LABEL) ? document.label.slice(RECESSED_MINUTES_LABEL.length) : null;
}

const AGENDA_HEADER_CHARACTERS = 2500;

/**
 * The civic day of the meeting an agenda resumes, or null for an ordinary one.
 * A recessed session's agenda is headed "Recessed Meeting" and repeats the
 * deferred items, each with a history line "12/08/2026; MEETING RECESSED." The
 * heading is required: that history follows a file to later meetings too.
 */
export function recessedMeetingDay(agendaText?: string | null) {
  const text = agendaText || "";
  if (!/^\s*Recessed Meeting\s*$/im.test(text.slice(0, AGENDA_HEADER_CHARACTERS))) return null;
  const days = [...text.matchAll(/\b(\d{1,2}\/\d{1,2}\/\d{4});\s*MEETING RECESSED\b/g)]
    .flatMap((match) => civicCalendarDay(match[1]) || []);
  return days.sort().at(-1) || null;
}

/**
 * Folds recessed sessions into the meetings they resume. The session acts on
 * items the first meeting already listed, so it is not a meeting of its own:
 * that would card every item twice. Its minutes go to the first meeting, under a
 * label that names the session's day. Returns the meetings that remain missing.
 */
export function foldRecessedSessions(
  missing: PrimeGovMeeting[],
  legistarMeetings: PrimeGovMeeting[],
  storedMeetings: StoredMeetingSlot[],
  savedMeetingMinutes: SavedMeetingMinutes[],
  log: (message: string) => void = () => undefined
) {
  const resumes = new Map<MeetingSlot, PrimeGovMeeting | StoredMeetingSlot>();
  const meetings = [...missing, ...legistarMeetings];
  const currentMeetings = new Set<MeetingSlot>(meetings);
  const remaining: PrimeGovMeeting[] = [];

  // Oldest first, so a session that recessed again leads back to the first meeting.
  for (const session of [...missing].sort((left, right) =>
    String(civicCalendarDay(left.dateText)).localeCompare(String(civicCalendarDay(right.dateText)))
  )) {
    const agendaText = session.documents.find((document) => document.type === "Agenda")?.extractedText;
    const day = recessedMeetingDay(agendaText);
    if (!day) {
      if (!agendaText && /\(recessed\)/i.test(session.rowText)) {
        log(`Held back ${session.rowText}: its agenda could not be read to find the meeting it resumes.`);
      } else {
        remaining.push(session);
      }
      continue;
    }
    const key = slotKey({ ...session, dateText: day.replace(/^(\d+)-(\d+)-(\d+)$/, "$2/$3/$1") });
    const resumed = [...meetings.filter((meeting) => meeting.status !== "Cancelled"), ...storedMeetings]
      .filter((meeting) => meeting !== session && slotKey(meeting) === key)
      .sort((left, right) => (slotMinutes(right) ?? -1) - (slotMinutes(left) ?? -1))[0];
    if (!resumed) {
      log(`Kept ${session.rowText} as its own meeting: the ${day} meeting it resumes was not found.`);
      remaining.push(session);
      continue;
    }
    const original = resumes.get(resumed) || resumed;
    resumes.set(session, original);
    log(`${session.rowText} resumes the ${original.dateText} meeting; its items are not added again.`);

    const label = `${RECESSED_MINUTES_LABEL}${[session.dateText, session.timeText].filter(Boolean).join(" ")}`;
    const minutes = session.documents.filter((document) => document.type === "Minutes")
      .map((document) => ({ ...document, label }));
    if (minutes.length === 0) continue;
    if (currentMeetings.has(original)) {
      (original as PrimeGovMeeting).documents.push(...minutes);
      continue;
    }
    const stored = original as StoredMeetingSlot;
    if (!stored.id || stored.recessedMinutesLabels?.includes(label)) continue;
    const found = savedMeetingMinutes.find((entry) => entry.meetingId === stored.id);
    if (found) found.meeting.documents.push(...minutes);
    else savedMeetingMinutes.push({ meetingId: stored.id, meeting: { ...session, documents: minutes } });
  }
  return remaining;
}

/**
 * Meetings sf.gov has and Legistar does not. `storedMeetings` are the
 * meetings already saved: one that merely fell off Legistar's calendar page must
 * not come back as a second record.
 *
 * A meeting Legistar lists without any agenda keeps its Legistar identity and
 * gets sf.gov's documents. One with an agenda but no minutes gets only the
 * minutes. Minutes for a saved meeting that Legistar no longer returns come back
 * separately, tied to its saved id, so its record is never written again.
 *
 * Recessed sessions are recognized from their agenda's text, so only when
 * `downloadDocuments` is set.
 */
export async function scrapeMissingSfgovMeetings(
  options: SfgovOptions & {
    downloadDocuments?: boolean;
    legistarMeetings: PrimeGovMeeting[];
    storedMeetings: StoredMeetingSlot[];
  }
): Promise<{ missing: PrimeGovMeeting[]; savedMeetingMinutes: SavedMeetingMinutes[] }> {
  const log = options.log || (() => undefined);
  const now = options.now || new Date();
  const today = pacificDay(now);
  const listed = (await listSfgovMeetingEvents(options)).flatMap((event) => {
    const meeting = sfgovEventToMeeting(event, options.jurisdiction, now);
    // Legistar drops cancelled meetings, so only an upcoming cancellation is news.
    if (!meeting || (event.cancelled && eventDay(event)! < today)) return [];
    return [meeting];
  });

  // Pair against current and saved Legistar meetings together. In two passes, a
  // second session on one day would pair with the first session's saved record.
  const currentIds = new Set(options.legistarMeetings.map((meeting) => meeting.externalId));
  const savedOnly = options.storedMeetings.filter((meeting) =>
    !meeting.externalId?.startsWith(SFGOV_MEETING_ID_PREFIX) && !currentIds.has(meeting.externalId)
  );
  const known = pairSanFranciscoMeetings<PrimeGovMeeting, StoredMeetingSlot>(listed, [
    ...options.legistarMeetings,
    ...savedOnly
  ]);
  const missing = listed.filter((meeting) => !known.has(meeting));
  const touched: PrimeGovMeeting[] = [];

  for (const meeting of missing) {
    await loadSfgovMeetingDocuments(meeting, meeting.meetingDetailsUrl!, options);
    touched.push(meeting);
  }
  for (const legistarMeeting of options.legistarMeetings) {
    if (hasOwnAgenda(legistarMeeting)) continue;
    const listedMeeting = listed.find((meeting) => known.get(meeting) === legistarMeeting);
    if (!listedMeeting || listedMeeting.status === "Cancelled") continue;
    await loadSfgovMeetingDocuments(legistarMeeting, listedMeeting.meetingDetailsUrl!, options);
    if (legistarMeeting.documents.some((document) => document.type === "Agenda")) touched.push(legistarMeeting);
  }

  // Minutes come last: a run short on time keeps the meetings found above.
  const currentMeetings = new Set<StoredMeetingSlot>(options.legistarMeetings);
  const savedMeetingMinutes: SavedMeetingMinutes[] = [];
  for (const [listedMeeting, knownMeeting] of known) {
    if (listedMeeting.status !== "Past") continue;
    if (options.shouldStop?.()) break;
    if (currentMeetings.has(knownMeeting)) {
      const legistarMeeting = knownMeeting as PrimeGovMeeting;
      if (legistarMeeting.status === "Cancelled" || hasOwnMinutes(legistarMeeting) || touched.includes(legistarMeeting)) {
        continue;
      }
      await loadSfgovMeetingDocuments(legistarMeeting, listedMeeting.meetingDetailsUrl!, options, "Minutes");
      if (!hasOwnMinutes(legistarMeeting)) continue;
      touched.push(legistarMeeting);
    } else {
      if (!knownMeeting.id || knownMeeting.hasMinutes !== false) continue;
      await loadSfgovMeetingDocuments(listedMeeting, listedMeeting.meetingDetailsUrl!, options, "Minutes");
      if (!hasOwnMinutes(listedMeeting)) continue;
      savedMeetingMinutes.push({ meetingId: knownMeeting.id, meeting: listedMeeting });
      touched.push(listedMeeting);
    }
    log(`Found sf.gov minutes: ${listedMeeting.rowText} (${listedMeeting.meetingDetailsUrl})`);
  }

  log(`sf.gov lists ${listed.length} Board and committee meeting(s) in the window; ${missing.length} missing from Legistar.`);
  if (options.downloadDocuments && touched.length > 0) {
    const selected = new Set(
      touched.flatMap((meeting) => selectLegistarDocumentsForDownload(meeting, options.monthsBack))
    );
    await downloadOfficialSiteDocuments(null, touched, {
      outputDir: options.documentOutputDir || getJurisdictionDocumentsDir(options.jurisdiction.slug),
      log,
      shouldStop: options.shouldStop,
      userAgent: SFGOV_USER_AGENT,
      documentFilter: (document) =>
        selected.has(document) && new URL(document.url).origin === SFGOV_ORIGIN,
      validateFinalUrl: (url) => SFGOV_DOCUMENT_HOSTS.has(new URL(url).hostname)
    });
    for (const note of await extractPdfTextForMeetings(missing)) log(note);
  }
  const added = options.downloadDocuments
    ? foldRecessedSessions(missing, options.legistarMeetings, savedOnly, savedMeetingMinutes, log)
    : missing;
  for (const meeting of added) log(`Added from sf.gov: ${meeting.rowText} (${meeting.meetingDetailsUrl})`);
  return { missing: added, savedMeetingMinutes };
}

const PAGE_FURNITURE = [
  /^Page \d+(?:\s+Printed at .*)?$/i,
  /^Printed at \d.*$/i,
  /^City and County of San Francisco$/i,
  /^.{0,80}\b\d{4}\s*(?:.{0,60}Committee|Board of Supervisors)?\s*Meeting Agenda$/i
];
const SECTION_HEADING =
  /^(?:CONSENT AGENDA|REGULAR AGENDA|UNFINISHED BUSINESS|NEW BUSINESS|SPECIAL ORDER\b.*|COMMITTEE REPORTS|ROLL CALL FOR INTRODUCTIONS|PUBLIC COMMENT|FOR ADOPTION WITHOUT COMMITTEE REFERENCE|IMPERATIVE AGENDA|CLOSED SESSION|LITIGATION|LEGISLATION INTRODUCED\b.*|LEGISLATION UNDER THE 30-DAY RULE|PENDING LEGISLATION|IN MEMORIAMS?|ADJOURNMENT)$/;
const SUBSECTION_HEADING = /^(?:Recommendations? of the .*Committee|Items \d+ thr?ough \d+|Referred Without Recommendation.*)$/;
const AGENDA_END = /^(?:The Levine Act|Agenda Item Information|Meeting Procedures)$/;
const THIRTY_DAY_RULE = "LEGISLATION UNDER THE 30-DAY RULE";
const LEGISLATION_TYPE = /^(Ordinance|Resolution|Motion|Hearing|Charter Amendment|Petitions and Communications)\b/;

type AgendaItemHeader = { fileNumber: string; agendaNumber: string | null; section: string | null };

/**
 * Splits a Board or committee agenda PDF into items. Every item of legislation
 * is a six-digit file number followed by a bracketed short title, usually under
 * its own "12." line. The generic parser reads the file number as the title and
 * skips the unnumbered 30-day-rule legislation that Legistar also lists.
 *
 * Some pages extract several number-and-file headers in a row and then their
 * texts in the same order, so headers wait in a queue for the next title.
 */
export function parseSanFranciscoAgendaItems(text: string, sourceUrl: string, meetingId: string) {
  const lines = text.split(/\r?\n/).map((line) => cleanText(line))
    .filter((line) => line && !PAGE_FURNITURE.some((pattern) => pattern.test(line)));
  const waiting: AgendaItemHeader[] = [];
  const blocks: Array<{ header: AgendaItemHeader; lines: string[] }> = [];
  let block: string[] | null = null;
  let agendaNumber: string | null = null;
  let section: string | null = null;

  for (const line of lines) {
    const number = line.match(/^(\d{1,3})\.$/)?.[1];
    if (number) {
      agendaNumber = number;
      block = null;
      continue;
    } else if (/^\d{6}$/.test(line)) {
      waiting.push({ fileNumber: line, agendaNumber, section });
      agendaNumber = null;
      block = null;
      continue;
    } else if (SECTION_HEADING.test(line)) {
      section = line;
      block = null;
    } else if (SUBSECTION_HEADING.test(line) || AGENDA_END.test(line)) {
      block = null;
    } else if (line.startsWith("[") && waiting.length > 0) {
      block = [line];
      blocks.push({ header: waiting.shift()!, lines: block });
    } else {
      block?.push(line);
    }
    // Items such as roll call have a number but no file; it must not carry over.
    agendaNumber = null;
  }

  const seen = new Map<string, number>();
  const items = blocks.map(({ header, lines: blockLines }): AgendaItem => {
    const titleEnd = blockLines.findIndex((line) => line.endsWith("]"));
    const title = titleEnd >= 0 ? cleanText(blockLines.slice(0, titleEnd + 1).join(" ")).slice(1, -1) : null;
    const body = blockLines.slice(titleEnd + 1);
    const occurrence = (seen.get(header.fileNumber) || 0) + 1;
    seen.set(header.fileNumber, occurrence);
    return {
      externalId: `${SFGOV_ITEM_ID_PREFIX}${meetingId}-${header.fileNumber}${occurrence > 1 ? `-${occurrence}` : ""}`,
      fileNumber: header.fileNumber,
      agendaNumber: header.agendaNumber,
      itemType: body.map((line) => line.match(LEGISLATION_TYPE)?.[1]).find(Boolean) || null,
      title,
      action: null,
      result: null,
      sourceUrl,
      rowText: cleanText([
        header.section ? `Agenda section: ${header.section}.` : null,
        header.section === THIRTY_DAY_RULE ? "This legislation will not be considered at this meeting." : null,
        header.agendaNumber ? `Item ${header.agendaNumber}.` : null,
        `File ${header.fileNumber}.`,
        title,
        ...body
      ].filter(Boolean).join(" "))
    };
  });
  return { items, unreadFileNumbers: waiting.map((header) => header.fileNumber) };
}

const RECORDED_ACTION_LINE =
  /^((?:FINALLY PASSED|(?:IMMEDIATELY )?PASSED,? ON FIRST READING|ADOPTED|APPROVED|DISAPPROVED|CONTINUED|TABLED|FILED|HEARD AND FILED|RE-REFERRED|REFERRED|FAILED)(?: AS AMENDED)?)(?: by the following vote:?)?$/;
const COMMITTEE_MOTION =
  /\b(?:moved|moved to release\b(?:(?!\bmoved\b)[\s\S]){1,300}?\band) that this [A-Z][A-Za-z ]{2,30} be ([A-Z][A-Z,\- ]*[A-Z])\b(?:(?!\bmoved that\b)[\s\S])*?\bmotion (carried|passed|failed)\b/g;

/**
 * The final action the minutes record for each file, in the "action / Pass"
 * form Legistar gives its items. San Francisco minutes name items by file
 * number only: consent items end in a bare "FINALLY PASSED" line, and motions
 * read "moved that this Ordinance be RECOMMENDED. The motion carried ...".
 */
export function parseSanFranciscoMinutesActions(text: string) {
  const lines = text.split(/\r?\n/).map((line) => cleanText(line))
    .filter((line) => line && !PAGE_FURNITURE.some((pattern) => pattern.test(line)));
  const starts = lines.flatMap((line, index) => /^\d{6}$/.test(line) ? [index] : []);
  const actions = new Map<string, { action: string; result: string }>();

  starts.forEach((start, position) => {
    const block = lines.slice(start + 1, starts[position + 1] ?? lines.length);
    const ending = block.findIndex((line) => SECTION_HEADING.test(line));
    const own = ending >= 0 ? block.slice(0, ending) : block;
    let offset = 0;
    const found: Array<{ at: number; action: string; result: string }> = [];
    for (const line of own) {
      const action = line.match(RECORDED_ACTION_LINE)?.[1];
      if (action) found.push({ at: offset, action, result: action.startsWith("FAILED") ? "Fail" : "Pass" });
      offset += line.length + 1;
    }
    for (const motion of own.join(" ").matchAll(COMMITTEE_MOTION)) {
      found.push({ at: motion.index, action: motion[1], result: motion[2] === "failed" ? "Fail" : "Pass" });
    }
    const last = found.sort((left, right) => left.at - right.at).at(-1);
    if (last) actions.set(lines[start], { action: last.action, result: last.result });
  });
  return actions;
}

/**
 * Legistar shows "Not available" for an item whose action it has not recorded. When
 * it leaves only the result blank, the scraper reads the link "Action details" there.
 */
function hasRecordedResult(item: AgendaItem) {
  return Boolean(item.result) && !/^(?:not available|action details)$/i.test(item.result!);
}

/**
 * False when the minutes' own header names another day. Minutes attached from a
 * recessed session must name that session's day instead.
 */
export function minutesMatchMeetingDay(document: PrimeGovDocument, dateText?: string | null) {
  const recordedDay = minutesRecordedDay(document.extractedText);
  const sessionDateText = recessedSessionDateText(document);
  if (sessionDateText) return recordedDay === civicCalendarDay(sessionDateText);
  return !recordedDay || recordedDay === civicCalendarDay(dateText);
}

/**
 * Copies the actions in a meeting's minutes onto its items, by file number,
 * whether sf.gov or Legistar hosts them. A result the source itself recorded is
 * kept, except that a recessed session's action replaces "MEETING RECESSED".
 */
export function applySfgovMinutesActions(
  meeting: Pick<PrimeGovMeeting, "dateText" | "documents" | "items">,
  log: (message: string) => void = () => undefined
) {
  let count = 0;
  for (const document of meeting.documents) {
    if (!isSanFranciscoMinutes(document) || !document.extractedText) continue;
    if (!minutesMatchMeetingDay(document, meeting.dateText)) {
      log(`Ignored ${document.url}: it records another day, not the ${meeting.dateText} meeting.`);
      continue;
    }
    const actions = parseSanFranciscoMinutesActions(document.extractedText);
    const sessionDateText = recessedSessionDateText(document);
    for (const item of meeting.items || []) {
      const action = actions.get(item.fileNumber || "");
      const waiting = sessionDateText && /^meeting recessed\b/i.test(item.action || "");
      if (!action || (hasRecordedResult(item) && !waiting)) continue;
      Object.assign(item, action, sessionDateText
        ? { recordedIn: { dateText: sessionDateText, sourceUrl: document.url } }
        : {});
      count += 1;
    }
    if (sessionDateText) {
      const files = new Set(meeting.items?.map((item) => item.fileNumber));
      const unlisted = [...actions.keys()].filter((fileNumber) => !files.has(fileNumber));
      if (unlisted.length > 0) {
        log(`${document.url} records file(s) ${unlisted.join(", ")}, which the ${meeting.dateText} meeting did not list.`);
      }
    }
  }
  return count;
}

/** Fills items for meetings whose agenda came from sf.gov, once its text is extracted. */
export function enrichSfgovAgendaItems(
  meetings: PrimeGovMeeting[],
  log: (message: string) => void = () => undefined
) {
  let count = 0;
  for (const meeting of meetings) {
    const agenda = meeting.documents.find(
      (document) => document.type === "Agenda" && document.url.startsWith(`${SFGOV_ORIGIN}/`)
    );
    if (!agenda?.extractedText || meeting.items?.length) continue;

    const meetingId = agenda.url.match(/\/documents\/(\d+)\//)?.[1] || "agenda";
    const { items, unreadFileNumbers } = parseSanFranciscoAgendaItems(
      agenda.extractedText,
      meeting.meetingDetailsUrl || agenda.url,
      meeting.externalId?.startsWith(SFGOV_MEETING_ID_PREFIX)
        ? meeting.externalId.slice(SFGOV_MEETING_ID_PREFIX.length)
        : meetingId
    );
    if (unreadFileNumbers.length > 0) {
      log(`Could not read agenda item(s) for file(s) ${unreadFileNumbers.join(", ")} in ${agenda.url}.`);
    }
    if (items.length === 0) {
      log(`No agenda items recognized in ${agenda.url}.`);
      continue;
    }
    meeting.items = items;
    meeting.agendaItemInventoryComplete = true;
    const minutes = meeting.documents.find((document) =>
      document.type === "Minutes" && document.extractedText && !recessedSessionDateText(document)
    );
    const actions = parseSanFranciscoMinutesActions(minutes?.extractedText || "");
    for (const item of items) Object.assign(item, actions.get(item.fileNumber || ""));
    for (const document of meeting.documents) {
      if (!document.isAgendaItemAttachment) continue;
      // "Item 1 - 261266 - ...": the file number survives agenda renumbering.
      const fileNumber = document.label.match(/\b\d{6}\b/)?.[0];
      const item = items.find((candidate) =>
        fileNumber ? candidate.fileNumber === fileNumber : candidate.agendaNumber === document.agendaItemNumber
      );
      if (!item) continue;
      document.agendaItemNumber = item.agendaNumber;
      document.agendaItemTitle = item.title;
      item.attachments = [...(item.attachments || []), document];
    }
    count += items.length;
  }
  return count;
}
