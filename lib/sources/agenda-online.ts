import fs from "node:fs/promises";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";
import type { JurisdictionConfig } from "@/lib/config/jurisdictions";
import type { DocumentType, PrimeGovMeeting, ScrapePortalResult } from "@/lib/types";
import type { ScrapePortalOptions } from "@/lib/scraper/primegov";
import { downloadOfficialSiteDocuments } from "@/lib/scraper/downloadDocuments";
import { civicCalendarDay, parseMeetingDate } from "@/lib/utils/date";
import { cleanText, slugify } from "@/lib/utils/slug";
import { isMeetingDateInWindow } from "@/lib/utils/meetingWindow";
import {
  mergeDiscoveredAgendaItemAttachments,
  type DiscoveredAgendaItemAttachments
} from "@/lib/scraper/itemAttachments";
import {
  createStreamDownloadBudget,
  streamDownloadToTemp
} from "@/lib/scraper/streamDownload";
import { retryInitialNavigation } from "@/lib/scraper/navigation";
import { waitForSite } from "@/lib/scraper/siteDelay";

type AgendaOnlineRow = {
  meetingId: string;
  title: string;
  bodyName: string;
  dateText: string;
  rowText: string;
  detailsUrl: string | null;
  documents: Array<{ label: string; url: string }>;
};

export type LaserficheMinutesEntry = {
  label: string;
  url: string;
};

const REDWOOD_CITY_MINUTES_FOLDER_URL =
  "https://documents.redwoodcity.org/PublicWeblink/0/fol/527821/Row1.aspx";

export type ScrapeAgendaOnlineOptions = ScrapePortalOptions & {
  jurisdiction: JurisdictionConfig;
  limit?: number;
  monthsBack?: number;
  monthsForward?: number;
  allVisible?: boolean;
  body?: string;
};

const AGENDA_ONLINE_PAGE_LOAD_ATTEMPTS = 3;
const AGENDA_ONLINE_PAGE_LOAD_TIMEOUT_MS = 60_000;

export async function openAgendaOnlineMeetingRows(
  page: Page,
  url: string,
  log: (message: string) => void,
  options: {
    attempts?: number;
    timeoutMs?: number;
    retryDelayMs?: number;
    shouldStop?: () => boolean;
  } = {}
) {
  const attempts = Math.max(
    1,
    Math.min(5, Math.floor(options.attempts || AGENDA_ONLINE_PAGE_LOAD_ATTEMPTS))
  );
  const timeoutMs = Math.max(
    1,
    Math.min(120_000, Math.floor(options.timeoutMs || AGENDA_ONLINE_PAGE_LOAD_TIMEOUT_MS))
  );
  const retryDelayMs = Math.max(0, Math.min(5_000, options.retryDelayMs ?? 1_000));
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (options.shouldStop?.()) {
      throw new Error("Agenda Online page load stopped because the pipeline deadline is near.");
    }

    let status: number | null = null;
    try {
      await waitForSite(url);
      const response = await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: timeoutMs
      });
      status = response?.status() ?? null;
      if (response && !response.ok()) {
        throw new Error(`Agenda Online returned HTTP ${response.status()}.`);
      }
      await page.waitForFunction(
        () => Array.from(document.querySelectorAll("table tbody tr, table tr"))
          .some((row) => {
            if (row.querySelectorAll("td").length < 4) return false;
            return Array.from(row.querySelectorAll("a[href]")).some((anchor) =>
              /[?&](?:meetingId|id)=\d+/i.test(anchor.getAttribute("href") || "")
            );
          }),
        undefined,
        { timeout: timeoutMs }
      );
      return;
    } catch (error) {
      lastError = error;
      if (attempt === attempts) break;

      const title = await page.title().catch(() => "Unavailable");
      log(
        `Agenda Online meeting rows did not load on attempt ${attempt}/${attempts} ` +
        `(HTTP ${status ?? "unknown"}, URL ${page.url()}, title ${JSON.stringify(title)}); retrying: ${
          error instanceof Error ? error.message : "Unknown page-load error"
        }`
      );
      if (retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, attempt * retryDelayMs));
      }
    }
  }

  throw new Error(
    `Agenda Online meeting rows did not load after ${attempts} attempts: ${
      lastError instanceof Error ? lastError.message : "Unknown page-load error"
    }`
  );
}

function documentType(label: string, url: string): DocumentType {
  const code = new URL(url).searchParams.get("documentType");
  if (code === "5") return "Agenda Packet";
  if (code === "1") return "Agenda";
  const value = label.toLowerCase();
  if (value.includes("packet")) return "Agenda Packet";
  if (value.includes("minutes")) return "Minutes";
  if (value.includes("agenda")) return "Agenda";
  return "Document";
}

export function attachLaserficheMinutes(
  meetings: PrimeGovMeeting[],
  entries: LaserficheMinutesEntry[]
) {
  // Keyed on the Pacific calendar day. Slicing the parsed ISO gave the UTC day,
  // so every evening council meeting keyed to the following date and never
  // matched its own minutes archive label.
  const meetingsByDate = new Map<string, PrimeGovMeeting[]>();
  for (const meeting of meetings) {
    const date = civicCalendarDay(meeting.dateText);
    if (!date) continue;
    meetingsByDate.set(date, [...(meetingsByDate.get(date) || []), meeting]);
  }

  let attached = 0;
  for (const entry of entries) {
    const archiveDate = entry.label.match(/\b(20\d{2})[.-](\d{2})[.-](\d{2})\b/);
    const date = archiveDate
      ? `${archiveDate[1]}-${archiveDate[2]}-${archiveDate[3]}`
      : civicCalendarDay(entry.label);
    if (!date) continue;
    const candidates = meetingsByDate.get(date) || [];
    const cityCouncilCandidates = candidates.filter((meeting) =>
      /city council/i.test(`${meeting.bodyName || ""} ${meeting.title}`)
    );
    const meeting = cityCouncilCandidates.length === 1
      ? cityCouncilCandidates[0]
      : candidates.length === 1
        ? candidates[0]
        : null;
    if (!meeting || meeting.documents.some((document) => document.url === entry.url)) continue;
    meeting.documents.push({
      type: "Minutes",
      label: cleanText(entry.label),
      url: entry.url,
      parentDocumentUrl: REDWOOD_CITY_MINUTES_FOLDER_URL
    });
    meeting.hasPdf = true;
    attached += 1;
  }
  return attached;
}

export async function discoverRedwoodCityMinutes(
  page: Page,
  timeoutMs = 60_000
) {
  await waitForSite(REDWOOD_CITY_MINUTES_FOLDER_URL);
  await page.goto(REDWOOD_CITY_MINUTES_FOLDER_URL, {
    waitUntil: "domcontentloaded",
    timeout: timeoutMs
  });
  const links = page.locator("a.DocumentBrowserNameLink");
  const archiveHasDocuments = await links.first()
    .waitFor({ state: "attached", timeout: timeoutMs })
    .then(() => true)
    .catch(() => false);
  if (!archiveHasDocuments) return [];
  return links.evaluateAll<LaserficheMinutesEntry[]>(
    (anchors) => anchors.map((anchor) => ({
      label: String(anchor.textContent || "").replace(/\s+/g, " ").replace(/\[Icon\]/gi, "").trim(),
      url: (anchor as HTMLAnchorElement).href
    })).filter((entry) => /approved minutes/i.test(entry.label))
  );
}

export async function downloadLaserficheMinutes(
  context: BrowserContext,
  meetings: PrimeGovMeeting[],
  outputDir: string,
  log: (message: string) => void,
  shouldStop?: () => boolean,
  fetchImpl?: typeof fetch
) {
  await fs.mkdir(outputDir, { recursive: true });
  const page = await context.newPage();
  const budget = createStreamDownloadBudget();
  let downloaded = 0;
  let failed = 0;
  try {
    for (const meeting of meetings) {
      for (const document of meeting.documents.filter((candidate) =>
        candidate.type === "Minutes" &&
        new URL(candidate.url).hostname === "documents.redwoodcity.org"
      )) {
        if (shouldStop?.()) return { downloaded, failed };
        try {
          await waitForSite(document.url);
          await page.goto(document.url, { waitUntil: "domcontentloaded", timeout: 60_000 });
          await page.locator("#PdfDialog_PdfDownloadLink").click();
          const generatedPdf = Promise.race([
            page.waitForEvent("download", { timeout: 120_000 })
              .then((download) => ({ kind: "download" as const, download })),
            context.waitForEvent("page", { timeout: 120_000 })
              .then(async (popup) => ({
                kind: "popup" as const,
                popup,
                response: await popup.waitForResponse(
                  (candidate) => /application\/pdf/i.test(candidate.headers()["content-type"] || ""),
                  { timeout: 120_000 }
                )
              }))
          ]);
          // If the click below throws, nothing awaits this race; keep its later
          // rejection from becoming an unhandled rejection that ends the process.
          generatedPdf.catch(() => undefined);
          await waitForSite(document.url);
          await page.locator("#PdfDialog_download").click();
          const generated = await generatedPdf;
          const filename = `${slugify(meeting.externalId || meeting.title)}__minutes__${slugify(document.label)}.pdf`;
          const filePath = path.join(outputDir, filename);
          if (generated.kind === "download") {
            const downloadUrl = generated.download.url();
            await generated.download.cancel();
            const parsedDownloadUrl = new URL(downloadUrl);
            if (parsedDownloadUrl.protocol !== "http:" && parsedDownloadUrl.protocol !== "https:") {
              throw new Error(
                `Laserfiche download used unsupported URL protocol: ${parsedDownloadUrl.protocol}`
              );
            }

            const streamed = await streamDownloadToTemp(
              context,
              parsedDownloadUrl.toString(),
              filePath,
              {
                headers: {
                  "User-Agent": "Mozilla/5.0 SimpleCity civic agenda scraper",
                  Referer: document.url
                },
                budget,
                shouldStop,
                fetchImpl
              }
            );
            try {
              if (streamed.prefix.subarray(0, 5).toString() !== "%PDF-") {
                throw new Error("Laserfiche generated response was not a PDF.");
              }
              await streamed.commit(filePath);
            } finally {
              await streamed.cleanup();
            }
          } else {
            const response = generated.response;
            try {
              if (!response.ok()) {
                throw new Error(`Laserfiche PDF returned HTTP ${response.status()}.`);
              }
              const originalHeaders = await response.request().allHeaders();
              const replayHeaders = {
                "User-Agent": "Mozilla/5.0 SimpleCity civic agenda scraper",
                Referer: originalHeaders.referer || document.url,
                ...(originalHeaders.authorization
                  ? { Authorization: originalHeaders.authorization }
                  : {})
              };

              // Stop the browser's copy after receiving the generated URL; the
              // replay below streams once into a bounded, atomic local file.
              await generated.popup.close();
              const streamed = await streamDownloadToTemp(
                context,
                response.url(),
                filePath,
                {
                  headers: replayHeaders,
                  budget,
                  shouldStop,
                  fetchImpl
                }
              );
              try {
                if (streamed.prefix.subarray(0, 5).toString() !== "%PDF-") {
                  throw new Error("Laserfiche generated response was not a PDF.");
                }
                await streamed.commit(filePath);
              } finally {
                await streamed.cleanup();
              }
            } finally {
              if (!generated.popup.isClosed()) {
                await generated.popup.close().catch(() => undefined);
              }
            }
          }
          const stat = await fs.stat(filePath);
          document.localPath = filePath;
          document.bytes = stat.size;
          document.downloadError = null;
          downloaded += 1;
          log(`Downloaded Redwood City approved minutes: ${filePath}`);
        } catch (error) {
          document.localPath = null;
          document.downloadError = error instanceof Error ? error.message : "Unknown Laserfiche download error";
          failed += 1;
          log(`Redwood City minutes download failed for ${document.url}: ${document.downloadError}`);
        }
      }
    }
  } finally {
    await page.close();
  }
  return { downloaded, failed };
}

export async function resolveDocumentStreams(context: BrowserContext, meetings: PrimeGovMeeting[]) {
  for (const meeting of meetings) {
    for (const document of meeting.documents) {
      const source = new URL(document.url);
      // The minutes archive is another system with nothing to resolve. Asking it
      // let an outage there end the whole run.
      if (source.hostname === "documents.redwoodcity.org") continue;
      const meetingId = source.searchParams.get("meetingId") || "0";
      const documentType = source.searchParams.get("documentType") || "1";
      const itemId = source.searchParams.get("itemId") || "0";
      const publishId = source.searchParams.get("publishId") || "0";
      const isSection = source.searchParams.get("isSection")?.toLowerCase() === "true";
      const isAttachment = source.searchParams.get("isAttachment")?.toLowerCase() === "true";
      const documentName = decodeURIComponent(source.pathname.split("/").at(-1) || "document.pdf");
      const invokePath = isAttachment
        ? `/AgendaOnline/Documents/InvokeDownloadAttachment/${encodeURIComponent(documentName)}?meetingId=${meetingId}&itemId=${itemId}&publishId=${publishId}&isSection=${isSection}&documentType=${documentType}`
        : `/AgendaOnline/Documents/InvokeDownloadMeetingDocument/${encodeURIComponent(documentName)}?meetingId=${meetingId}&documentType=${documentType}`;
      const response = await retryInitialNavigation(async () => {
        await waitForSite(source.origin);
        return context.request.post(new URL(invokePath, source.origin).toString(), {
          headers: { Referer: document.url }
        });
      }, { label: `Agenda Online document for ${meeting.title}` });
      if (!response.ok()) continue;
      const stream = await response.json().catch(() => null) as null | {
        DocumentName?: string;
        MeetingId?: number;
        DocumentType?: number;
        ItemId?: number;
        PublishId?: number;
        IsSection?: boolean;
      };
      if (!stream?.DocumentName) continue;
      const view = new URL(
        `/AgendaOnline/Documents/ViewDocument/${encodeURIComponent(stream.DocumentName)}`,
        source.origin
      );
      view.searchParams.set("meetingId", String(stream.MeetingId ?? meetingId));
      view.searchParams.set("documentType", String(stream.DocumentType ?? documentType));
      view.searchParams.set("itemId", String(stream.ItemId ?? 0));
      view.searchParams.set("publishId", String(stream.PublishId ?? 0));
      view.searchParams.set("isSection", String(stream.IsSection ?? false).toLowerCase());
      document.url = view.toString();
    }
  }
}

export type AgendaOnlineItemLink = {
  itemId: string;
  agendaNumber: string | null;
  title: string | null;
};

export function normalizeAgendaOnlineItemLink(itemId: string, label: string): AgendaOnlineItemLink {
  const cleaned = cleanText(label);
  const match = cleaned.match(/^(\d+(?:\.[A-Z0-9]+)+)\.?\s+(.+)$/i);
  return {
    itemId,
    agendaNumber: match?.[1] || null,
    title: cleanText(match?.[2] || cleaned) || null
  };
}

export async function discoverAgendaOnlineAttachments(
  context: BrowserContext,
  meeting: PrimeGovMeeting,
  options: { log: (message: string) => void; shouldStop?: () => boolean }
) {
  if (!meeting.meetingDetailsUrl) return { attachmentsAdded: 0, itemsWithAttachments: 0 };
  const detailsUrl = new URL(meeting.meetingDetailsUrl);
  const meetingId = detailsUrl.searchParams.get("id") || detailsUrl.searchParams.get("meetingId");
  if (!meetingId) return { attachmentsAdded: 0, itemsWithAttachments: 0 };

  const page = await context.newPage();
  try {
    const agendaUrl = new URL("/AgendaOnline/Meetings/ViewMeetingAgenda", detailsUrl.origin);
    agendaUrl.searchParams.set("meetingId", meetingId);
    agendaUrl.searchParams.set("type", "agenda");
    await retryInitialNavigation(async () => {
      await waitForSite(agendaUrl.toString());
      await page.goto(agendaUrl.toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });
    }, { label: `Agenda Online agenda for ${meeting.title}`, log: options.log });
    await page.evaluate("globalThis.__name = (value) => value");
    const itemLinks = await page.evaluate(() => Array.from(document.querySelectorAll("a[href]"))
      .flatMap((anchor) => {
        const action = `${anchor.getAttribute("href") || ""} ${anchor.getAttribute("onclick") || ""}`;
        const match = action.match(/loadAgendaItem\((\d+)(?:,\s*(false|true))?\)/i);
        const label = (anchor.textContent || "").replace(/\s+/g, " ").trim();
        return match && (!match[2] || match[2].toLowerCase() === "false") && label
          ? [{ itemId: match[1], label }]
          : [];
      }));
    const discoveries: DiscoveredAgendaItemAttachments[] = [];

    for (const rawItem of itemLinks) {
      if (options.shouldStop?.()) break;
      const item = normalizeAgendaOnlineItemLink(rawItem.itemId, rawItem.label);
      const itemUrl = new URL("/AgendaOnline/Meetings/ViewMeetingAgendaItem", detailsUrl.origin);
      itemUrl.searchParams.set("meetingId", meetingId);
      itemUrl.searchParams.set("itemId", item.itemId);
      itemUrl.searchParams.set("isSection", "false");
      itemUrl.searchParams.set("type", "agenda");
      try {
        await waitForSite(itemUrl.toString());
        await page.goto(itemUrl.toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });
        await page.evaluate("globalThis.__name = (value) => value");
        const attachments = await page.evaluate(() => Array.from(document.querySelectorAll("a[href]"))
          .map((anchor) => ({
            label: (anchor.textContent || "").replace(/\s+/g, " ").trim(),
            url: (anchor as HTMLAnchorElement).href
          }))
          .filter((link) => /\/AgendaOnline\/Documents\/DownloadFile/i.test(link.url)));
        if (attachments.length > 0) {
          discoveries.push({
            agendaNumber: item.agendaNumber,
            title: item.title,
            rowText: rawItem.label,
            sourceUrl: itemUrl.toString(),
            attachments
          });
        }
      } catch (error) {
        options.log(`Agenda Online item attachment discovery failed for ${itemUrl}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    return mergeDiscoveredAgendaItemAttachments(meeting, discoveries);
  } finally {
    await page.close();
  }
}

export function normalizeAgendaOnlineRows(
  rows: AgendaOnlineRow[],
  jurisdiction: JurisdictionConfig,
  now = Date.now()
): PrimeGovMeeting[] {
  const seen = new Set<string>();
  return rows.flatMap((row) => {
    if (!row.meetingId || seen.has(row.meetingId)) return [];
    seen.add(row.meetingId);
    const parsed = parseMeetingDate(row.dateText);
    const cancelled = /cancelled|canceled/i.test(row.title);
    const status = cancelled ? "Cancelled" : parsed && new Date(parsed).getTime() >= now ? "Upcoming" : "Past";
    const sourceUrl = row.detailsUrl || jurisdiction.sourceUrl;
    return [{
      externalId: `${jurisdiction.slug}-agenda-online-${row.meetingId}`,
      jurisdictionName: jurisdiction.name,
      jurisdictionSlug: jurisdiction.slug,
      platform: jurisdiction.platform,
      section: status === "Upcoming" ? "Upcoming Meetings" : "Past Meetings",
      title: cleanText(row.title),
      dateText: row.dateText,
      meetingType: cleanText(row.bodyName),
      bodyName: cleanText(row.bodyName),
      rowText: cleanText(row.rowText),
      status,
      sourceType: "Agenda Online",
      sourceUrl,
      source: jurisdiction.sourceUrl,
      sectionUrl: jurisdiction.sourceUrl,
      meetingDetailsUrl: row.detailsUrl,
      hasHtmlAgenda: Boolean(row.detailsUrl),
      hasPdf: row.documents.length > 0,
      documents: row.documents.map((document) => ({
        type: documentType(document.label, document.url),
        label: cleanText(document.label),
        url: document.url
      })),
      items: [],
      extractionNotes: []
    } satisfies PrimeGovMeeting];
  });
}

export async function scrapeAgendaOnlineMeetings(
  options: ScrapeAgendaOnlineOptions
): Promise<ScrapePortalResult> {
  const log = options.log || (() => undefined);
  const browser = await chromium.launch({ headless: !options.headful });
  const context = await browser.newContext({
    userAgent: "Mozilla/5.0 SimpleCity Agenda Online scraper",
    viewport: { width: 1600, height: 1200 }
  });
  const page = await context.newPage();

  try {
    log(`Starting Agenda Online scraper for ${options.jurisdiction.slug}.`);
    await openAgendaOnlineMeetingRows(
      page,
      options.portalUrl || options.jurisdiction.sourceUrl,
      log,
      { shouldStop: options.shouldStop }
    );
    let rows = await page.evaluate<AgendaOnlineRow[]>(String.raw`(() => {
      const compact = (value = "") => value.replace(/\s+/g, " ").trim();
      return Array.from(document.querySelectorAll("table tbody tr")).map((row) => {
        const cells = Array.from(row.querySelectorAll("td"));
        if (cells.length < 4) return null;
        const links = Array.from(row.querySelectorAll("a[href]"));
        const details = links.find((link) => /ViewMeeting/i.test(link.getAttribute("href") || ""));
        const identityUrl = links
          .map((link) => link.getAttribute("href") || "")
          .find((href) => /[?&](?:meetingId|id)=\d+/i.test(href)) || "";
        const meetingId = identityUrl.match(/[?&](?:meetingId|id)=(\d+)/i)?.[1] || "";
        const documentUrls = new Set();
        const documents = links
          .filter((link) => /Downloadfile/i.test(link.getAttribute("href") || ""))
          .map((link) => ({ label: compact(link.textContent || link.getAttribute("aria-label") || "Document"), url: link.href }))
          .filter((document) => documentUrls.has(document.url) ? false : (documentUrls.add(document.url), true));
        return {
          meetingId,
          title: compact(cells[0].textContent || ""),
          bodyName: compact(cells[1].textContent || ""),
          dateText: compact(cells[2].textContent || ""),
          rowText: compact(row.textContent || ""),
          detailsUrl: details?.href || null,
          documents
        };
      }).filter(Boolean);
    })()`);

    log(`Agenda Online rows extracted: ${rows.length}.`);
    if (!options.allVisible) {
      rows = rows.filter((row) =>
        isMeetingDateInWindow(row.dateText, null, options)
      );
    }
    if (options.body) {
      const body = slugify(options.body);
      rows = rows.filter((row) => slugify(row.bodyName) === body || slugify(row.title).includes(body));
    }

    let meetings = normalizeAgendaOnlineRows(rows, options.jurisdiction);
    if (options.limit) meetings = meetings.slice(0, options.limit);
    if (meetings.length === 0) throw new Error("Agenda Online scraper found zero valid meetings.");

    if (options.jurisdiction.slug === "redwood-city") {
      const archivePage = await context.newPage();
      try {
        try {
          const entries = await discoverRedwoodCityMinutes(archivePage);
          const attached = attachLaserficheMinutes(meetings, entries);
          log(`Redwood City Laserfiche archive exposed ${entries.length} approved minutes document(s); attached ${attached} to scraped meetings.`);
        } catch (error) {
          log(
            `Redwood City Laserfiche archive was unavailable; continuing with Agenda Online documents: ${
              error instanceof Error ? error.message : String(error)
            }`
          );
        }
      } finally {
        await archivePage.close();
      }
    }

    if (options.enrichAgendaAttachments ?? true) {
      log("Discovering Agenda Online item attachments...");
      for (const meeting of meetings) {
        if (options.shouldStop?.()) break;
        const result = await discoverAgendaOnlineAttachments(context, meeting, {
          log,
          shouldStop: options.shouldStop
        });
        if (result.attachmentsAdded > 0) {
          log(`Discovered ${result.attachmentsAdded} Agenda Online attachment(s) for ${meeting.title}.`);
        }
      }
    }

    if (options.downloadDocuments ?? true) {
      await resolveDocumentStreams(context, meetings);
      const result = await downloadOfficialSiteDocuments(context, meetings, {
        outputDir: options.documentOutputDir,
        log,
        shouldStop: options.shouldStop,
        documentFilter: (document) =>
          new URL(document.url).hostname !== "documents.redwoodcity.org",
        validateFinalUrl: (url) => new URL(url).hostname === new URL(options.jurisdiction.sourceUrl).hostname,
        userAgent: "Mozilla/5.0 SimpleCity Agenda Online scraper"
      });
      log(`Agenda Online downloads complete: ${result.downloaded} downloaded, ${result.failed} failed.`);
      if (options.jurisdiction.slug === "redwood-city") {
        const minutesResult = await downloadLaserficheMinutes(
          context,
          meetings,
          options.documentOutputDir || path.join(process.cwd(), "scraped-primegov", "redwood-city", "documents"),
          log,
          options.shouldStop
        );
        log(`Redwood City approved-minutes downloads complete: ${minutesResult.downloaded} downloaded, ${minutesResult.failed} failed.`);
      }
    }

    const upcoming = meetings.filter((meeting) => meeting.status === "Upcoming").length;
    log(`Agenda Online scraper found ${meetings.length} meeting(s).`);
    return {
      source: options.jurisdiction.sourceUrl,
      scrapedAt: new Date().toISOString(),
      totalMeetingCount: meetings.length,
      currentAndUpcomingCount: upcoming,
      archivedCount: meetings.length - upcoming,
      meetings
    };
  } finally {
    await context.close();
    await browser.close();
  }
}
