import { createHash } from "node:crypto";
import { chromium, type Page } from "playwright";
import type { JurisdictionConfig } from "@/lib/config/jurisdictions";
import type { AgendaItem, PrimeGovMeeting, ScrapePortalResult } from "@/lib/types";
import type { ScrapePortalOptions } from "@/lib/scraper/primegov";
import { downloadOfficialSiteDocuments } from "@/lib/scraper/downloadDocuments";
import { getMeetingWindow, filterMeetingsToWindow } from "@/lib/utils/meetingWindow";
import { civicCalendarDay, parseMeetingDate } from "@/lib/utils/date";
import { waitForSite } from "@/lib/scraper/siteDelay";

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

export type IcBoardItemRow = {
  url: string;
  number: string;
  title: string;
  type: string;
  summary?: string;
  funding?: string;
  recommendation?: string;
  /** The numbered heading the item sits under, such as "Closed Session Agenda at 6:00 p.m.". */
  section?: string;
};

/**
 * Section headings by number ("4" -> "Closed Session Agenda at 6:00 p.m."), read
 * from the agenda text, where each heading is its own "4.0<TAB>Title" line.
 */
export function icBoardSectionTitles(agendaText: string) {
  const sections = new Map<string, string>();
  for (const line of agendaText.split("\n")) {
    const match = line.match(/^\s*(\d+)\.0\s+(.+?)\s*$/);
    if (!match) continue;
    const title = match[2].split("\t")[0].trim();
    if (title && !sections.has(match[1])) sections.set(match[1], title);
  }
  return sections;
}

export function icBoardItem(meeting: PrimeGovMeeting, row: IcBoardItemRow): AgendaItem {
  const recommendation = (row.recommendation || "").replace(/^Recommendation:\s*/i, "").trim();
  return {
    externalId: `${meeting.externalId}:item:${createHash("sha256").update(row.url).digest("hex").slice(0, 20)}`,
    agendaNumber: row.number || null, title: row.title,
    // The section tells the model and the status rules where the item is taken
    // up: a closed-session item is never a public vote.
    itemType: [row.section, row.type].filter(Boolean).join(" — ") || null,
    fileNumber: null, action: null, result: null, sourceUrl: row.url,
    recommendedAction: recommendation || null,
    legislationText: [row.summary, row.funding, row.recommendation].filter(Boolean).join("\n\n") || null,
    // The prompt's per-item block reads rowText, not legislationText. Without the
    // item's own summary there, the only item-specific text is the first linked
    // attachment, and later items fall outside the meeting-wide agenda excerpt.
    rowText: [[row.number, row.title, row.type].filter(Boolean).join(" "), row.summary, row.funding]
      .filter(Boolean).join("\n"),
    attachments: []
  };
}

const PULLED_ITEM_PREFIX =
  /^\s*(?:[([]\s*(?:pulled|withdrawn|removed)\b[^)\]]{0,40}[)\]]|(?:pulled|withdrawn|removed)(?:\s+(?:by|from)\s+(?:the\s+)?(?:staff|agenda|board|superintendent|district))?\s*[:\-–—])/i;

/** Agenda items staff took off the agenda after posting it ("PULLED BY STAFF: …"). */
export function isPulledIcBoardItemTitle(title: string) {
  return PULLED_ITEM_PREFIX.test(title);
}

/**
 * ic-Board stores a separate copy of a document for every item it is attached
 * to, so one overview memo shared by several items appears under different
 * URLs with the same file name. It is not specific to any one of those items;
 * listing it first made it the item's leading "supporting report" and carried
 * other items' content into the card. Keep it attached, after the item's own
 * documents.
 */
export function orderIcBoardItemAttachments(items: AgendaItem[]) {
  const label = (doc: { label?: string | null }) => (doc.label || "").replace(/\s+/g, " ").trim().toLowerCase();
  const itemsByLabel = new Map<string, Set<string>>();
  for (const item of items) {
    for (const doc of item.attachments || []) {
      const key = label(doc);
      if (!key) continue;
      if (!itemsByLabel.has(key)) itemsByLabel.set(key, new Set());
      itemsByLabel.get(key)!.add(item.externalId);
    }
  }
  const shared = (doc: { label?: string | null }) => (itemsByLabel.get(label(doc))?.size || 0) > 1;
  for (const item of items) {
    const attachments = item.attachments || [];
    item.attachments = [...attachments.filter((doc) => !shared(doc)), ...attachments.filter(shared)];
  }
}

export function icBoardAgendaSkippedError(meeting: Pick<PrimeGovMeeting, "title" | "dateText">, reason: string) {
  return `Agenda ingestion incomplete for ${meeting.title} (${meeting.dateText}): the ic-Board agenda could not be read and the meeting was left unchanged: ${reason}`;
}

export type IcBoardMinutesRow = { date: string; rowText: string; special: boolean; url: string };

/**
 * The meeting a row of MVLA's minutes table records, or null when the date
 * does not identify exactly one meeting. Guessing would attach one meeting's
 * votes to another.
 */
export function icBoardMinutesMeeting(meetings: PrimeGovMeeting[], minute: IcBoardMinutesRow) {
  const day = civicCalendarDay(parseMeetingDate(minute.date));
  if (!day) return null;
  const type = (meeting: PrimeGovMeeting) => `${meeting.meetingType || ""} ${meeting.title || ""}`;
  let candidates = meetings.filter((meeting) =>
    civicCalendarDay(parseMeetingDate(meeting.dateText)) === day &&
    /\bspecial\b/i.test(type(meeting)) === minute.special
  );
  if (candidates.length > 1) {
    // Closed sessions are reported out in the open meeting's minutes.
    const open = candidates.filter((meeting) => !/\bclosed\b/i.test(type(meeting)));
    if (open.length) candidates = open;
  }
  if (candidates.length > 1) {
    // "Study Session & Meeting" rows record the business meeting; a row naming
    // only a study session records the study session.
    const rowLabel = minute.rowText.replace(/board of trustees/gi, "");
    const studyOnly = /\bstudy session\b/i.test(rowLabel) && !/\bmeeting\b/i.test(rowLabel);
    const preferred = candidates.filter((meeting) => /\bstudy session\b/i.test(type(meeting)) === studyOnly);
    if (preferred.length) candidates = preferred;
  }
  return candidates.length === 1 ? candidates[0] : null;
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
  await waitForSite(url);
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
      await waitForSite(source);
      await Promise.all([
        page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 30_000 }),
        page.locator('select[id$="_ddlMeetings"]').selectOption(fiscalYear)
      ]);
      await page.evaluate("globalThis.__name = (value) => value");
      rows.push(...await listingRows(page));
    }
    let meetings = normalizeIcBoardRows(rows, { ...jurisdiction, sourceUrl: source });
    if (!options.allVisible) meetings = filterMeetingsToWindow(meetings, options);
    meetings.sort((a, b) => (parseMeetingDate(b.dateText!) || "").localeCompare(parseMeetingDate(a.dateText!) || ""));
    if (options.limit) meetings = meetings.slice(0, options.limit);
    if (!meetings.length) throw new Error("ic-Board found no published meetings in the configured date window.");
    log(`Found ${meetings.length} published ${jurisdiction.name} meeting(s).`);
    const errors: string[] = [];
    const readMeetings: PrimeGovMeeting[] = [];
    for (const [index, meeting] of meetings.entries()) {
      if (options.shouldStop?.()) {
        // Unread meetings have no agenda; returning them would let an empty
        // record replace a good stored one. They are read on the next run.
        log(`Run deadline reached; ${meetings.length - index} ic-Board meeting(s) were not read and are left unchanged.`);
        break;
      }
      try {
        await readIcBoardAgenda(page, meeting, source, options.enrichDetails !== false, log);
        readMeetings.push(meeting);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (meeting.status === "Cancelled") {
          // A cancelled meeting often has no agenda; it is still worth listing.
          log(`Cancelled ic-Board meeting ${meeting.dateText} (${meeting.title}) has no readable agenda: ${reason}`);
          readMeetings.push(meeting);
          continue;
        }
        // One agenda that is not posted yet, or a page that fails, must not
        // discard every other meeting in the run. The wording matches the
        // results-coverage gate, so a skipped agenda still fails a gated run.
        const message = icBoardAgendaSkippedError(meeting, reason);
        errors.push(message);
        log(message);
      }
    }
    if (!readMeetings.length && errors.length) {
      throw new Error(`ic-Board could not read any agenda in the window. ${errors.join(" ")}`);
    }
    meetings = readMeetings;

    if (jurisdiction.meetingsUrl && meetings.length && !options.shouldStop?.()) {
      try {
        await open(page, jurisdiction.meetingsUrl);
        const minutes = await page.evaluate(() => Array.from(document.querySelectorAll("tr")).flatMap((row) => {
          const cells = row.querySelectorAll("td");
          const rowText = (cells[0]?.textContent || "").replace(/\s+/g, " ").trim();
          const date = rowText.match(/(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s*\d{4}/i)?.[0];
          if (!date) return [];
          // The final column is the district's approved minutes, regardless of rowspans.
          return Array.from(cells[cells.length - 1]?.querySelectorAll<HTMLAnchorElement>("a[href]") || [])
            .filter((a) => /minutes/i.test(a.textContent || "") && /\.pdf(?:$|\?)/i.test(a.href))
            .map((a) => ({ date, rowText, special: /\bspecial\b/i.test(rowText), url: a.href }));
        }));
        for (const minute of minutes) {
          const host = new URL(minute.url).hostname;
          if (host !== "files.smartsites.parentsquare.com" && host !== "mvla.net" && host !== "www.mvla.net") continue;
          const meeting = icBoardMinutesMeeting(meetings, minute);
          if (!meeting) {
            if (meetings.some((candidate) => civicCalendarDay(parseMeetingDate(candidate.dateText)) === civicCalendarDay(parseMeetingDate(minute.date)))) {
              log(`Minutes for "${minute.rowText}" match more than one or none of that day's meetings; not attached: ${minute.url}`);
            }
            continue;
          }
          if (!meeting.documents.some((doc) => doc.url === minute.url)) meeting.documents.push({ type: "Minutes", label: "Approved board meeting minutes", url: minute.url });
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

async function readIcBoardAgenda(
  page: Page,
  meeting: PrimeGovMeeting,
  source: string,
  enrichDetails: boolean,
  log: (message: string) => void
) {
  await open(page, meeting.sourceUrl!);
  await page.waitForSelector('.agenda-row-rootitem a[href*="public_itemview.aspx"]', { state: "attached", timeout: 20_000 });
  const printLink = await page.locator('a[href*="agenda_print.aspx"]').first().getAttribute("href");
  if (enrichDetails) {
    if (!printLink) throw new Error("the detailed agenda link is missing.");
    await open(page, icBoardPrintUrl(printLink, source));
  }
  const agenda = await page.evaluate(() => ({
    text: document.body.innerText,
    rows: Array.from(document.querySelectorAll<HTMLAnchorElement>('.agenda-row-rootitem a[href*="public_itemview.aspx"]')).map((a) => {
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
  if (!agenda.rows.length) throw new Error("the agenda item inventory is missing.");
  const items: AgendaItem[] = [];
  const documents: PrimeGovMeeting["documents"] = [];
  const pulled: string[] = [];
  const sections = icBoardSectionTitles(agenda.text);
  for (const row of agenda.rows) {
    if (isPulledIcBoardItemTitle(row.title)) {
      // Staff removed it after posting; the Board will not act on it.
      pulled.push(`${row.number} ${row.title}`.trim());
      continue;
    }
    const item = icBoardItem(meeting, { ...row, section: sections.get(row.number.split(".")[0]) });
    if (items.some((existing) => existing.externalId === item.externalId)) continue;
    for (const attachment of row.attachments) {
      if (new URL(attachment.url).origin !== new URL(source).origin || !/\.pdf(?:$|\?)/i.test(attachment.url)) continue;
      if (item.attachments!.some((doc) => doc.url === attachment.url)) continue;
      const doc = { ...attachment, type: "Attachment" as const, agendaItemNumber: item.agendaNumber, agendaItemTitle: item.title, parentDocumentUrl: item.sourceUrl, isAgendaItemAttachment: true };
      item.attachments!.push(doc);
      if (!documents.some((existing) => existing.url === doc.url)) documents.push(doc);
    }
    items.push(item);
  }
  orderIcBoardItemAttachments(items);
  meeting.htmlAgendaText = agenda.text;
  meeting.hasHtmlAgenda = true;
  meeting.agendaItemInventoryComplete = true;
  meeting.items = items;
  meeting.documents.push(
    { type: "HTML Agenda", label: "Official agenda", url: page.url(), extractedText: agenda.text, extractionCharacterCount: agenda.text.length },
    ...documents
  );
  if (pulled.length) {
    const note = `Left out ${pulled.length} item(s) pulled from the agenda: ${pulled.join("; ")}.`;
    meeting.extractionNotes = [...(meeting.extractionNotes || []), note];
    log(`${meeting.dateText}: ${note}`);
  }
  log(`Read ${meeting.items.length} agenda items for ${meeting.dateText}.`);
}
