import fs from "node:fs/promises";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";
import type { JurisdictionConfig } from "@/lib/config/jurisdictions";
import type { LegistarItem, PrimeGovDocument, PrimeGovMeeting, ScrapePortalResult } from "@/lib/types";
import type { ScrapePortalOptions } from "@/lib/scraper/primegov";
import { isRequiredAgendaPacket, isUsableOfficialSourceText } from "@/lib/scraper/documentUsability";
import { cleanText, slugify } from "@/lib/utils/slug";
import { parseMeetingDate } from "@/lib/utils/date";
import { rowTextWithoutFinalFileStatus } from "@/lib/utils/legistarFileStatus";
import { withEffectiveSourceMeetingStatus } from "@/lib/utils/meetingStatus";
import { filterMeetingsToWindow, getMeetingWindow, yearMonthInCivicTime } from "@/lib/utils/meetingWindow";
import { mergeDiscoveredAgendaItemAttachments } from "@/lib/scraper/itemAttachments";
import { downloadOfficialDocumentWithRetries } from "@/lib/scraper/downloadDocuments";
import {
  createStreamDownloadBudget,
  STREAM_DOWNLOAD_MAX_FILE_BYTES
} from "@/lib/scraper/streamDownload";
import { retryInitialNavigation } from "@/lib/scraper/navigation";
import { installLegistarHttpTransport } from "@/lib/scraper/legistarHttpTransport";
import { waitForSite } from "@/lib/scraper/siteDelay";

const DEFAULT_LEGISTAR_URL = "https://sanmateocounty.legistar.com/Calendar.aspx";
export const LEGISTAR_MAX_OPTIONAL_DOCUMENT_BYTES = STREAM_DOWNLOAD_MAX_FILE_BYTES;
export const MAX_LEGISTAR_UPCOMING_ATTACHMENTS_PER_MEETING = 24;
export const LEGISTAR_PORTAL_READY_SELECTOR =
  "a[href*='MeetingDetail.aspx'], a[href*='MeetingDetail'], #ctl00_ContentPlaceHolder1_gridCalendar, #ctl00_ContentPlaceHolder1_btnSearch, #ctl00_ContentPlaceHolder1_lstYears";
const MAX_BUFFERED_LEGISTAR_HTML_BYTES = 50 * 1024 * 1024;

function legistarHtmlToText(html: string) {
  return cleanText(
    html
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, " ")
      .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  );
}

const DOWNLOADABLE_DOCUMENT_TYPES = new Set([
  "Agenda",
  "Accessible Agenda",
  "Agenda Packet",
  "Minutes",
  "Accessible Minutes",
  "Notice of Cancellation",
  "Document"
]);

export type ScrapeLegistarOptions = ScrapePortalOptions & {
  jurisdiction: JurisdictionConfig;
  enrichDetails?: boolean;
  enrichLegislation?: boolean;
  clickSeeMore?: boolean;
  limit?: number;
  maxItemsPerMeeting?: number;
};

type LegistarApiEvent = {
  EventId: number;
  EventBodyId: number;
  EventBodyName: string;
  EventDate: string;
  EventTime: string | null;
  EventLocation: string | null;
  EventAgendaStatusName: string | null;
  EventMinutesStatusName: string | null;
  EventAgendaFile: string | null;
  EventMinutesFile: string | null;
  EventComment: string | null;
  EventInSiteURL: string | null;
};

type LegistarApiEventItem = {
  EventItemId: number;
  EventItemAgendaNumber: string | null;
  EventItemMatterFile: string | null;
  EventItemMatterType: string | null;
  EventItemTitle: string | null;
  EventItemActionName: string | null;
  EventItemActionText: string | null;
  EventItemPassedFlagName: string | null;
  EventItemMatterId: number | null;
  EventItemMatterGuid: string | null;
};

// Legistar agendas carry typesetting rows that control where the printed PDF
// paginates. They surface through the API as ordinary event items, so without
// this they become agenda items, fail summarization, and publish as placeholder
// cards. Deliberately narrow: a row is only discarded when it has no matter, no
// recorded action, and a title that is nothing but the layout marker itself.
const LEGISTAR_LAYOUT_MARKER = /^\s*page\s*breaks?\s*$/i;

export function isLegistarLayoutMarker(
  item: Pick<
    LegistarApiEventItem,
    "EventItemTitle" | "EventItemMatterId" | "EventItemActionText"
  >
) {
  if (item.EventItemMatterId || item.EventItemActionText) return false;
  return LEGISTAR_LAYOUT_MARKER.test(item.EventItemTitle || "");
}

// Santa Barbara County stamps the same scaffolding into every Board agenda:
// section headings, standing legal and accessibility notices, the hearing-room
// address, and session transitions. They arrive as event items with no matter
// and no recorded action, so each one became a card the model could not write.
// Measured across 33 meetings, these 26 shapes account for 83% of the rows that
// still failed after layout markers were removed.
//
// Every substantive counterpart survives: closed-session topics, resolutions,
// and administrative items all carry a matter record, and anything the clerk
// later files minutes text against carries an action. The guard below re-admits
// a row the moment it gains either, so this can only ever drop empty scaffolding.
const SANTA_BARBARA_AGENDA_SCAFFOLDING = [
  /^closed session$/i,
  /^recess(?:ed)? to closed session$/i,
  /^board meeting procedures$/i,
  /^late distribution and ex-?parte communications?$/i,
  /^disclosure of campaign contributions$/i,
  /^disability access(?: and accommodation requests)?$/i,
  /^challenges$/i,
  /^if you challenge a determination made on a matter on this agenda in court\b/i,
  /^all matters listed hereunder constitute a consent agenda\b/i,
  /^https?:\/\/\S+$/i,
  /^county executive officer'?s report$/i,
  /^departmental agenda\b.*\bplanning items and public hearings$/i,
  /^administrative agenda$/i,
  /^administrative items?$/i,
  /^approval of administrative agenda$/i,
  /^resolutions to be presented$/i,
  /^honorary resolutions$/i,
  /^hearing requests$/i,
  /^board of supervisors$/i,
  /^county administration building\b/i,
  /^joseph centeno betteravia\b/i,
  // "9:00 A.M. ..... Convened to Regular Session"
  /^\d{1,2}:\d{2}\s*[ap]\.?\s*m\.?\s*\.*\s*(?:convene|convened|recess|recessed)\s+to\b/i,
  /^addendum$/i
];

export function isSantaBarbaraAgendaScaffolding(
  item: Pick<
    LegistarApiEventItem,
    "EventItemTitle" | "EventItemMatterId" | "EventItemActionText"
  >
) {
  if (item.EventItemMatterId || item.EventItemActionText) return false;
  const title = (item.EventItemTitle || "").replace(/\s+/g, " ").trim();
  if (!title) return false;
  return SANTA_BARBARA_AGENDA_SCAFFOLDING.some((pattern) => pattern.test(title));
}

export function shouldEnrichLegistarAgendaAttachments(
  options: Pick<ScrapeLegistarOptions, "enrichAgendaAttachments" | "enrichLegislation">
) {
  return options.enrichAgendaAttachments ?? options.enrichLegislation ?? true;
}

export function shouldEnrichLegistarMeetingAttachments(
  meeting: Pick<PrimeGovMeeting, "section" | "status">,
  options: Pick<ScrapeLegistarOptions, "enrichLegislation">
) {
  return (
    options.enrichLegislation === true ||
    meeting.status === "Upcoming" ||
    meeting.section === "Upcoming Meetings"
  );
}

type LegistarDocument = PrimeGovDocument;

type LegistarMeeting = PrimeGovMeeting & {
  meetingDetailsUrl?: string | null;
  detailText?: string | null;
  documents: LegistarDocument[];
  items?: LegistarItem[];
};

function dedupeDocuments(documents: LegistarDocument[]) {
  const seen = new Set<string>();
  const result: LegistarDocument[] = [];

  for (const doc of documents) {
    const key = `${doc.type}|${doc.url.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(doc);
  }

  return result;
}

function countByStatus(meetings: PrimeGovMeeting[], status: string) {
  return meetings.filter((meeting) => meeting.status === status).length;
}

function getUrlIdentity(url: string | null | undefined) {
  if (!url) return { id: null as string | null, guid: null as string | null };

  try {
    const parsed = new URL(url);
    return {
      id: parsed.searchParams.get("ID"),
      guid: parsed.searchParams.get("GUID")
    };
  } catch {
    return { id: null, guid: null };
  }
}

export function makeLegistarMeetingExternalId(
  jurisdictionSlug: string,
  meetingDetailsUrl: string | null | undefined,
  fallback: string
) {
  const { id, guid } = getUrlIdentity(meetingDetailsUrl);
  if (id || guid) {
    return [jurisdictionSlug, "legistar-meeting", id, guid]
      .filter(Boolean)
      .join(":")
      .toLowerCase();
  }

  return slugify(`${jurisdictionSlug}-legistar-meeting-${fallback}`);
}

function legistarMeetingMergeKey(meeting: LegistarMeeting) {
  const { id, guid } = getUrlIdentity(meeting.meetingDetailsUrl);

  if (id || guid) {
    return [
      meeting.jurisdictionSlug || "legistar",
      "legistar",
      id,
      guid
    ]
      .filter(Boolean)
      .join("-");
  }

  return [
    meeting.jurisdictionSlug || "legistar",
    meeting.bodyName || meeting.meetingType || meeting.title,
    meeting.dateText || "",
    meeting.timeText || ""
  ]
    .join("|")
    .toLowerCase();
}

function hasCancellationSignal(meeting: LegistarMeeting) {
  return (
    /\b(cancelled|canceled)\b/i.test(`${meeting.title} ${meeting.rowText}`) ||
    meeting.documents.some((doc) => doc.type === "Notice of Cancellation")
  );
}

function mergeLegistarMeetings(meetings: LegistarMeeting[]) {
  const byKey = new Map<string, LegistarMeeting>();

  for (const meeting of meetings) {
    const key = legistarMeetingMergeKey(meeting);
    const existing = byKey.get(key);

    if (!existing) {
      byKey.set(key, meeting);
      continue;
    }

    const upcoming =
      existing.section === "Upcoming Meetings" ||
      meeting.section === "Upcoming Meetings";
    const cancelled = hasCancellationSignal(existing) || hasCancellationSignal(meeting);
    const existingTitle = existing.title || "";
    const meetingTitle = meeting.title || "";
    const existingLocation = existing.location || "";
    const meetingLocation = meeting.location || "";

    byKey.set(key, {
      ...existing,
      section: upcoming ? "Upcoming Meetings" : existing.section,
      status: cancelled ? "Cancelled" : upcoming ? "Upcoming" : "Past",
      title: meetingTitle.length > existingTitle.length ? meeting.title : existing.title,
      location:
        meetingLocation.length > existingLocation.length ? meeting.location : existing.location,
      sourceUrl: existing.sourceUrl || meeting.sourceUrl,
      meetingDetailsUrl: existing.meetingDetailsUrl || meeting.meetingDetailsUrl,
      documents: dedupeDocuments([...existing.documents, ...meeting.documents]),
      items: [...(existing.items || []), ...(meeting.items || [])]
    });
  }

  return [...byKey.values()];
}

function inferLegistarMeetingStatus(meeting: LegistarMeeting): LegistarMeeting {
  if (meeting.status === "Cancelled" || hasCancellationSignal(meeting)) {
    return {
      ...meeting,
      status: "Cancelled"
    };
  }

  return withEffectiveSourceMeetingStatus(meeting);
}

function makeLegistarItemExternalId(sourceUrl: string, fallback: string) {
  const { id, guid } = getUrlIdentity(sourceUrl);

  if (id || guid) {
    return ["legistar-item", id, guid].filter(Boolean).join("-");
  }

  return slugify(`legistar-item-${fallback || sourceUrl}`);
}

function formatLegistarItems(items: LegistarItem[] = []) {
  if (items.length === 0) return "";

  const lines = ["Meeting Items:"];
  for (const item of items) {
    lines.push(
      [
        item.agendaNumber ? `Agenda # ${item.agendaNumber}` : null,
        item.fileNumber ? `File # ${item.fileNumber}` : null,
        item.itemType,
        item.title
      ]
        .filter(Boolean)
        .join(" | ")
    );

    if (item.action) lines.push(`Action: ${item.action}`);
    if (item.result) lines.push(`Result: ${item.result}`);
    if (item.recommendedAction) lines.push(`Recommended Action: ${item.recommendedAction}`);
    if (item.legislationText) lines.push(`Legislation Text: ${item.legislationText}`);
    lines.push(`Source: ${item.sourceUrl}`);
  }

  return lines.join("\n");
}

async function mapLimit<T, R>(
  values: T[],
  limit: number,
  mapper: (value: T, index: number) => Promise<R>
) {
  const results = new Array<R>(values.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < values.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await mapper(values[current], current);
    }
  }

  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, values.length)) }, () => worker())
  );

  return results;
}

function applyJurisdictionMetadata(meetings: PrimeGovMeeting[], jurisdiction: JurisdictionConfig) {
  for (const meeting of meetings) {
    meeting.jurisdictionName = jurisdiction.name;
    meeting.jurisdictionSlug = jurisdiction.slug;
    meeting.platform = jurisdiction.platform;

    for (const doc of meeting.documents) {
      doc.jurisdictionName = jurisdiction.name;
      doc.jurisdictionSlug = jurisdiction.slug;
      doc.platform = jurisdiction.platform;
    }
  }
}

function shouldIgnoreLink(label = "", href = "") {
  const text = cleanText(label).toLowerCase();
  const url = href.toLowerCase();

  return (
    text.includes("login") ||
    text.includes("rss") ||
    text.includes("print") ||
    text.includes("email") ||
    text.includes("home") ||
    text.includes("search") ||
    text.includes("full calendar") ||
    text.includes("back to") ||
    text.includes("share") ||
    text.includes("subscribe") ||
    text.includes("export to icalendar") ||
    text.includes("export to excel") ||
    text.includes("export to pdf") ||
    text.includes("export to word") ||
    text.includes("city home") ||
    text.includes("search files") ||
    text.includes("skip to main content") ||
    text.includes("prior council meeting documents") ||
    text.includes("prior advisory body meeting documents") ||
    text === "meetings" ||
    text === "help" ||
    text === "not available" ||
    text === "home" ||
    url.includes("calendar.aspx?eid=") ||
    url.includes("#") ||
    url.endsWith("#") ||
    url.startsWith("javascript:")
  );
}

function isLegistarViewUrl(url: string) {
  try {
    return new URL(url).pathname.toLowerCase().includes("/view.ashx");
  } catch {
    return false;
  }
}

function shouldDownloadLegistarDocument(doc: LegistarDocument) {
  if (doc.isAgendaItemAttachment) return true;
  if (DOWNLOADABLE_DOCUMENT_TYPES.has(doc.type)) return true;
  return doc.type === "Media" && isLegistarViewUrl(doc.url);
}

export function selectLegistarDocumentsForDownload(
  meeting: Pick<PrimeGovMeeting, "documents" | "section" | "status">,
  monthsBack = 1
) {
  let upcomingAttachmentCount = 0;
  const isUpcoming =
    meeting.status === "Upcoming" || meeting.section === "Upcoming Meetings";

  return meeting.documents.filter((document) => {
    if (
      !shouldDownloadLegistarDocument(document) ||
      !shouldDownloadLegistarDocumentForWindow(document, monthsBack, meeting.documents)
    ) {
      return false;
    }

    // Item attachments help create upcoming decision cards, but add no value to
    // nightly result reconciliation for meetings that have already happened.
    // Legistar can expose hundreds of historical attachments per meeting, so
    // downloading all of them can prevent official minutes from being parsed.
    if (!document.isAgendaItemAttachment) return true;
    if (!isUpcoming) return false;
    if (upcomingAttachmentCount >= MAX_LEGISTAR_UPCOMING_ATTACHMENTS_PER_MEETING) {
      return false;
    }

    upcomingAttachmentCount += 1;
    return true;
  });
}

export function legistarDocumentDownloadPriority(doc: PrimeGovDocument) {
  if (["Minutes", "Accessible Minutes"].includes(doc.type)) return 0;
  if (["Agenda", "Accessible Agenda", "Notice of Cancellation"].includes(doc.type)) return 1;
  if (doc.type === "Agenda Packet") return 2;
  if (doc.isAgendaItemAttachment) return 4;
  return 3;
}

export function classifyLegistarLink(label = "", href = ""): LegistarDocument["type"] {
  const text = cleanText(label).toLowerCase();
  const url = href.toLowerCase();

  if (
    text.includes("meeting cancellation notice") ||
    text.includes("cancellation notice")
  ) {
    return "Notice of Cancellation";
  }

  if (text.includes("accessible agenda")) return "Accessible Agenda";
  if (text.includes("agenda packet") || text.includes("packet")) return "Agenda Packet";
  if (text === "agenda" || text.includes("agenda")) return "Agenda";
  if (text.includes("accessible minutes")) return "Accessible Minutes";
  if (text.includes("minutes")) return "Minutes";
  if (text.includes("meeting detail") || url.includes("meetingdetail.aspx")) return "Meeting Details";
  if (
    text.includes("media") ||
    text.includes("video") ||
    url.includes("video.aspx") ||
    url.includes("mediaplayer") ||
    url.includes("granicus.com") ||
    url.includes("swagit.com") ||
    url.includes("mode=granicus")
  ) return "Media";
  if (text.includes("audio")) return "Audio";
  if (text.includes("caption") || text.includes("transcript")) return "Captions";
  if (text.includes("calendar") || text.includes("icalendar")) return "Calendar";
  if (url.includes("view.ashx") || url.includes(".pdf") || url.includes("document")) return "Document";

  return "Other";
}

function acceptedDocumentType(type: string) {
  return [
    "Agenda",
    "Accessible Agenda",
    "Agenda Packet",
    "Minutes",
    "Accessible Minutes",
    "Notice of Cancellation",
    "Media",
    "Audio",
    "Captions",
    "Meeting Details",
    "Calendar",
    "Document"
  ].includes(type);
}

export async function waitForLegistarPortal(
  page: Page,
  portalUrl: string,
  log: (message: string) => void
) {
  await retryInitialNavigation(async () => {
    await waitForSite(portalUrl);
    await page.goto(portalUrl, {
      waitUntil: "networkidle",
      timeout: 60000
    });

    await page.waitForTimeout(5000);
    await page.waitForSelector(LEGISTAR_PORTAL_READY_SELECTOR, {
      state: "attached",
      timeout: 30000
    });
  }, { label: "Legistar portal", log });
}

function buildLegistarDocumentFilename(meeting: PrimeGovMeeting, docType: string, sourceUrl: string) {
  let documentId = "unknown-id";

  try {
    const parsed = new URL(sourceUrl);
    documentId =
      parsed.searchParams.get("ID") ||
      parsed.searchParams.get("FileID") ||
      parsed.searchParams.get("MeetingID") ||
      parsed.pathname.split("/").filter(Boolean).at(-1) ||
      documentId;
  } catch {
    documentId = sourceUrl.slice(-24);
  }

  return [
    meeting.section === "Past Meetings" ? "past" : "upcoming",
    meeting.dateText ? slugify(meeting.dateText) : "no-date",
    slugify(meeting.title || "untitled-meeting"),
    slugify(docType),
    slugify(documentId)
  ]
    .filter(Boolean)
    .join("__");
}

export async function downloadLegistarDocuments(
  context: BrowserContext,
  meetings: PrimeGovMeeting[],
  options: {
    outputDir?: string;
    log?: (message: string) => void;
    shouldStop?: () => boolean;
    monthsBack?: number;
  } = {}
) {
  const docsDir = options.outputDir || path.join(process.cwd(), "scraped-primegov");
  const log = options.log || (() => undefined);
  const budget = createStreamDownloadBudget();
  let downloaded = 0;
  let failed = 0;

  await fs.mkdir(docsDir, { recursive: true });

  const downloadQueue = meetings
    .flatMap((meeting) =>
      selectLegistarDocumentsForDownload(meeting, options.monthsBack)
        .map((doc) => ({ meeting, doc }))
    )
    .sort(
      (left, right) =>
        legistarDocumentDownloadPriority(left.doc) -
        legistarDocumentDownloadPriority(right.doc)
    );

  for (const { meeting, doc } of downloadQueue) {
      if (options.shouldStop?.()) {
        log("Stopping Legistar document downloads early because the pipeline deadline is near.");
        return { downloaded, failed };
      }

      const filename = buildLegistarDocumentFilename(meeting, doc.type, doc.url);

      try {
        const headers = {
          Referer: meeting.meetingDetailsUrl || meeting.sourceUrl || doc.url
        };
        const targetPath = path.join(docsDir, filename);
        const streamed = await downloadOfficialDocumentWithRetries(
          context,
          doc.url,
          targetPath,
          { shouldStop: options.shouldStop },
          {
            headers,
            budget,
            shouldStop: options.shouldStop
          },
          log
        );
        try {
          if (streamed.prefix.subarray(0, 5).toString() === "%PDF-") {
            const filePath = path.join(docsDir, `${filename}.pdf`);
            await streamed.commit(filePath);

            downloaded += 1;
            doc.localPath = filePath;
            doc.bytes = streamed.bytes;
            doc.downloadError = null;
            log(`Downloaded: ${filePath}`);
            continue;
          }

          const contentType = streamed.headers.get("content-type") || "";
          const prefixText = streamed.prefix.toString("utf8");
          if (/\btext\/html\b/i.test(contentType) || /^\s*</.test(prefixText)) {
            const bodyText = streamed.bytes <= MAX_BUFFERED_LEGISTAR_HTML_BYTES
              ? await fs.readFile(streamed.tempPath, "utf8")
              : null;
            const extractedText = bodyText === null ? null : legistarHtmlToText(bodyText);
            if (!extractedText || !isUsableOfficialSourceText(extractedText)) {
              failed += 1;
              doc.localPath = null;
              doc.bytes = streamed.bytes;
              doc.extractedText = null;
              doc.extractionCharacterCount = 0;
              doc.downloadError = bodyText === null
                ? `Legistar HTML exceeded the ${MAX_BUFFERED_LEGISTAR_HTML_BYTES}-byte validation limit.`
                : "Legistar returned an unusable HTML response.";
              log(`Rejected unusable Legistar HTML: ${doc.url}`);
              continue;
            }

            const filePath = path.join(docsDir, `${filename}.html`);
            await streamed.commit(filePath);

            downloaded += 1;
            doc.localPath = filePath;
            doc.bytes = streamed.bytes;
            doc.extractedText = extractedText;
            doc.extractionCharacterCount = extractedText.length;
            doc.downloadError = null;
            log(`Saved HTML document text: ${filePath}`);
            continue;
          }

          failed += 1;
          doc.localPath = null;
          doc.bytes = streamed.bytes;
          doc.downloadError = "Downloaded file was not a PDF or usable HTML document.";
          log(`Unsupported Legistar document response: ${doc.url}`);
        } finally {
          await streamed.cleanup();
        }
      } catch (error) {
        failed += 1;
        doc.localPath = null;
        doc.downloadError = error instanceof Error ? error.message : "Unknown download error";
        log(`Download error for ${doc.url}: ${doc.downloadError}`);
      }
  }

  return { downloaded, failed };
}

export function shouldDownloadLegistarDocumentForWindow(
  document: PrimeGovDocument,
  monthsBack = 1,
  meetingDocuments: readonly PrimeGovDocument[] = [document]
) {
  return (
    monthsBack <= 1 ||
    isRequiredAgendaPacket(document, meetingDocuments) ||
    ["Agenda", "Accessible Agenda", "Minutes", "Accessible Minutes", "Notice of Cancellation"].includes(
      document.type
    )
  );
}

async function scrapeLegistarDetails(context: BrowserContext, meeting: LegistarMeeting, log: (message: string) => void) {
  const detailUrl = meeting.meetingDetailsUrl;
  if (!detailUrl) return;

  const page = await context.newPage();

  try {
    await waitForSite(detailUrl);
    await page.goto(detailUrl, {
      waitUntil: "networkidle",
      timeout: 60000
    });
    await page.evaluate("globalThis.__name = (value) => value");
    await page.waitForTimeout(1500);

    const detail = await page.evaluate(() => {
      function cleanTextInPage(value = "") {
        return value.replace(/\s+/g, " ").trim();
      }

      function cleanMultiline(value = "") {
        return value
          .replace(/\r/g, "\n")
          .replace(/[ \t]+/g, " ")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
      }

      function anchorLabel(anchor: HTMLAnchorElement) {
        const image = anchor.querySelector("img");

        return cleanTextInPage(
          anchor.innerText ||
            anchor.textContent ||
            image?.getAttribute("alt") ||
            image?.getAttribute("title") ||
            anchor.getAttribute("title") ||
            ""
        );
      }

      function absoluteUrl(href: string | null) {
        if (!href) return null;

        try {
          const url = new URL(href, window.location.href);
          if (!["http:", "https:"].includes(url.protocol)) return null;
          return url.toString();
        } catch {
          return null;
        }
      }

      function urlFromOnclick(onclick: string | null) {
        if (!onclick) return null;

        const match =
          onclick.match(/window\.open\(\s*['"]([^'"]+)['"]/i) ||
          onclick.match(/OpenWindow\(\s*['"]([^'"]+)['"]/i);

        return absoluteUrl(match?.[1] || null);
      }

      function elementUrl(anchor: HTMLAnchorElement) {
        return urlFromOnclick(anchor.getAttribute("onclick")) ||
          absoluteUrl(anchor.getAttribute("href"));
      }

      function normalizeHeader(value = "") {
        return cleanTextInPage(value).toLowerCase().replace(/\s+/g, " ");
      }

      const links = Array.from(document.querySelectorAll("a[href]"))
        .map((anchor) => ({
          label: anchorLabel(anchor as HTMLAnchorElement),
          href: elementUrl(anchor as HTMLAnchorElement)
        }))
        .filter((link): link is { label: string; href: string } => Boolean(link.href));

      const itemAnchors = Array.from(
        document.querySelectorAll('a[href*="LegislationDetail.aspx"]')
      ) as HTMLAnchorElement[];
      const seenItemUrls = new Set<string>();
      const items = [];

      for (const itemAnchor of itemAnchors) {
        const sourceUrl = elementUrl(itemAnchor);
        if (!sourceUrl || seenItemUrls.has(sourceUrl)) continue;
        seenItemUrls.add(sourceUrl);

        const row = itemAnchor.closest("tr");
        if (!row) continue;

        const table = row.closest("table");
        const headerRow = table
          ? Array.from(table.querySelectorAll("tr")).find((candidate) => {
              const text = cleanTextInPage((candidate as HTMLElement).innerText || "").toLowerCase();
              return text.includes("file") && text.includes("title");
            })
          : null;

        const headers = headerRow
          ? Array.from(headerRow.querySelectorAll("th,td")).map((cell) =>
              normalizeHeader((cell as HTMLElement).innerText || cell.textContent || "")
            )
          : [];
        const cells = Array.from(row.querySelectorAll(":scope > td")) as HTMLTableCellElement[];
        const cellTexts = cells.map((cell) =>
          cleanTextInPage(cell.innerText || cell.textContent || "")
        );

        function valueForHeader(candidates: string[]) {
          for (const candidate of candidates) {
            const index = headers.findIndex(
              (header) => header === candidate || header.includes(candidate)
            );

            if (index >= 0 && cellTexts[index]) {
              return cellTexts[index];
            }
          }

          return null;
        }

        items.push({
          fileNumber:
            cleanTextInPage(itemAnchor.innerText || itemAnchor.textContent || "") ||
            valueForHeader(["file #", "file"]),
          agendaNumber: valueForHeader(["agenda #", "agenda"]),
          itemType: valueForHeader(["type"]),
          title: valueForHeader(["title"]),
          action: valueForHeader(["action"]),
          result: valueForHeader(["result", "action details"]),
          fileStatus: valueForHeader(["status"]),
          sourceUrl,
          rowText: cleanTextInPage((row as HTMLElement).innerText || "")
        });
      }

      return {
        bodyText: cleanMultiline(document.body.innerText || ""),
        links,
        items
      };
    });

    const detailDocs: LegistarDocument[] = [];

    for (const link of detail.links) {
      const url = link.href;
      if (shouldIgnoreLink(link.label, url)) continue;
      const type = classifyLegistarLink(link.label, url);
      if (!acceptedDocumentType(type)) continue;

      detailDocs.push({
        type,
        label: link.label || type,
        url,
        jurisdictionName: meeting.jurisdictionName,
        jurisdictionSlug: meeting.jurisdictionSlug,
        platform: meeting.platform
      });
    }

    const items = detail.items.map(({ fileStatus, ...item }) => ({
      ...item,
      rowText: rowTextWithoutFinalFileStatus(item.rowText, { fileStatus, title: item.title }),
      externalId: makeLegistarItemExternalId(
        item.sourceUrl,
        [item.fileNumber, item.agendaNumber, item.title].filter(Boolean).join("-")
      )
    }));

    meeting.items = items;
    meeting.agendaItemInventoryComplete = items.length > 0;
    meeting.detailText = cleanText([detail.bodyText, formatLegistarItems(items)].filter(Boolean).join("\n\n"));
    meeting.documents = dedupeDocuments([...meeting.documents, ...detailDocs]);
    meeting.hasPdf = meeting.documents.some((doc) =>
      ["Agenda", "Accessible Agenda", "Agenda Packet", "Document", "Minutes", "Accessible Minutes"].includes(doc.type)
    );

    log(`Enriched Legistar detail page for ${meeting.title}; captured ${items.length} meeting items.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown Legistar detail page error";
    meeting.extractionNotes = [
      ...(meeting.extractionNotes || []),
      `Legistar detail page enrichment failed: ${message}`
    ];
    log(`Legistar detail page enrichment failed for ${meeting.title}: ${message}`);
  } finally {
    await page.close();
  }
}

async function enrichLegislationItem(context: BrowserContext, item: LegistarItem): Promise<LegistarItem> {
  const page = await context.newPage();

  try {
    await waitForSite(item.sourceUrl);
    await page.goto(item.sourceUrl, {
      waitUntil: "networkidle",
      timeout: 60000
    });
    await page.evaluate("globalThis.__name = (value) => value");
    await page.waitForTimeout(1000);

    const detail = await page.evaluate(() => {
      function cleanTextInPage(value = "") {
        return value.replace(/\s+/g, " ").trim();
      }

      function cleanMultiline(value = "") {
        return value
          .replace(/\r/g, "\n")
          .replace(/[ \t]+/g, " ")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
      }

      function htmlToText(html = "") {
        return cleanMultiline(
          html
            .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, " ")
            .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, " ")
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<\/(p|div|li|tr|td|th|h1|h2|h3|h4|h5|h6)>/gi, "\n")
            .replace(/<[^>]+>/g, " ")
            .replace(/&nbsp;/gi, " ")
            .replace(/&amp;/gi, "&")
            .replace(/&lt;/gi, "<")
            .replace(/&gt;/gi, ">")
            .replace(/&quot;/gi, '"')
            .replace(/&#39;/gi, "'")
        );
      }

      function absoluteUrl(href: string | null) {
        if (!href) return null;

        try {
          const url = new URL(href, window.location.href);
          if (!["http:", "https:"].includes(url.protocol)) return null;
          return url.toString();
        } catch {
          return null;
        }
      }

      function extractBlock(bodyText: string, label: string, stopLabels: string[]) {
        const lower = bodyText.toLowerCase();
        const start = lower.lastIndexOf(label.toLowerCase());
        if (start < 0) return null;

        const contentStart = start + label.length;
        let end = bodyText.length;

        for (const stopLabel of stopLabels) {
          const stopIndex = lower.indexOf(stopLabel.toLowerCase(), contentStart);
          if (stopIndex >= 0 && stopIndex < end) end = stopIndex;
        }

        return cleanMultiline(bodyText.slice(contentStart, end)) || null;
      }

      const visibleText = cleanMultiline(document.body.innerText || "");
      const bodyText = cleanMultiline(
        `${visibleText}\n\n${htmlToText(document.documentElement.innerHTML || "")}`
      );
      const fileNumber = bodyText.match(/File #:\s*([^\s]+)/i)?.[1] || null;
      const itemType = bodyText.match(/Type:\s*(.+?)\s+Status:/i)?.[1]?.trim() || null;
      const status =
        bodyText.match(/Status:\s*(.+?)\s+Meeting Body:/i)?.[1]?.trim() ||
        bodyText.match(/Status:\s*(.+?)\s+On agenda:/i)?.[1]?.trim() ||
        null;
      const meetingBody = bodyText.match(/Meeting Body:\s*(.+?)\s+On agenda:/i)?.[1]?.trim() || null;
      const onAgenda = bodyText.match(/On agenda:\s*([^\n]+)/i)?.[1]?.trim() || null;
      const title = extractBlock(bodyText, "Title:", ["Attachments:", "History", "Text"]);
      const recommendedAction = extractBlock(bodyText, "Recommended Action", [
        "Legislation Text",
        "Legislation Details"
      ]);
      const legislationText = extractBlock(bodyText, "Legislation Text", ["Legislation Details"]);
      const attachments = Array.from(document.querySelectorAll("a[href]"))
        .map((anchor) => {
          const element = anchor as HTMLAnchorElement;
          const image = element.querySelector("img");
          const label = cleanTextInPage(
            element.innerText ||
              element.textContent ||
              image?.getAttribute("alt") ||
              image?.getAttribute("title") ||
              ""
          );
          const url = absoluteUrl(element.getAttribute("href"));

          return {
            type: "Attachment" as const,
            label,
            url
          };
        })
        .filter(
          (attachment): attachment is { type: "Attachment"; label: string; url: string } =>
            Boolean(
              attachment.url &&
                attachment.label &&
                attachment.url.toLowerCase().includes("view.ashx")
            )
        );

      return {
        fileNumber,
        itemType,
        status,
        meetingBody,
        onAgenda,
        title,
        recommendedAction,
        legislationText,
        attachments
      };
    });

    return {
      ...item,
      fileNumber: detail.fileNumber || item.fileNumber,
      itemType: detail.itemType || item.itemType,
      title: item.title || detail.title,
      status: detail.status,
      meetingBody: detail.meetingBody,
      onAgenda: detail.onAgenda,
      recommendedAction: detail.recommendedAction,
      legislationText: detail.legislationText,
      attachments: detail.attachments
    };
  } catch (error) {
    return {
      ...item,
      extractionError: error instanceof Error ? error.message : String(error)
    };
  } finally {
    await page.close();
  }
}

async function extractVisibleLegistarMeetings(
  page: Page,
  jurisdiction: JurisdictionConfig
): Promise<LegistarMeeting[]> {
  await page.evaluate("globalThis.__name = (value) => value");

  const rawMeetings = (await page.evaluate(
    ({ jurisdiction }) => {
      function cleanTextInPage(text = "") {
        return text.replace(/\s+/g, " ").trim();
      }

      function yPos(el: Element) {
        const rect = el.getBoundingClientRect();
        return rect.top + window.scrollY;
      }

      function absoluteUrl(href: string | null) {
        if (!href) return null;

        try {
          const url = new URL(href, window.location.href);
          if (!["http:", "https:"].includes(url.protocol)) return null;
          return url.toString();
        } catch {
          return null;
        }
      }

      function urlFromOnclick(onclick: string | null) {
        if (!onclick) return null;

        const match =
          onclick.match(/window\.open\(\s*['"]([^'"]+)['"]/i) ||
          onclick.match(/OpenWindow\(\s*['"]([^'"]+)['"]/i);

        return absoluteUrl(match?.[1] || null);
      }

      function elementUrl(anchor: HTMLAnchorElement) {
        return urlFromOnclick(anchor.getAttribute("onclick")) ||
          absoluteUrl(anchor.getAttribute("href"));
      }

      function anchorLabel(anchor: HTMLAnchorElement) {
        const image = anchor.querySelector("img");

        return cleanTextInPage(
          anchor.innerText ||
            anchor.textContent ||
            image?.getAttribute("alt") ||
            image?.getAttribute("title") ||
            anchor.getAttribute("title") ||
            ""
        );
      }

      function getDirectCells(row: HTMLTableRowElement) {
        const direct = Array.from(row.querySelectorAll(":scope > td")) as HTMLTableCellElement[];
        return direct.length > 0 ? direct : Array.from(row.cells);
      }

      function extractDateTime(rowText: string) {
        const match =
          rowText.match(
            /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},\s+\d{4}(?:\s+\d{1,2}:\d{2}\s*(?:AM|PM)?)?/i
          ) ||
          rowText.match(/\b\d{1,2}\/\d{1,2}\/\d{4}(?:\s+\d{1,2}:\d{2}\s*(?:AM|PM)?)?/i);

        if (!match) return { dateText: null, timeText: null, dateTimeText: null };

        const dateTimeText = match[0];
        const timeMatch = dateTimeText.match(/\d{1,2}:\d{2}\s*(?:AM|PM)/i);
        const timeText = timeMatch ? timeMatch[0] : null;
        const dateText = timeText ? cleanTextInPage(dateTimeText.replace(timeText, "")) : dateTimeText;

        return { dateText, timeText, dateTimeText };
      }

      function classifyLink(label = "", href = "") {
        const text = cleanTextInPage(label).toLowerCase();
        const url = href.toLowerCase();

        if (
          text.includes("meeting cancellation notice") ||
          text.includes("cancellation notice")
        ) {
          return "Notice of Cancellation";
        }

        if (text.includes("accessible agenda")) return "Accessible Agenda";
        if (text.includes("agenda packet") || text.includes("packet")) return "Agenda Packet";
        if (text === "agenda" || text.includes("agenda")) return "Agenda";
        if (text.includes("accessible minutes")) return "Accessible Minutes";
        if (text.includes("minutes")) return "Minutes";
        if (text.includes("meeting detail") || url.includes("meetingdetail.aspx")) return "Meeting Details";
        if (
          text.includes("media") ||
          text.includes("video") ||
          url.includes("video.aspx") ||
          url.includes("mediaplayer") ||
          url.includes("granicus.com") ||
          url.includes("swagit.com") ||
          url.includes("mode=granicus")
        ) return "Media";
        if (text.includes("audio")) return "Audio";
        if (text.includes("caption") || text.includes("transcript")) return "Captions";
        if (text.includes("calendar") || text.includes("icalendar")) return "Calendar";
        if (url.includes("view.ashx") || url.includes(".pdf") || url.includes("document")) return "Document";

        return "Other";
      }

      function shouldIgnoreLink(label = "", href = "") {
        const text = cleanTextInPage(label).toLowerCase();
        const url = href.toLowerCase();

        return (
          text.includes("login") ||
          text.includes("rss") ||
          text.includes("print") ||
          text.includes("email") ||
          text.includes("home") ||
          text.includes("search") ||
          text.includes("share") ||
          text.includes("subscribe") ||
          text.includes("full calendar") ||
          text.includes("back to") ||
          text.includes("export to icalendar") ||
          text.includes("export to excel") ||
          text.includes("export to pdf") ||
          text.includes("export to word") ||
          text.includes("city home") ||
          text.includes("search files") ||
          text.includes("skip to main content") ||
          text.includes("prior council meeting documents") ||
          text.includes("prior advisory body meeting documents") ||
          text === "meetings" ||
          text === "help" ||
          text === "not available" ||
          text === "home" ||
          url.includes("calendar.aspx?eid=") ||
          url.includes("#") ||
          url.endsWith("#") ||
          url.startsWith("javascript:")
        );
      }

      function acceptedDocumentType(type: string) {
        return [
          "Agenda",
          "Accessible Agenda",
          "Agenda Packet",
          "Minutes",
          "Accessible Minutes",
          "Notice of Cancellation",
          "Media",
          "Audio",
          "Captions",
          "Meeting Details",
          "Calendar",
          "Document"
        ].includes(type);
      }

      function isMeetingCancelled(title = "", rowText = "", documents: Array<{ type: string }> = []) {
        return (
          /\b(cancelled|canceled)\b/i.test(`${title} ${rowText}`) ||
          documents.some((doc) => doc.type === "Notice of Cancellation")
        );
      }

      function findHeadingY(exactText: string) {
        const headings = Array.from(document.querySelectorAll("h1, h2, h3, h4, h5, h6, div, span, td"));
        const matches = headings.filter((el) => {
          const text = cleanTextInPage(((el as HTMLElement).innerText || el.textContent || ""));
          return text.toLowerCase() === exactText.toLowerCase();
        });

        matches.sort((left, right) => left.children.length - right.children.length);
        return matches[0] ? yPos(matches[0]) : null;
      }

      function sectionForY(elementY: number, upcomingY: number | null, pastY: number | null, allY: number | null) {
        const archiveY = allY ?? pastY;

        if (upcomingY !== null && archiveY !== null && elementY > upcomingY && elementY < archiveY) {
          return "Upcoming Meetings";
        }

        if (allY !== null && elementY > allY) return "All Meetings";
        if (pastY !== null && elementY > pastY) return "Past Meetings";
        if (upcomingY !== null && elementY > upcomingY) return "Upcoming Meetings";
        return "Unknown";
      }

      type RowEntry = {
        elementY: number;
        rowText: string;
        meetingDetailsUrl: string | null;
        bodyName: string | null;
        title: string | null;
        location: string | null;
        dateText: string | null;
        timeText: string | null;
        documents: Array<{ type: string; label: string; url: string }>;
      };

      function getOrCreateRow(rowMap: Map<string, RowEntry>, container: Element) {
        const rowText = cleanTextInPage((container as HTMLElement).innerText || "");
        const { dateText } = extractDateTime(rowText);
        if (!rowText || rowText.length > 1600 || !dateText) return null;

        const key = rowText.slice(0, 800);
        if (!rowMap.has(key)) {
          rowMap.set(key, {
            elementY: yPos(container),
            rowText,
            meetingDetailsUrl: null,
            bodyName: null,
            title: null,
            location: null,
            dateText,
            timeText: null,
            documents: []
          });
        }

        return rowMap.get(key) || null;
      }

      function applyTableCellMetadata(entry: RowEntry, row: HTMLTableRowElement) {
        const cells = getDirectCells(row);
        if (cells.length === 0) return;

        const cellTexts = cells.map((cell) => cleanTextInPage(cell.innerText || cell.textContent || ""));
        const detailsIndex = cells.findIndex((cell) =>
          Boolean(cell.querySelector('a[href*="MeetingDetail.aspx"]'))
        );
        const dateIndex = cellTexts.findIndex((text) => /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(text));
        const timeIndex = cellTexts.findIndex((text) => /^\d{1,2}:\d{2}\s*(AM|PM)$/i.test(text));
        const locationCell = detailsIndex > 0 ? cells[detailsIndex - 1] : null;
        const fullLocationText = locationCell
          ? cleanTextInPage(locationCell.innerText || locationCell.textContent || "")
          : "";
        const descriptionElement = locationCell?.querySelector("em,i") || null;
        const description = descriptionElement
          ? cleanTextInPage(
              (descriptionElement as HTMLElement).innerText ||
                descriptionElement.textContent ||
                ""
            )
          : "";
        const location = description
          ? cleanTextInPage(fullLocationText.replace(description, ""))
          : fullLocationText;

        entry.bodyName = entry.bodyName || cellTexts[0] || null;
        entry.title = description || entry.title || entry.bodyName;
        entry.location = location || entry.location;
        entry.dateText = dateIndex >= 0 ? cellTexts[dateIndex] : entry.dateText;
        entry.timeText = timeIndex >= 0 ? cellTexts[timeIndex] : entry.timeText;
      }

      const upcomingY =
        findHeadingY("Upcoming Meetings") ||
        findHeadingY("Current Meetings") ||
        findHeadingY("Current And Upcoming Meetings");
      const pastY = findHeadingY("Past Meetings") || findHeadingY("Archived Meetings");
      const allY = findHeadingY("All Meetings");

      const rowMap = new Map<string, RowEntry>();
      const floatingLinks: Array<{ elementY: number; type: string; label: string; url: string }> =
        [];

      for (const anchor of Array.from(document.querySelectorAll("a[href]"))) {
        const label = anchorLabel(anchor as HTMLAnchorElement);
        const url = elementUrl(anchor as HTMLAnchorElement);
        if (!url || shouldIgnoreLink(label, url)) continue;

        const type = classifyLink(label, url);
        if (!acceptedDocumentType(type)) continue;

        const container =
          anchor.closest("tr") ||
          anchor.closest("li") ||
          anchor.closest("[role='row']") ||
          anchor.closest("div");

        const entry = container ? getOrCreateRow(rowMap, container) : null;
        if (!entry) {
          floatingLinks.push({
            elementY: yPos(anchor),
            type,
            label: label || type,
            url
          });
          continue;
        }

        if (type === "Meeting Details") {
          entry.meetingDetailsUrl = url;
        }

        const row = anchor.closest("tr") as HTMLTableRowElement | null;
        if (row) applyTableCellMetadata(entry, row);

        entry.documents.push({
          type,
          label: label || type,
          url
        });
      }

      for (const container of Array.from(document.querySelectorAll("tr,li,[role='row'],div"))) {
        getOrCreateRow(rowMap, container);
      }

      const rowEntries = Array.from(rowMap.values()).sort((left, right) => left.elementY - right.elementY);

      for (const link of floatingLinks) {
        let bestEntry: RowEntry | null = null;
        let bestDistance = Number.POSITIVE_INFINITY;

        for (const entry of rowEntries) {
          const distance = Math.abs(entry.elementY - link.elementY);
          if (distance <= 180 && distance < bestDistance) {
            bestEntry = entry;
            bestDistance = distance;
          }
        }

        if (!bestEntry) continue;

        if (link.type === "Meeting Details") {
          bestEntry.meetingDetailsUrl = link.url;
        }

        bestEntry.documents.push({
          type: link.type,
          label: link.label,
          url: link.url
        });
      }

      const meetings = [];
      const seenMeetingKeys = new Set<string>();

      for (const entry of rowEntries) {
        if (!entry.meetingDetailsUrl) continue;

        const { dateText: extractedDateText, timeText: extractedTimeText, dateTimeText } = extractDateTime(entry.rowText);
        const dateText = entry.dateText || extractedDateText;
        const timeText = entry.timeText || extractedTimeText;
        const section = sectionForY(entry.elementY, upcomingY, pastY, allY);
        const rowPrefix = dateTimeText ? entry.rowText.split(dateTimeText)[0] : entry.rowText;
        const derivedBodyName = cleanTextInPage(
          rowPrefix
            .replace(/\bMeeting details\b/gi, " ")
            .replace(/\bAgenda\b/gi, " ")
            .replace(/\bAccessible Agenda\b/gi, " ")
            .replace(/\bAgenda Packet\b/gi, " ")
            .replace(/\bAccessible Minutes\b/gi, " ")
            .replace(/\bVideo\b/gi, " ")
            .replace(/\bMedia\b/gi, " ")
            .replace(/\bMinutes\b/gi, " ")
            .replace(/\bDocument\b/gi, " ")
            .replace(/\s+/g, " ")
        );

        let title = entry.rowText;
        if (dateTimeText) title = title.replace(dateTimeText, "");

        for (const doc of entry.documents) {
          if (doc.label) title = title.replace(doc.label, "");
        }

        title = title
          .replace(
            /\b(Notice of Cancellation|Meeting Cancellation Notice|Cancellation Notice|Accessible Agenda|Agenda Packet|Agenda|Accessible Minutes|Minutes|Media|Video|Audio|Captions?|Meeting Details|Calendar|Document)\b/gi,
            " "
          )
          .replace(/Cancelled|Canceled/gi, " ")
          .replace(/\|/g, " ")
          .replace(/\s+/g, " ")
          .trim();

        title = entry.title || title;
        if (!title || title.length > 500) continue;

        const bodyName =
          entry.bodyName ||
          derivedBodyName ||
          (title.includes(" - ") ? title.split(" - ")[0].trim() : title);
        const seenDocKeys = new Set<string>();
        const documents = (entry.documents as Array<{ type: string; label: string; url: string }>).filter(
          (doc: { type: string; label: string; url: string }) => {
            if (doc.type === "Meeting Details" || doc.type === "Calendar" || doc.type === "Other") return false;
            const key = `${doc.type}|${doc.url.toLowerCase()}`;
            if (seenDocKeys.has(key)) return false;
            seenDocKeys.add(key);
            return true;
          }
        );

        const sourceUrl =
          entry.meetingDetailsUrl ||
          documents.find((doc: { type: string; label: string; url: string }) => doc.type === "Agenda")
            ?.url ||
          documents.find(
            (doc: { type: string; label: string; url: string }) => doc.type === "Accessible Agenda"
          )?.url ||
          documents.find(
            (doc: { type: string; label: string; url: string }) => doc.type === "Agenda Packet"
          )?.url ||
          jurisdiction.sourceUrl;

        const key = [
          section,
          dateText || "",
          timeText || "",
          title,
          documents.map((doc: { url: string }) => doc.url).sort().join("|")
        ].join("|");

        if (seenMeetingKeys.has(key)) continue;
        seenMeetingKeys.add(key);

        meetings.push({
          jurisdictionName: jurisdiction.name,
          jurisdictionSlug: jurisdiction.slug,
          platform: jurisdiction.platform,
          source: jurisdiction.sourceUrl,
          section,
          title: bodyName || title || "Untitled meeting",
          bodyName,
          meetingType: bodyName || title || "Meeting type not listed",
          dateText,
          timeText,
          location: entry.location || null,
          rowText: entry.rowText,
          status: isMeetingCancelled(title, entry.rowText, documents)
            ? "Cancelled"
            : section === "Past Meetings"
              ? "Past"
              : "Upcoming",
          sourceUrl,
          meetingDetailsUrl: entry.meetingDetailsUrl,
          hasHtmlAgenda: documents.some((doc: { type: string }) => doc.type === "Accessible Agenda"),
          hasPdf: documents.some((doc: { type: string }) =>
            ["Agenda", "Accessible Agenda", "Agenda Packet", "Document", "Minutes", "Accessible Minutes"].includes(doc.type)
          ),
          documents
        });
      }

      return meetings;
    },
    {
      jurisdiction: {
        name: jurisdiction.name,
        slug: jurisdiction.slug,
        sourceUrl: jurisdiction.sourceUrl,
        platform: jurisdiction.platform
      }
    }

  )) as LegistarMeeting[];

  return mergeLegistarMeetings(rawMeetings)
    .map(inferLegistarMeetingStatus)
    .map((meeting) => ({
      ...meeting,
      externalId: makeLegistarMeetingExternalId(
        jurisdiction.slug,
        meeting.meetingDetailsUrl,
        [meeting.dateText, meeting.timeText, meeting.bodyName || meeting.title]
          .filter(Boolean)
          .join(" ")
      )
    }));
}

function formatLegistarApiDate(value: string) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return value;
  return `${Number(match[2])}/${Number(match[3])}/${match[1]}`;
}

/**
 * Statuses where Legistar has answered and refused, so retrying only repeats
 * the refusal. Since 2026-12-06 Legistar's edge returns 403 Access Denied to
 * this scraper; four attempts spread over 40 seconds changed nothing.
 */
const NON_RETRYABLE_LEGISTAR_API_STATUSES = new Set([401, 403, 404]);

export class LegistarApiHttpError extends Error {
  constructor(readonly status: number, url: string) {
    super(
      status === 401 || status === 403
        ? `Legistar API ${status} (access denied) for ${url}`
        : `Legistar API ${status} for ${url}`
    );
    this.name = "LegistarApiHttpError";
  }
}

export async function fetchLegistarApiJson<T>(url: string, options: {
  fetchImpl?: typeof fetch;
  log?: (message: string) => void;
  retryDelayMs?: number;
} = {}): Promise<T> {
  return retryInitialNavigation(async () => {
    await waitForSite(url);
    const response = await (options.fetchImpl || fetch)(url, {
      // The edge rejects our former custom scraper user-agent; use native HTTP defaults.
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(30_000)
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new LegistarApiHttpError(response.status, url);
    }
    try {
      return (await response.json()) as T;
    } catch (error) {
      throw new Error(`Legistar API returned invalid JSON for ${url}`, { cause: error });
    }
  }, {
    label: "Legistar API",
    log: options.log,
    retryDelayMs: options.retryDelayMs,
    shouldRetry: (error) =>
      !(error instanceof LegistarApiHttpError && NON_RETRYABLE_LEGISTAR_API_STATUSES.has(error.status))
  });
}

function legistarApiItemSourceUrl(
  client: string,
  item: LegistarApiEventItem,
  meetingDetailsUrl: string
) {
  if (item.EventItemMatterId && item.EventItemMatterGuid) {
    const url = new URL(`https://${client}.legistar.com/LegislationDetail.aspx`);
    url.searchParams.set("ID", String(item.EventItemMatterId));
    url.searchParams.set("GUID", item.EventItemMatterGuid);
    return url.toString();
  }
  return `${meetingDetailsUrl}#event-item-${item.EventItemId}`;
}

async function downloadLegistarApiDocuments(
  meetings: PrimeGovMeeting[],
  options: Pick<ScrapeLegistarOptions, "documentOutputDir" | "monthsBack" | "shouldStop" | "log">
) {
  const docsDir = options.documentOutputDir || path.join(process.cwd(), "scraped-primegov");
  const log = options.log || (() => undefined);
  const budget = createStreamDownloadBudget();
  await fs.mkdir(docsDir, { recursive: true });

  const queue = meetings
    .flatMap((meeting) =>
      selectLegistarDocumentsForDownload(meeting, options.monthsBack).map((doc) => ({
        meeting,
        doc
      }))
    )
    .sort(
      (left, right) =>
        legistarDocumentDownloadPriority(left.doc) - legistarDocumentDownloadPriority(right.doc)
    );

  for (const { meeting, doc } of queue) {
    if (options.shouldStop?.()) {
      log("Stopping Legistar API document downloads because the pipeline deadline is near.");
      return;
    }

    const filename = buildLegistarDocumentFilename(meeting, doc.type, doc.url);
    try {
      const targetPath = path.join(docsDir, filename);
      const streamed = await downloadOfficialDocumentWithRetries(
        null,
        doc.url,
        targetPath,
        { shouldStop: options.shouldStop },
        {
          headers: {
            Referer: meeting.meetingDetailsUrl || meeting.sourceUrl || doc.url
          },
          budget,
          shouldStop: options.shouldStop
        },
        log
      );
      try {
        if (streamed.prefix.subarray(0, 5).toString() !== "%PDF-") {
          doc.localPath = null;
          doc.bytes = streamed.bytes;
          doc.downloadError = "Downloaded file was not a PDF document.";
          log(`Unsupported Legistar API document response: ${doc.url}`);
          continue;
        }

        const filePath = path.join(docsDir, `${filename}.pdf`);
        await streamed.commit(filePath);
        doc.localPath = filePath;
        doc.bytes = streamed.bytes;
        doc.downloadError = null;
        log(`Downloaded: ${filePath}`);
      } finally {
        await streamed.cleanup();
      }
    } catch (error) {
      doc.localPath = null;
      doc.downloadError = error instanceof Error ? error.message : "Unknown download error";
      log(`Download error for ${doc.url}: ${doc.downloadError}`);
    }
  }
}

export async function scrapeLegistarApiMeetings(
  options: ScrapeLegistarOptions
): Promise<ScrapePortalResult> {
  const jurisdiction = options.jurisdiction;
  const client = jurisdiction.legistarClient;
  if (!client) throw new Error(`${jurisdiction.name} has no Legistar API client configured.`);
  const log = options.log || (() => undefined);
  const window = getMeetingWindow(options);
  const start = new Date(window.start).toISOString().slice(0, 10);
  const end = new Date(window.end).toISOString().slice(0, 10);
  const filter = [
    `EventDate ge datetime'${start}T00:00:00'`,
    `EventDate lt datetime'${end}T00:00:00'`
  ];
  // The county's Board of Supervisors is body 1. Goleta uses different body
  // IDs, so include its council and commissions rather than filtering them out.
  if (jurisdiction.slug === "santa-barbara-county") filter.push("EventBodyId eq 1");
  const eventsUrl = new URL(`https://webapi.legistar.com/v1/${client}/events`);
  eventsUrl.searchParams.set("$filter", filter.join(" and "));
  eventsUrl.searchParams.set("$orderby", "EventDate desc");
  eventsUrl.searchParams.set("$top", "1000");

  log(`Fetching ${jurisdiction.name} meetings from the official Legistar API.`);
  let events = await fetchLegistarApiJson<LegistarApiEvent[]>(eventsUrl.toString(), { log });
  if (jurisdiction.slug === "goleta") {
    // The Spanish council agenda is a translation of the same city meeting.
    events = events.filter((event) => !/^Agenda del Concejo Municipal$/i.test(event.EventBodyName.trim()));
  }
  if (typeof options.limit === "number" && options.limit > 0) {
    events = events.slice(0, options.limit);
  }

  const now = Date.now();
  const meetings = await mapLimit(events, 4, async (event): Promise<LegistarMeeting> => {
    const itemsUrl = new URL(
      `https://webapi.legistar.com/v1/${client}/events/${event.EventId}/eventitems`
    );
    itemsUrl.searchParams.set("$top", "1000");
    const apiItems = await fetchLegistarApiJson<LegistarApiEventItem[]>(itemsUrl.toString(), { log });
    // The scaffolding vocabulary is drawn from Santa Barbara's agenda template, so
    // it stays scoped to that jurisdiction rather than applying to any future
    // Legistar API client that happens to reuse one of these headings for content.
    const isScaffolding = (item: LegistarApiEventItem) =>
      jurisdiction.slug === "santa-barbara-county" && isSantaBarbaraAgendaScaffolding(item);
    const contentItems = apiItems.filter(
      (item) => !isLegistarLayoutMarker(item) && !isScaffolding(item)
    );
    const discardedCount = apiItems.length - contentItems.length;
    if (discardedCount > 0) {
      log(
        `Discarded ${discardedCount} layout-marker and agenda-scaffolding row(s) from Legistar event ${event.EventId}.`
      );
    }
    const meetingDetailsUrl =
      event.EventInSiteURL ||
      `https://${client}.legistar.com/MeetingDetail.aspx?LEGID=${event.EventId}`;
    const items: LegistarItem[] = contentItems.map((item) => {
      const sourceUrl = legistarApiItemSourceUrl(client, item, meetingDetailsUrl);
      return {
        externalId: `legistar-event-item-${item.EventItemId}`,
        fileNumber: item.EventItemMatterFile,
        agendaNumber: item.EventItemAgendaNumber,
        itemType: item.EventItemMatterType,
        title: item.EventItemTitle,
        action: item.EventItemActionName,
        result: item.EventItemPassedFlagName,
        sourceUrl,
        rowText: cleanText(
          [
            item.EventItemAgendaNumber,
            item.EventItemMatterFile,
            item.EventItemTitle,
            item.EventItemActionName,
            item.EventItemActionText,
            item.EventItemPassedFlagName
          ]
            .filter(Boolean)
            .join(" | ")
        )
      };
    });
    const dateText = formatLegistarApiDate(event.EventDate);
    const meetingIso = parseMeetingDate([dateText, event.EventTime].filter(Boolean).join(" "));
    const cancelled = /\b(no meeting|cancelled|canceled)\b/i.test(event.EventComment || "");
    const isPast = Boolean(meetingIso && new Date(meetingIso).getTime() < now);
    const documents: LegistarDocument[] = [];
    if (event.EventAgendaFile) {
      documents.push({ type: "Agenda", label: "Agenda", url: event.EventAgendaFile });
    }
    if (event.EventMinutesFile) {
      documents.push({ type: "Minutes", label: "Minutes", url: event.EventMinutesFile });
    }
    const bodyName = cleanText(event.EventBodyName || "Board of Supervisors");
    const meeting: LegistarMeeting = {
      externalId: `${jurisdiction.slug}:legistar-event:${event.EventId}`,
      jurisdictionName: jurisdiction.name,
      jurisdictionSlug: jurisdiction.slug,
      platform: jurisdiction.platform,
      section: isPast ? "Past Meetings" : "Upcoming Meetings",
      title: bodyName,
      bodyName,
      meetingType: bodyName,
      dateText,
      timeText: event.EventTime,
      location: event.EventLocation,
      rowText: cleanText(
        [bodyName, dateText, event.EventTime, event.EventLocation, event.EventComment].filter(Boolean).join(" | ")
      ),
      status: cancelled ? "Cancelled" : isPast ? "Past" : "Upcoming",
      source: jurisdiction.sourceUrl,
      sourceUrl: meetingDetailsUrl,
      meetingDetailsUrl,
      hasHtmlAgenda: false,
      hasPdf: documents.length > 0,
      documents,
      items,
      agendaItemInventoryComplete: items.length > 0,
      detailText: cleanText(
        [
          event.EventComment,
          event.EventAgendaStatusName ? `Agenda status: ${event.EventAgendaStatusName}` : null,
          event.EventMinutesStatusName ? `Minutes status: ${event.EventMinutesStatusName}` : null,
          formatLegistarItems(items)
        ]
          .filter(Boolean)
          .join("\n\n")
      )
    };
    return meeting;
  });

  applyJurisdictionMetadata(meetings, jurisdiction);
  if (options.downloadDocuments) {
    log("Downloading Legistar API agenda and minutes documents.");
    await downloadLegistarApiDocuments(meetings, options);
  }

  const upcomingCount = countByStatus(meetings, "Upcoming");
  const pastCount = countByStatus(meetings, "Past");
  const cancelledCount = countByStatus(meetings, "Cancelled");
  log(
    `Legistar API returned ${meetings.length} meetings and ${meetings.reduce((sum, meeting) => sum + (meeting.items?.length || 0), 0)} agenda items.`
  );
  return {
    source: jurisdiction.sourceUrl,
    scrapedAt: new Date().toISOString(),
    totalMeetingCount: meetings.length,
    currentAndUpcomingCount: upcomingCount,
    archivedCount: pastCount + cancelledCount,
    meetings
  };
}

export type LegistarCalendarPeriod = "This Year" | "Last Year" | "Next Month";

/**
 * Periods the calendar must also show to cover the meeting window. Portals open
 * on "This Month" or "This Year", and neither includes a January meeting in
 * December. Earlier months are only read by the deep weekly refresh.
 */
export function additionalLegistarPeriods(
  currentView: string | null,
  options: { monthsBack?: number; monthsForward?: number; allVisible?: boolean },
  now = new Date()
): LegistarCalendarPeriod[] {
  if (options.allVisible) return [];
  const { month } = yearMonthInCivicTime(now);
  const monthsBack = options.monthsBack ?? 1;
  const showsYear = currentView === "This Year";
  const showsAll = currentView === "All Years";
  const periods: LegistarCalendarPeriod[] = [];
  if (monthsBack > 1 && month - monthsBack < 1 && !showsAll) periods.push("Last Year");
  if ((options.monthsForward ?? 1) > 0 && !showsAll && !(showsYear && month < 12)) {
    periods.push("Next Month");
  }
  return periods;
}

/** Whether a month/day/year date belongs to the period the calendar should show. */
export function legistarDateIsInPeriod(
  dateText: string,
  period: LegistarCalendarPeriod,
  now = new Date()
) {
  const match = dateText.match(/^(\d{1,2})\/\d{1,2}\/(\d{4})$/);
  if (!match) return false;
  const current = yearMonthInCivicTime(now);
  const month = Number(match[1]);
  const year = Number(match[2]);
  if (period === "This Year") return year === current.year;
  if (period === "Last Year") return year === current.year - 1;
  return year * 12 + month === current.year * 12 + current.month + 1;
}

const LEGISTAR_CALENDAR_PREFIX = "#ctl00_ContentPlaceHolder1_";

async function currentLegistarCalendarView(page: Page) {
  const input = page.locator(`${LEGISTAR_CALENDAR_PREFIX}lstYears_Input`);
  return (await input.count()) ? (await input.inputValue()).trim() : null;
}

async function legistarCalendarGridDates(page: Page) {
  const text = await page.locator(`${LEGISTAR_CALENDAR_PREFIX}gridCalendar`).innerText();
  return text.match(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/g) || [];
}

/**
 * Switch the calendar to a period. The menu can already read "Next Month" while
 * the grid still lists this month, so this returns true only once the listed
 * dates match. A failure costs that period, never the meetings already read.
 */
export async function showLegistarCalendarPeriod(
  page: Page,
  period: LegistarCalendarPeriod,
  log: (message: string) => void
) {
  try {
    const arrow = page.locator(`${LEGISTAR_CALENDAR_PREFIX}lstYears_Arrow`);
    if (!(await arrow.count())) throw new Error("the period menu is missing");
    await waitForSite(page.url());
    await arrow.click();
    await page.locator(`${LEGISTAR_CALENDAR_PREFIX}lstYears_DropDown li`, {
      hasText: new RegExp(`^${period}$`)
    }).click({ timeout: 10_000 });
    const search = page.locator(`${LEGISTAR_CALENDAR_PREFIX}btnSearch`);
    if (await search.count()) {
      await waitForSite(page.url());
      await search.click();
    }
    await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => undefined);

    for (let attempt = 0; attempt < 15; attempt += 1) {
      await page.waitForTimeout(1000);
      const dates = await legistarCalendarGridDates(page).catch(() => null);
      if (
        dates?.every((date) => legistarDateIsInPeriod(date, period)) &&
        (await currentLegistarCalendarView(page)) === period
      ) {
        log(`Legistar calendar now shows ${period}.`);
        return true;
      }
    }
    throw new Error("the listed meetings did not change");
  } catch (error) {
    log(`Could not show ${period} in the Legistar calendar: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

export async function scrapeLegistarMeetings(
  options: ScrapeLegistarOptions
): Promise<ScrapePortalResult> {
  if (options.jurisdiction.legistarClient) {
    return scrapeLegistarApiMeetings(options);
  }
  const log = options.log || (() => undefined);
  const jurisdiction = options.jurisdiction;
  const portalUrl = options.portalUrl || jurisdiction.legistarUrl || jurisdiction.sourceUrl || DEFAULT_LEGISTAR_URL;

  const browser = await chromium.launch({
    headless: !options.headful
  });

  const context = await browser.newContext({
    viewport: {
      width: 1600,
      height: 1200
    }
  });

  await installLegistarHttpTransport(context, { log });

  const page = await context.newPage();

  try {
    log("Opening Legistar portal...");
    await waitForLegistarPortal(page, portalUrl, log);

    let calendarView = await currentLegistarCalendarView(page);
    const deepRefresh = (options.monthsBack ?? 1) > 1 || Boolean(options.allVisible);
    if (deepRefresh && await showLegistarCalendarPeriod(page, "This Year", log)) {
      calendarView = "This Year";
    }

    log("Scraping Legistar meeting rows...");
    let meetings = await extractVisibleLegistarMeetings(page, jurisdiction);

    for (const period of additionalLegistarPeriods(calendarView, options)) {
      if (options.shouldStop?.()) break;
      if (!await showLegistarCalendarPeriod(page, period, log)) continue;
      const found = await extractVisibleLegistarMeetings(page, jurisdiction);
      const known = new Set(meetings.map((meeting) => meeting.externalId));
      const added = found.filter((meeting) => !known.has(meeting.externalId));
      meetings = [...meetings, ...added];
      log(`Legistar ${period} view added ${added.length} meeting(s).`);
    }

    if (!options.allVisible) {
      meetings = filterMeetingsToWindow(meetings, options) as LegistarMeeting[];
      log(
        `Legistar meetings in configured window (${options.monthsBack ?? 1} month(s) back, ${options.monthsForward ?? 1} month(s) forward): ${meetings.length}.`
      );
    }

    if (typeof options.limit === "number" && options.limit > 0) {
      meetings = meetings.slice(0, options.limit);
    }

    applyJurisdictionMetadata(meetings, jurisdiction);

    const upcomingCount = countByStatus(meetings, "Upcoming");
    const pastCount = countByStatus(meetings, "Past");
    const cancelledCount = countByStatus(meetings, "Cancelled");

    log(`Found ${upcomingCount} upcoming Legistar meetings.`);
    log(`Found ${pastCount} past Legistar meetings.`);
    log(`Found ${cancelledCount} cancelled Legistar meetings.`);

    if (options.enrichDetails ?? true) {
      log("Enriching Legistar meeting detail pages where available...");
      meetings = await mapLimit(meetings as LegistarMeeting[], 4, async (meeting) => {
        if (options.shouldStop?.()) {
          log("Stopping Legistar meeting detail enrichment early because the pipeline deadline is near.");
          return meeting;
        }

        await scrapeLegistarDetails(context, meeting, log);
        return meeting;
      });
    }

    if (shouldEnrichLegistarAgendaAttachments(options)) {
      log("Enriching Legistar legislation detail pages where available...");
      meetings = await mapLimit(meetings as LegistarMeeting[], 2, async (meeting) => {
        if (options.shouldStop?.()) {
          log("Stopping Legistar legislation detail enrichment early because the pipeline deadline is near.");
          return meeting;
        }
        if (!shouldEnrichLegistarMeetingAttachments(meeting, options)) {
          return meeting;
        }

        const items = meeting.items || [];
        const limit = options.maxItemsPerMeeting ?? items.length;
        const limitedItems = items.slice(0, limit);
        const enrichedItems = await mapLimit(limitedItems, 3, (item) =>
          enrichLegislationItem(context, item)
        );

        meeting.items = [...enrichedItems, ...items.slice(limit)];
        mergeDiscoveredAgendaItemAttachments(
          meeting,
          enrichedItems.map((item) => ({
            agendaNumber: item.agendaNumber,
            title: item.title,
            rowText: item.rowText,
            sourceUrl: item.sourceUrl,
            attachments: (item.attachments || []).map((attachment) => ({
              label: attachment.label,
              url: attachment.url,
              type: attachment.type
            }))
          }))
        );
        if (enrichedItems.length > 0) {
          meeting.detailText = cleanText(
            [
              meeting.detailText,
              "Enriched Legislation Details:",
              formatLegistarItems(enrichedItems)
            ]
              .filter(Boolean)
              .join("\n\n")
          );
        }

        return meeting;
      });
    }

    if (options.downloadDocuments) {
      log("Downloading Legistar documents where available...");
      if ((options.monthsBack ?? 1) > 1) {
        log("Deep Legistar refresh: keeping packets when they are the only agenda; skipping optional packets and item attachments.");
      }
      await downloadLegistarDocuments(context, meetings, {
        log,
        outputDir: options.documentOutputDir,
        shouldStop: options.shouldStop,
        monthsBack: options.monthsBack
      });
    }

    return {
      source: portalUrl,
      scrapedAt: new Date().toISOString(),
      totalMeetingCount: meetings.length,
      currentAndUpcomingCount: upcomingCount,
      archivedCount: pastCount + cancelledCount,
      meetings
    };
  } finally {
    await browser.close();
  }
}
