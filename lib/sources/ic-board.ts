import { installBrowserHttpTransport } from "@/lib/scraper/browserHttpTransport";
import { createHash } from "node:crypto";
import { chromium, type Page } from "playwright";
import type { JurisdictionConfig } from "@/lib/config/jurisdictions";
import type { AgendaItem, PrimeGovMeeting, ScrapePortalResult } from "@/lib/types";
import type { ScrapePortalOptions } from "@/lib/scraper/primegov";
import { downloadOfficialSiteDocuments } from "@/lib/scraper/downloadDocuments";
import { getMeetingWindow, filterMeetingsToWindow } from "@/lib/utils/meetingWindow";
import { civicCalendarDay, parseMeetingDate } from "@/lib/utils/date";

// ic-Board's edge refuses the default scraper/headless user-agent.
export const IC_BOARD_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export type IcBoardRow = {
  url: string;
  date: string;
  time: string;
  title: string;
  location: string;
};

export function normalizeIcBoardRows(rows: IcBoardRow[], jurisdiction: JurisdictionConfig, now = Date.now()): PrimeGovMeeting[] {
  const seen = new Set<string>();
  return rows.flatMap((row) => {
    const url = new URL(row.url, jurisdiction.sourceUrl);
    const id = url.searchParams.get("mtgId");
    const date = parseMeetingDate(`${row.date} ${row.time}`);
    if (url.origin !== new URL(jurisdiction.sourceUrl).origin || !/^\d+$/.test(id || "") || !date || seen.has(id!)) return [];
    seen.add(id!);
    const status = /cancelled|canceled/i.test(row.title) ? "Cancelled" : new Date(date).getTime() >= now ? "Upcoming" : "Past";
    // Drop presentation-only parameters, retaining the official meeting ID.
    url.search = `?mtgId=${id}`;
    return [{
      externalId: `${jurisdiction.slug}-ic-board-meeting-${id}`,
      jurisdictionName: jurisdiction.name, jurisdictionSlug: jurisdiction.slug, platform: jurisdiction.platform,
      title: row.title, meetingType: row.title, bodyName: "Board of Trustees",
      dateText: row.date, timeText: row.time || null, location: row.location,
      status, section: status === "Upcoming" ? "Upcoming Meetings" : "Past Meetings",
      sourceType: "ic-Board", source: jurisdiction.sourceUrl, sourceUrl: url.toString(),
      meetingDetailsUrl: url.toString(), sectionUrl: jurisdiction.sourceUrl,
      rowText: [row.date, row.time, row.title, row.location].join(" "),
      hasHtmlAgenda: false, hasPdf: false, documents: [], items: []
    }];
  });
}

export function icBoardItem(meeting: PrimeGovMeeting, row: { url: string; number: string; title: string; type: string }): AgendaItem {
  return {
    externalId: `${meeting.externalId}:item:${createHash("sha256").update(row.url).digest("hex").slice(0, 20)}`,
    agendaNumber: row.number || null, title: row.title, itemType: row.type || null,
    fileNumber: null, action: null, result: null, sourceUrl: row.url,
    rowText: [row.number, row.title, row.type].join(" "), attachments: []
  };
}

export function icBoardPrintUrl(href: string, source: string) {
  const url = new URL(href.replaceAll("\\", "/"), source);
  if (url.origin !== new URL(source).origin || url.pathname.toLowerCase() !== "/com/agenda_print.aspx") {
    throw new Error("ic-Board print link left the official agenda endpoint.");
  }
  // Preserve encrypted IDs verbatim: URLSearchParams would reinterpret '+' as a space.
  if (/[?&]view=/i.test(url.search)) url.search = url.search.replace(/([?&]view=)[^&]*/i, "$1d");
  else url.search += `${url.search ? "&" : "?"}view=d`;
  return url.toString();
}

async function open(page: Page, url: string) {
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
  if (!response?.ok()) throw new Error(`ic-Board source returned HTTP ${response?.status() ?? "unknown"}: ${url}`);
  await page.evaluate("globalThis.__name = (value) => value");
}

async function listingRows(page: Page): Promise<IcBoardRow[]> {
  return page.evaluate(() => Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="public_agendaview.aspx"]'))
    .filter((a) => /hypAgenda$/.test(a.id))
    .map((a) => {
      const row = a.closest("tr")!;
      const cells = row.querySelectorAll("td");
      return {
        url: a.href, date: a.textContent?.trim() || "",
        time: cells[1]?.textContent?.trim() || "",
        title: cells[2]?.textContent?.trim() || "Board of Trustees Meeting",
        location: cells[3]?.querySelector("[title]")?.getAttribute("title") || cells[3]?.textContent?.trim() || ""
      };
    }));
}

export async function scrapeIcBoardMeetings(options: ScrapePortalOptions & { jurisdiction: JurisdictionConfig; enrichDetails?: boolean }): Promise<ScrapePortalResult> {
  const { jurisdiction } = options;
  const source = options.portalUrl || jurisdiction.sourceUrl;
  const log = options.log || (() => undefined);
  const browser = await chromium.launch({ headless: !options.headful });
  try {
    const context = await browser.newContext({ userAgent: IC_BOARD_USER_AGENT });
    await installBrowserHttpTransport(context, { allowedHost: (hostname) => hostname === new URL(source).hostname, log });
    const page = await context.newPage();
    await open(page, new URL("/com/agenda_list.aspx", source).toString());
    await page.waitForSelector('select[id$="_ddlMeetings"]', { state: "attached", timeout: 20_000 });
    const rows = await listingRows(page);
    const window = getMeetingWindow(options);
    const fiscalYears = await page.locator('select[id$="_ddlMeetings"] option').evaluateAll((options) => options
      .filter((option) => !(option as HTMLOptionElement).selected)
      .map((option) => (option as HTMLOptionElement).value));
    for (const fiscalYear of fiscalYears) {
      const year = Number(fiscalYear.match(/^FY(\d{4})-/)?.[1]);
      if (!year || (!options.allVisible && (Date.UTC(year, 6, 1) >= window.end || Date.UTC(year + 1, 6, 1) <= window.start))) continue;
      if (options.shouldStop?.()) break;
      await Promise.all([
        page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 30_000 }),
        page.locator('select[id$="_ddlMeetings"]').selectOption(fiscalYear)
      ]);
      await page.evaluate("globalThis.__name = (value) => value");
      rows.push(...await listingRows(page));
    }
    let meetings = normalizeIcBoardRows(rows, jurisdiction);
    if (!options.allVisible) meetings = filterMeetingsToWindow(meetings, options);
    meetings.sort((a, b) => (parseMeetingDate(b.dateText!) || "").localeCompare(parseMeetingDate(a.dateText!) || ""));
    if (options.limit) meetings = meetings.slice(0, options.limit);
    if (!meetings.length) throw new Error("ic-Board found no published meetings in the configured date window.");
    log(`Found ${meetings.length} published ${jurisdiction.name} meeting(s).`);
    for (const meeting of meetings) {
      if (options.shouldStop?.()) break;
      await open(page, meeting.sourceUrl!);
      await page.waitForSelector('a[href*="public_itemview.aspx"]', { state: "attached", timeout: 20_000 });
      const printLink = await page.locator('a[href*="agenda_print.aspx"]').first().getAttribute("href");
      if (options.enrichDetails !== false) {
        if (!printLink) throw new Error(`ic-Board detailed agenda link is missing for ${meeting.dateText}.`);
        await open(page, icBoardPrintUrl(printLink, source));
      }
      const agenda = await page.evaluate(() => ({
        text: document.body.innerText,
        rows: Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="public_itemview.aspx"]')).map((a) => {
          const row = a.closest("tr")!;
          const details: Element[] = [];
          for (let next = row.nextElementSibling; next && !next.matches(".agenda-row-rootitem"); next = next.nextElementSibling) details.push(next);
          const text = (suffix: string) => details.map((detail) => detail.querySelector(`[id$="_${suffix}"]`)?.textContent?.trim() || "").filter(Boolean).join("\n");
          return {
            url: a.href, title: a.textContent?.trim() || "",
            number: row.querySelector('[id$="_lblItemNum"]')?.textContent?.trim() || "",
            type: row.querySelector('[id$="_lblItemType"]')?.textContent?.trim() || "",
            summary: text("lblSummary"), funding: text("lblFunding"), recommendation: text("lblRecommendation"),
            // Print views use backslashes in raw hrefs; a.href normalizes them.
            attachments: details.flatMap((detail) => Array.from(detail.querySelectorAll<HTMLAnchorElement>('a[href*="Attachments"]'))
              .map((a) => ({url: a.href, label: a.textContent?.trim() || a.getAttribute("title") || "Supporting document"})))
          };
        })
      }));
      if (!agenda.rows.length) throw new Error(`ic-Board agenda item inventory is missing for ${meeting.dateText}.`);
      meeting.htmlAgendaText = agenda.text;
      meeting.hasHtmlAgenda = true;
      meeting.agendaItemInventoryComplete = true;
      meeting.items = [];
      meeting.documents.push({ type: "HTML Agenda", label: "Official agenda", url: page.url(), extractedText: agenda.text, extractionCharacterCount: agenda.text.length });
      for (const row of agenda.rows) {
        const item = icBoardItem(meeting, row);
        if (meeting.items.some((existing) => existing.externalId === item.externalId)) continue;
        item.recommendedAction = row.recommendation.replace(/^Recommendation:\s*/i, "") || null;
        item.legislationText = [row.summary, row.funding, row.recommendation].filter(Boolean).join("\n\n");
        for (const attachment of row.attachments) {
          if (new URL(attachment.url).origin !== new URL(source).origin || !/\.pdf(?:$|\?)/i.test(attachment.url)) continue;
          if (item.attachments!.some((doc) => doc.url === attachment.url)) continue;
          const doc = { ...attachment, type: "Attachment" as const, agendaItemNumber: item.agendaNumber, agendaItemTitle: item.title, parentDocumentUrl: item.sourceUrl, isAgendaItemAttachment: true };
          item.attachments!.push(doc);
          if (!meeting.documents.some((existing) => existing.url === doc.url)) meeting.documents.push(doc);
        }
        meeting.items.push(item);
      }
      log(`Read ${meeting.items.length} agenda items for ${meeting.dateText}.`);
    }

    const errors: string[] = [];
    if (jurisdiction.meetingsUrl && !options.shouldStop?.()) {
      try {
        await open(page, jurisdiction.meetingsUrl);
        const minutes = await page.evaluate(() => Array.from(document.querySelectorAll("tr")).flatMap((row) => {
          const cells = row.querySelectorAll("td");
          const date = cells[0]?.textContent?.match(/(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s*\d{4}/i)?.[0];
          if (!date) return [];
          // The final column is the district's approved minutes, regardless of rowspans.
          return Array.from(cells[cells.length - 1]?.querySelectorAll<HTMLAnchorElement>("a[href]") || [])
            .filter((a) => /minutes/i.test(a.textContent || "") && /\.pdf(?:$|\?)/i.test(a.href))
            .map((a) => ({ date, special: /\bspecial\b/i.test(cells[0]?.textContent || ""), url: a.href }));
        }));
        for (const minute of minutes) {
          const host = new URL(minute.url).hostname;
          if (host !== "files.smartsites.parentsquare.com" && host !== "mvla.net" && host !== "www.mvla.net") continue;
          const date = parseMeetingDate(minute.date);
          const meeting = meetings.find((meeting) =>
            civicCalendarDay(parseMeetingDate(meeting.dateText!)) === civicCalendarDay(date) &&
            /\bspecial\b/i.test(meeting.meetingType) === minute.special
          );
          if (meeting && !meeting.documents.some((doc) => doc.url === minute.url)) meeting.documents.push({ type: "Minutes", label: "Approved board meeting minutes", url: minute.url });
        }
      } catch (error) {
        const message = `MVLA approved minutes source failed: ${error instanceof Error ? error.message : error}`;
        errors.push(message); log(message);
      }
    }
    if (options.downloadDocuments !== false) await downloadOfficialSiteDocuments(context, meetings, {
      outputDir: options.documentOutputDir, log, shouldStop: options.shouldStop,
      userAgent: IC_BOARD_USER_AGENT,
      documentFilter: (doc) => /\.pdf(?:$|\?)/i.test(doc.url)
    });
    for (const meeting of meetings) meeting.hasPdf = meeting.documents.some((doc) => /\.pdf(?:$|\?)/i.test(doc.url));
    return {
      source, scrapedAt: new Date().toISOString(), totalMeetingCount: meetings.length,
      currentAndUpcomingCount: meetings.filter((meeting) => meeting.status === "Upcoming").length,
      archivedCount: meetings.filter((meeting) => meeting.status !== "Upcoming").length,
      meetings, errors
    };
  } finally {
    await browser.close();
  }
}
