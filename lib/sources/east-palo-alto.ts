import crypto from "node:crypto";
import { chromium, type Page } from "playwright";
import type { JurisdictionConfig } from "@/lib/config/jurisdictions";
import type { DocumentType, MeetingStatus, PrimeGovDocument, PrimeGovMeeting, ScrapePortalResult } from "@/lib/types";
import type { ScrapePortalOptions } from "@/lib/scraper/primegov";
import { cleanText, slugify } from "@/lib/utils/slug";
import { civicCalendarDay, parseMeetingDate } from "@/lib/utils/date";
import { filterMeetingsToWindow } from "@/lib/utils/meetingWindow";
import {
  mergeDiscoveredAgendaItemAttachments,
  type DiscoveredAgendaItemAttachments
} from "@/lib/scraper/itemAttachments";
import { waitForSite } from "@/lib/scraper/siteDelay";

export type EastPaloAltoExtractedLink = { label: string; url: string; column: string };
export type EastPaloAltoExtractedRow = {
  bodyName: string;
  dateTimeText: string;
  rowText: string;
  links: EastPaloAltoExtractedLink[];
};

export type ScrapeEastPaloAltoOptions = ScrapePortalOptions & {
  jurisdiction: JurisdictionConfig;
  limit?: number;
  body?: string;
  monthsBack?: number;
  monthsForward?: number;
  allVisible?: boolean;
};

function normalized(value = "") {
  return cleanText(value).toLowerCase();
}

export function eastPaloAltoViewerPdfUrl(value: string): string | null {
  try {
    const viewer = new URL(value);
    if (viewer.protocol !== "https:" || viewer.hostname !== "docs.google.com" || viewer.pathname !== "/gview") return null;
    const pdf = new URL(viewer.searchParams.get("url") || "");
    if (pdf.protocol !== "https:" ||
      !["granicus_production_attachments.s3.amazonaws.com", "d3n9y02raazwpg.cloudfront.net"].includes(pdf.hostname) ||
      !/^\/cityofepa\/.+\.pdf$/i.test(pdf.pathname)) return null;
    return pdf.toString();
  } catch {
    return null;
  }
}

export function createEastPaloAltoDocumentFetch(fetchImpl: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const response = await fetchImpl(input, init);
    const source = new URL(input instanceof Request ? input.url : String(input));
    const location = response.headers.get("location");
    if (source.protocol !== "https:" || source.hostname !== "cityofepa.granicus.com" ||
      source.pathname !== "/AgendaViewer.php" || ![301, 302, 303, 307, 308].includes(response.status) || !location) return response;
    const viewer = new URL(location, source);
    if (viewer.hostname !== "docs.google.com" || viewer.pathname !== "/gview") return response;
    await response.body?.cancel();
    const pdf = eastPaloAltoViewerPdfUrl(viewer.toString());
    if (!pdf) throw new Error("East Palo Alto agenda viewer did not identify an official city PDF.");
    // Granicus redirects agendas to Google's viewer. Download the exact
    // official PDF it embeds, rather than storing the viewer's loading screen.
    const headers = new Headers(response.headers);
    headers.set("location", pdf);
    headers.delete("content-length");
    return new Response(null, { status: response.status, headers });
  };
}

export function classifyEastPaloAltoLink(
  label = "",
  columnName = "",
  contextText = "",
  url = ""
): DocumentType {
  const text = normalized(`${label} ${columnName}`);
  const context = normalized(contextText);
  const column = normalized(columnName);
  const href = url.toLowerCase();
  if (/cancellation|cancelled|canceled/.test(`${text} ${context}`)) return "Notice of Cancellation";
  if (column.includes("agenda packet") || text.includes("agenda packet")) return "Agenda Packet";
  if (column === "agenda" || column === "agendas" || normalized(label) === "agenda") return "Agenda";
  if (text.includes("minutes")) return "Minutes";
  if (/video|youtube\.com|youtu\.be|granicus|iqm2|swagit/.test(`${text} ${href}`)) return "Video";
  if (text.includes("zoom") || href.includes("zoom.us")) return "Zoom";
  if (text.includes("public comment")) return "Public Comment";
  if (text.includes("staff report")) return "Staff Report";
  if (text.includes("attachment")) return "Attachment";
  if (column.includes("event link") || column === "view" || normalized(label).includes("view details")) {
    return "Meeting Details";
  }
  if (href.includes(".pdf") || text.includes("document")) return "Document";
  return "Other";
}

/**
 * Granicus puts each column's label inside its cells ("Name, City Council"). The
 * name is part of the meeting's id, so the label also stored meetings twice.
 */
export function bodyNameWithoutColumnLabel(value: string) {
  return cleanText(value).replace(/^Name,\s*/i, "");
}

function splitDateTime(value: string) {
  const cleaned = cleanText(value);
  const time = cleaned.match(/\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\b/i)?.[0] || null;
  const date = cleaned
    .replace(/^\s*(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s*/i, "")
    .match(/(?:[A-Za-z]{3,9}\.?\s+\d{1,2},\s*\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4})/)?.[0] || null;
  return { dateText: date, timeText: time };
}

function isVideo(type: DocumentType) {
  return type === "Video";
}

function statusFor(row: EastPaloAltoExtractedRow, iso: string | null): MeetingStatus {
  if (/\b(cancelled|canceled|cancellation)\b/i.test(row.rowText)) return "Cancelled";
  if (!iso) return "Unknown";
  return new Date(iso).getTime() >= Date.now() ? "Upcoming" : "Past";
}

function datedDocumentKey(url: string) {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(url).pathname);
  } catch {
    return null;
  }
  const match = pathname.match(/(?:^|\D)(\d{1,2})[._-](\d{1,2})[._-](\d{2,4})(?:\D|$)/);
  if (!match) return null;
  return civicCalendarDay(`${match[1]}/${match[2]}/${match[3]}`);
}

function discardCrossDateDocumentLeakage(meetings: PrimeGovMeeting[]) {
  const occurrences = new Map<string, PrimeGovMeeting[]>();
  for (const meeting of meetings) {
    for (const document of meeting.documents) {
      if (!/^(?:Agenda|Agenda Packet|Minutes)$/.test(document.type)) continue;
      const existing = occurrences.get(document.url) || [];
      existing.push(meeting);
      occurrences.set(document.url, existing);
    }
  }

  for (const [url, linkedMeetings] of occurrences) {
    if (new Set(linkedMeetings.map((meeting) => meeting.dateText)).size < 2) continue;
    const documentDate = datedDocumentKey(url);
    if (!documentDate) continue;
    for (const meeting of linkedMeetings) {
      if (civicCalendarDay(meeting.dateText) === documentDate) continue;
      meeting.documents = meeting.documents.filter((document) => document.url !== url);
      meeting.extractionNotes = [
        ...(meeting.extractionNotes || []),
        `Ignored a reused document URL dated ${documentDate}; it belongs to a different meeting date.`
      ];
      const primary = meeting.documents.find((document) => document.type === "Agenda") ||
        meeting.documents.find((document) => document.type === "Agenda Packet") ||
        meeting.documents.find((document) => document.type === "Meeting Details");
      meeting.sourceUrl = primary?.url || meeting.sectionUrl || meeting.source;
      meeting.hasPdf = meeting.documents.some((document) =>
        !isVideo(document.type) && /agenda|minutes|document|attachment/i.test(document.type)
      );
    }
  }
}

const COUNCIL_MINUTES_HEADER =
  /EAST PALO ALTO\s+CITY COUNCIL\s+(?:REGULAR|SPECIAL)\s+MEETING\s+MINUTES\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s+([A-Z][a-z]+\s+\d{1,2},\s+20\d{2})(?:,\s*(\d{1,2}:\d{2}\s*[AP]\.?\s*M\.?))?/gi;
const MINUTES_ADJOURNMENT = /\badjourned the meeting at\s+\d{1,2}:\d{2}\s*[AP]\.?\s*M\.?/i;
const NEXT_PACKET_SECTION = /\bCITY COUNCIL\s+STAFF REPORT\b|\bCONSENT ITEM\s+\d/i;
const MAX_MINUTES_SECTION_CHARACTERS = 80_000;

function minutesOfDay(value?: string | null) {
  const match = String(value || "").match(/\b(\d{1,2}):(\d{2})\s*([ap])\.?\s*m\b/i);
  if (!match) return null;
  return ((Number(match[1]) % 12) + (match[3].toLowerCase() === "p" ? 12 : 0)) * 60 + Number(match[2]);
}

function isCityCouncilMeeting(meeting: PrimeGovMeeting) {
  return /\bcity council\b/i.test(`${meeting.bodyName || ""} ${meeting.title || ""}`);
}

/**
 * East Palo Alto does not post standalone minutes; Granicus "Minutes" links
 * open the agenda outline. The clerk instead attaches each meeting's minutes to
 * a later meeting's agenda packet for adoption ("Adopt the August 10, 2026, and
 * September 1, 2026 City Council Meeting Minutes"). Cut each minutes section
 * out of packets whose meeting has already happened, and attach it to the one
 * City Council meeting it records, identified by the date and start time
 * printed in the minutes header.
 */
export function attachCouncilMinutesFromAgendaPackets(
  meetings: PrimeGovMeeting[],
  log: (message: string) => void = () => undefined
) {
  const packets = meetings
    .filter((meeting) => meeting.status === "Past")
    .flatMap((meeting) =>
      meeting.documents
        .filter((document) => document.type === "Agenda Packet" && document.extractedText)
        .map((document) => ({ meeting, document }))
    )
    // Revised packets repeat the same minutes; pick one deterministically.
    .sort((left, right) => left.document.url.localeCompare(right.document.url));
  const attachedKeys = new Set<string>();
  let attached = 0;

  for (const { meeting: packetMeeting, document: packet } of packets) {
    const text = packet.extractedText || "";
    const headers = [...text.matchAll(COUNCIL_MINUTES_HEADER)];
    for (const [index, header] of headers.entries()) {
      const minutesDay = civicCalendarDay(header[1]);
      if (!minutesDay || header.index === undefined) continue;
      const minutesTime = minutesOfDay(header[2]);
      const key = `${minutesDay}|${minutesTime ?? ""}`;
      if (attachedKeys.has(key)) continue;

      let candidates = meetings.filter((meeting) =>
        meeting !== packetMeeting &&
        isCityCouncilMeeting(meeting) &&
        civicCalendarDay(meeting.dateText) === minutesDay
      );
      if (candidates.length > 1 && minutesTime !== null) {
        candidates = candidates.filter((meeting) => minutesOfDay(meeting.timeText) === minutesTime);
      }
      // The same meeting can be listed twice (Granicus and the /meetings page);
      // agenda cards hang off the copy that carries the agenda documents.
      if (candidates.length > 1) {
        const withAgenda = candidates.filter((meeting) =>
          meeting.documents.some((document) => /^(?:Agenda|Agenda Packet)$/.test(document.type))
        );
        if (withAgenda.length > 0) candidates = withAgenda;
      }
      if (candidates.length !== 1) {
        if (candidates.length > 1) {
          log(`East Palo Alto minutes for ${header[1]} matched ${candidates.length} City Council meetings; not attached.`);
        }
        continue;
      }
      const target = candidates[0];
      if (target.documents.some((document) => document.type === "Minutes" && document.extractedText)) {
        attachedKeys.add(key);
        continue;
      }

      const start = header.index;
      const nextHeader = headers[index + 1]?.index ?? text.length;
      let section = text.slice(start, Math.min(nextHeader, start + MAX_MINUTES_SECTION_CHARACTERS));
      const afterHeader = section.slice(header[0].length);
      const adjournment = afterHeader.match(MINUTES_ADJOURNMENT);
      const nextSection = afterHeader.search(NEXT_PACKET_SECTION);
      const end = adjournment?.index !== undefined
        ? adjournment.index + adjournment[0].length
        : nextSection >= 0 ? nextSection : afterHeader.length;
      // Keep line breaks: the minutes parser reads numbered items line by line.
      section = section.slice(0, header[0].length + end).trim();

      target.documents.push({
        type: "Minutes",
        // The date in the label must be the minutes' own date: outcome matching
        // drops minutes whose label names a different meeting day.
        label: `Minutes of ${header[1]} (in the ${packetMeeting.dateText} agenda packet)`,
        url: `${packet.url}#minutes-${minutesDay}${minutesTime !== null ? `-${minutesTime}` : ""}`,
        extractedText: section,
        extractionCharacterCount: section.length,
        isScanned: false
      });
      target.hasPdf = true;
      attachedKeys.add(key);
      attached += 1;
    }
  }
  return attached;
}

const MONTH_ABBREVIATIONS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Granicus writes "Sep 1, 2026" / "06:00 PM" and the /meetings page writes
 * "09/01/2026" / "6:00pm". The meeting id is built from these strings, so one
 * meeting seen through both pages became two records. Normalize to the
 * Granicus form, which leaves every Granicus-built id unchanged.
 */
export function canonicalEastPaloAltoDateTime(dateText: string, timeText: string | null) {
  const day = civicCalendarDay(dateText)?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const time = timeText?.match(/^\s*(\d{1,2}):(\d{2})\s*([ap])\.?\s*m\.?\s*$/i);
  return {
    dateText: day ? `${MONTH_ABBREVIATIONS[Number(day[2]) - 1]} ${Number(day[3])}, ${day[1]}` : dateText,
    timeText: time ? `${time[1].padStart(2, "0")}:${time[2]} ${time[3].toUpperCase()}M` : timeText
  };
}

export function eastPaloAltoMeetingExternalId(bodyName: string, dateText: string, timeText: string | null) {
  const identity = `${bodyName}|${dateText}|${timeText || ""}`;
  const hash = crypto.createHash("sha256").update(identity).digest("hex").slice(0, 10);
  return `east-palo-alto-official-site-${slugify(bodyName)}-${slugify(dateText)}-${slugify(timeText || "no-time")}-${hash}`;
}

export function normalizeEastPaloAltoRows(
  rows: EastPaloAltoExtractedRow[],
  jurisdiction: JurisdictionConfig
): PrimeGovMeeting[] {
  const meetings: PrimeGovMeeting[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const bodyName = bodyNameWithoutColumnLabel(row.bodyName);
    const split = splitDateTime(row.dateTimeText);
    if (!bodyName || !split.dateText) continue;
    const { dateText, timeText } = canonicalEastPaloAltoDateTime(split.dateText, split.timeText);
    const iso = parseMeetingDate(`${dateText}${timeText ? ` ${timeText}` : ""}`);
    const documents: PrimeGovDocument[] = [];
    const docKeys = new Set<string>();
    for (const link of row.links) {
      const type = classifyEastPaloAltoLink(link.label, link.column, row.rowText, link.url);
      const key = `${type}|${link.url}`;
      if (docKeys.has(key)) continue;
      docKeys.add(key);
      documents.push({ type, label: link.label || type, url: link.url });
    }
    const details = documents.find((doc) => doc.type === "Meeting Details");
    // Committee landing-page links are reused across many dates, so they are
    // supporting documents, not meeting identities.
    const identity = `${bodyName}|${dateText}|${timeText || ""}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const status = statusFor(row, iso);
    const primary = documents.find((doc) => doc.type === "Agenda") ||
      documents.find((doc) => doc.type === "Agenda Packet") || details;
    meetings.push({
      externalId: eastPaloAltoMeetingExternalId(bodyName, dateText, timeText),
      jurisdictionName: jurisdiction.name,
      jurisdictionSlug: jurisdiction.slug,
      platform: jurisdiction.platform,
      source: jurisdiction.sourceUrl,
      section: status === "Past" ? "Past Meetings" : "Upcoming Meetings",
      title: bodyName,
      bodyName,
      meetingType: bodyName,
      dateText,
      timeText,
      location: null,
      rowText: row.rowText,
      status,
      sourceUrl: primary?.url || jurisdiction.sourceUrl,
      sectionUrl: jurisdiction.sourceUrl,
      meetingDetailsUrl: details?.url || null,
      hasHtmlAgenda: false,
      hasPdf: documents.some((doc) => !isVideo(doc.type) && /agenda|minutes|document|attachment/i.test(doc.type)),
      documents,
      extractionNotes: []
    });
  }
  discardCrossDateDocumentLeakage(meetings);
  return meetings;
}

async function extractRows(
  page: Page,
  baseUrl: string
): Promise<{ headers: string[]; rows: EastPaloAltoExtractedRow[] }> {
  await page.evaluate("globalThis.__name = (value) => value");
  return page.evaluate((sourceBaseUrl) => {
    const clean = (value = "") => value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const norm = (value = "") => clean(value).toLowerCase();
    const tables = Array.from(document.querySelectorAll("table"));
    const table = tables.find((candidate) => {
      const headers = Array.from(candidate.querySelectorAll("th")).map((cell) => norm(cell.textContent || ""));
      return ["name", "date", "agenda", "event link", "agenda packet"].every((name) => headers.includes(name));
    });
    if (!table) return { headers: [], rows: [] };
    const headerRow = Array.from(table.querySelectorAll("tr")).find((row) => row.querySelector("th"));
    const headers = Array.from(headerRow?.querySelectorAll("th,td") || []).map((cell) => clean(cell.textContent || ""));
    const headerMap = new Map(headers.map((header, index) => [norm(header), index]));
    const absolute = (href: string) => {
      try { return new URL(href, sourceBaseUrl).toString(); } catch { return ""; }
    };
    const rows = Array.from(table.querySelectorAll("tr")).filter((row) => row !== headerRow).flatMap((row) => {
      const cells = Array.from(row.querySelectorAll(":scope > th, :scope > td"));
      const bodyName = clean(cells[headerMap.get("name") ?? -1]?.textContent || "");
      const dateTimeText = clean(cells[headerMap.get("date") ?? -1]?.textContent || "");
      if (!bodyName || !dateTimeText) return [];
      const links = cells.flatMap((cell, index) => Array.from(cell.querySelectorAll("a[href]")).map((anchor) => ({
        label: clean(anchor.textContent || anchor.getAttribute("aria-label") || anchor.getAttribute("title") || ""),
        url: absolute(anchor.getAttribute("href") || ""),
        column: headers[index] || ""
      }))).filter((link) => /^https?:/.test(link.url));
      return [{ bodyName, dateTimeText, rowText: clean(row.textContent || ""), links }];
    });
    return { headers, rows };
  }, baseUrl);
}

async function extractHistoricalRows(
  page: Page,
  baseUrl: string
): Promise<{ headers: string[]; rows: EastPaloAltoExtractedRow[] }> {
  await page.evaluate("globalThis.__name = (value) => value");
  return page.evaluate((sourceBaseUrl) => {
    const clean = (value = "") => value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const norm = (value = "") => clean(value).toLowerCase();
    const tables = Array.from(document.querySelectorAll("table"));
    const table = tables.find((candidate) => {
      const headers = Array.from(candidate.querySelectorAll("th")).map((cell) => norm(cell.textContent || ""));
      return headers.includes("date") && headers.includes("meeting") && headers.includes("minutes");
    });
    if (!table) return { headers: [], rows: [] };
    const headerRow = Array.from(table.querySelectorAll("tr")).find((row) => row.querySelector("th"));
    const headers = Array.from(headerRow?.querySelectorAll("th,td") || []).map((cell) => clean(cell.textContent || ""));
    const headerMap = new Map(headers.map((header, index) => [norm(header), index]));
    const absolute = (href: string) => {
      try { return new URL(href, sourceBaseUrl).toString(); } catch { return ""; }
    };
    const rows = Array.from(table.querySelectorAll("tr")).filter((row) => row !== headerRow).flatMap((row) => {
      const cells = Array.from(row.querySelectorAll(":scope > th, :scope > td"));
      const bodyName = clean(cells[headerMap.get("meeting") ?? -1]?.textContent || "");
      const dateTimeText = clean(cells[headerMap.get("date") ?? -1]?.textContent || "");
      if (!bodyName || !dateTimeText) return [];
      const links = cells.flatMap((cell, index) => Array.from(cell.querySelectorAll("a[href]")).map((anchor) => ({
        label: clean(anchor.textContent || anchor.getAttribute("aria-label") || anchor.getAttribute("title") || headers[index] || ""),
        url: absolute(anchor.getAttribute("href") || ""),
        column: headers[index] || ""
      }))).filter((link) => /^https?:/.test(link.url));
      return [{ bodyName, dateTimeText, rowText: clean(row.textContent || ""), links }];
    });
    return { headers, rows };
  }, baseUrl);
}

export function mergeExtractedRows(rows: EastPaloAltoExtractedRow[]) {
  const merged = new Map<string, EastPaloAltoExtractedRow>();
  for (const row of rows) {
    const { dateText, timeText } = splitDateTime(row.dateTimeText);
    const parsed = parseMeetingDate([dateText, timeText].filter(Boolean).join(" "));
    const key = `${normalized(bodyNameWithoutColumnLabel(row.bodyName))}|${parsed || normalized(row.dateTimeText)}`;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, row);
      continue;
    }
    const links = new Map(
      [...existing.links, ...row.links].map((link) => [`${link.column}|${link.url}`, link])
    );
    merged.set(key, {
      ...existing,
      rowText: cleanText(`${existing.rowText} ${row.rowText}`),
      links: Array.from(links.values())
    });
  }
  return Array.from(merged.values());
}

async function discoverEastPaloAltoAgendaAttachments(page: Page, meeting: PrimeGovMeeting) {
  const agendaUrl = meeting.documents.find((document) =>
    document.type === "Agenda" && /granicus\.com\/AgendaViewer\.php/i.test(document.url)
  )?.url;
  if (!agendaUrl) return { attachmentsAdded: 0, itemsWithAttachments: 0 };

  await waitForSite(agendaUrl);
  await page.goto(agendaUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.evaluate("globalThis.__name = (value) => value");
  const discoveries = await page.evaluate(() => {
    const clean = (value = "") => value.replace(/\s+/g, " ").trim();
    const results: Array<{
      agendaNumber: string | null;
      title: string | null;
      rowText: string;
      sourceUrl: string;
      attachments: Array<{ label: string; url: string }>;
    }> = [];
    const headings = Array.from(document.querySelectorAll("h2, h3, h4"));
    for (const heading of headings) {
      const text = clean(heading.textContent || "");
      const match = text.match(/^(\d+(?:\.\d+)+)\.?\s+(.+)$/);
      if (!match) continue;
      const links: Array<{ label: string; url: string }> = [];
      let sibling = heading.nextElementSibling;
      while (sibling && !/^H[234]$/.test(sibling.tagName)) {
        for (const anchor of Array.from(sibling.querySelectorAll("a[href]"))) {
          const label = clean(anchor.textContent || anchor.getAttribute("title") || "Attachment");
          const url = (anchor as HTMLAnchorElement).href;
          if (/\.pdf(?:$|[?#])|attachment|staff\s*report|resolution|exhibit/i.test(`${label} ${url}`)) {
            links.push({ label, url });
          }
        }
        sibling = sibling.nextElementSibling;
      }
      if (links.length > 0) {
        results.push({
          agendaNumber: match[1],
          title: match[2],
          rowText: text,
          sourceUrl: window.location.href,
          attachments: links
        });
      }
    }
    return results;
  }) as DiscoveredAgendaItemAttachments[];
  return mergeDiscoveredAgendaItemAttachments(meeting, discoveries);
}

export async function fetchOfficialPage(url: string) {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await waitForSite(url);
      const response = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0",
          Accept: "text/html,application/xhtml+xml",
          "Accept-Encoding": "identity",
          Connection: "close"
        },
        signal: AbortSignal.timeout(60000)
      });
      // Awaited here so a connection lost partway through the page is retried too.
      if (response.ok) return await response.text();
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Official page request failed.");
}

export async function scrapeEastPaloAltoMeetings(options: ScrapeEastPaloAltoOptions): Promise<ScrapePortalResult> {
  const { jurisdiction } = options;
  const log = options.log || (() => undefined);
  const portalUrl = options.portalUrl || jurisdiction.officialSiteUrl || jurisdiction.sourceUrl;
  // The city's CDN intermittently advertises HTTP/2 and then closes the stream.
  // Chromium's HTTP/1.1 path is stable and is also what the official page serves to curl.
  const browser = await chromium.launch({ headless: !options.headful, args: ["--disable-http2"] });
  const browserUserAgent =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
  const context = await browser.newContext({ userAgent: browserUserAgent });
  try {
    log(`Starting East Palo Alto official-site scraper for ${portalUrl}.`);
    log(`Database target: ${jurisdiction.regionSlug}; platform: ${jurisdiction.platform}.`);
    const page = await context.newPage();
    let tableUrl = portalUrl;
    if (/^https:\/\/cityofepa\.granicus\.com\/ViewPublisher\.php\?/i.test(portalUrl)) {
      // The former city landing page (/agenda) now returns 404. Granicus is
      // the official table it embedded; load its server-rendered HTML directly.
      await page.setContent(await fetchOfficialPage(tableUrl), { waitUntil: "domcontentloaded" });
    } else {
      try {
        await waitForSite(portalUrl);
        await page.goto(portalUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
      } catch (navigationError) {
        log(`Browser navigation failed; retrying the server-rendered agenda through the request client: ${navigationError instanceof Error ? navigationError.message : String(navigationError)}`);
        const html = await fetchOfficialPage(portalUrl).catch(() => { throw navigationError; });
        await page.setContent(html, { waitUntil: "domcontentloaded", timeout: 60000 });
      }
      await page.getByText("Agenda and Minutes", { exact: false }).first().waitFor({ timeout: 60000 });
      const embeddedUrl = await page.locator('iframe[src*="granicus.com"]').first().getAttribute("src");
      if (embeddedUrl) {
        tableUrl = new URL(embeddedUrl, portalUrl).toString();
        log(`Loading the official Upcoming Events table embedded by ${portalUrl}.`);
        await page.setContent(await fetchOfficialPage(tableUrl), {
          waitUntil: "domcontentloaded",
          timeout: 60000
        });
      }
    }
    await page.getByText("Upcoming Events", { exact: false }).first().waitFor({ timeout: 60000 });
    const extracted = await extractRows(page, tableUrl);
    log(`East Palo Alto table headers: ${extracted.headers.join(", ")}.`);
    log(`East Palo Alto Upcoming Events rows found: ${extracted.rows.length}.`);
    let historicalRows: EastPaloAltoExtractedRow[] = [];
    if (jurisdiction.meetingsUrl) {
      try {
        await waitForSite(jurisdiction.meetingsUrl);
        await page.goto(jurisdiction.meetingsUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
      } catch {
        await page.setContent(await fetchOfficialPage(jurisdiction.meetingsUrl), {
          waitUntil: "domcontentloaded",
          timeout: 60000
        });
      }
      const historical = await extractHistoricalRows(page, jurisdiction.meetingsUrl);
      historicalRows = historical.rows;
      log(`East Palo Alto historical meeting rows found: ${historicalRows.length}.`);
    }
    const combinedRows = mergeExtractedRows([...extracted.rows, ...historicalRows]);
    let meetings = normalizeEastPaloAltoRows(combinedRows, jurisdiction);
    if (options.body) meetings = meetings.filter((meeting) => slugify(meeting.bodyName || "") === slugify(options.body || ""));
    if (!options.allVisible) {
      meetings = filterMeetingsToWindow(meetings, options);
    }
    if (options.limit) meetings = meetings.slice(0, options.limit);
    log(`East Palo Alto unique meetings after deduplication: ${meetings.length}.`);
    log(`East Palo Alto documents found: ${meetings.flatMap((meeting) => meeting.documents).length}.`);
    log(`East Palo Alto recordings found: ${meetings.flatMap((meeting) => meeting.documents).filter((doc) => doc.type === "Video").length}.`);
    if (!meetings.length) throw new Error("East Palo Alto scraper found zero valid meetings in the Upcoming Events table.");
    if (options.enrichAgendaAttachments ?? true) {
      log("Discovering East Palo Alto item attachment links.");
      for (const meeting of meetings) {
        if (options.shouldStop?.()) break;
        try {
          const result = await discoverEastPaloAltoAgendaAttachments(page, meeting);
          if (result.attachmentsAdded > 0) {
            log(`Discovered ${result.attachmentsAdded} East Palo Alto attachment(s) for ${meeting.title}.`);
          }
        } catch (error) {
          meeting.extractionNotes = [
            ...(meeting.extractionNotes || []),
            `Agenda attachment discovery failed: ${error instanceof Error ? error.message : String(error)}`
          ];
        }
      }
    }
    if (options.downloadDocuments) {
      const { downloadOfficialSiteDocuments } = await import("@/lib/scraper/downloadDocuments");
      const result = await downloadOfficialSiteDocuments(context, meetings, {
        outputDir: options.documentOutputDir,
        log,
        shouldStop: options.shouldStop,
        userAgent: browserUserAgent,
        requestHeaders: {
          Accept: "application/pdf,text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
          Connection: "close"
        },
        downloadAttempts: 5,
        retryDelayMs: 1_000,
        fetchImpl: createEastPaloAltoDocumentFetch()
      });
      log(`East Palo Alto document downloads complete: ${result.downloaded} downloaded, ${result.failed} failed.`);
    }
    return {
      source: portalUrl,
      scrapedAt: new Date().toISOString(),
      totalMeetingCount: meetings.length,
      currentAndUpcomingCount: meetings.filter((meeting) => meeting.status === "Upcoming").length,
      archivedCount: meetings.filter((meeting) => meeting.status === "Past").length,
      meetings
    };
  } finally {
    await browser.close();
  }
}
