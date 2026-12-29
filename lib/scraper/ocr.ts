import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { hasUsableOfficialDocumentText } from "@/lib/scraper/documentUsability";
import { cleanPdfText, isLikelyReadablePdfText } from "@/lib/scraper/pdfText";
import type { PrimeGovDocument } from "@/lib/types";

const run = promisify(execFile);

const OCR_DOCUMENT_TYPES = new Set(["Minutes", "Accessible Minutes"]);
const MAX_OCR_PAGES = 60;
const RENDER_TIMEOUT_MS = 180_000;
const PAGE_TIMEOUT_MS = 90_000;
const MIN_OCR_CHARACTERS = 200;

let toolsAvailable: Promise<boolean> | null = null;

function runningLineKey(line: string) {
  return line.replace(/\s+\d{1,3}\s*$/, "").replace(/\s+/g, " ").trim().toLowerCase();
}

const PAGE_EDGE_LINES = 3;

function edgeLineIndexes(lines: string[]) {
  const nonEmpty = lines.flatMap((line, index) => (line.trim() ? [index] : []));
  return new Set([
    ...nonEmpty.slice(0, PAGE_EDGE_LINES),
    ...nonEmpty.slice(-PAGE_EDGE_LINES)
  ]);
}

/**
 * OCR reads page furniture as body text. LASD stamps every page with a footer
 * and page number ("Minutes are DRAFT ... September 14, 2026 4"), which lands
 * mid-sentence when a vote spans a page break. Drop header/footer lines that
 * repeat across most pages, and bare page numbers. Only the first and last few
 * lines of a page are considered, so repeated body lines such as "Voting
 * results: Unanimously approved" are kept.
 */
export function stripRunningPageLines(pages: string[]) {
  const pageLines = pages.map((page) => page.split("\n"));
  const pageCounts = new Map<string, number>();
  for (const lines of pageLines) {
    const keys = new Set(
      [...edgeLineIndexes(lines)].map((index) => runningLineKey(lines[index])).filter((key) => key.length >= 12)
    );
    for (const key of keys) pageCounts.set(key, (pageCounts.get(key) || 0) + 1);
  }
  // Real page furniture is on (nearly) every page; a body line that happens to
  // start several pages must not qualify.
  const minimumPages = Math.max(3, Math.ceil(pages.length * 0.8));
  return pageLines.map((lines) => {
    const edges = edgeLineIndexes(lines);
    return lines
      .filter((line, index) => {
        if (!edges.has(index)) return true;
        if (/^\s*(?:page\s+)?\d{1,3}(?:\s+of\s+\d{1,3})?\s*$/i.test(line)) return false;
        return (pageCounts.get(runningLineKey(line)) || 0) < minimumPages;
      })
      .join("\n");
  });
}

function ocrToolsAvailable() {
  toolsAvailable ??= Promise.all([
    run("gs", ["--version"], { timeout: 10_000 }),
    run("tesseract", ["--version"], { timeout: 10_000 })
  ]).then(() => true, () => false);
  return toolsAvailable;
}

/**
 * Some bodies (Los Altos School District) publish minutes as scanned images,
 * so the PDF has no text layer. Render each page with Ghostscript and read it
 * with tesseract. Returns null when the scan yields no readable text.
 */
export async function ocrPdfText(localPath: string, maxPages = MAX_OCR_PAGES) {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "simplecity-ocr-"));
  try {
    await run(
      "gs",
      [
        "-q",
        "-dNOPAUSE",
        "-dBATCH",
        "-dSAFER",
        "-sDEVICE=pnggray",
        "-r300",
        "-dFirstPage=1",
        `-dLastPage=${maxPages}`,
        `-sOutputFile=${path.join(workDir, "page-%03d.png")}`,
        localPath
      ],
      { timeout: RENDER_TIMEOUT_MS }
    );
    const pages = (await fs.readdir(workDir)).filter((name) => name.endsWith(".png")).sort();
    const texts: string[] = [];
    for (const page of pages) {
      const { stdout } = await run("tesseract", [path.join(workDir, page), "-"], {
        timeout: PAGE_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024
      });
      texts.push(stdout);
    }
    const text = cleanPdfText(stripRunningPageLines(texts).join("\n\n"));
    if (text.length < MIN_OCR_CHARACTERS || !isLikelyReadablePdfText(text)) return null;
    return { pages: pages.length, text };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}

/** Scanned agenda attachments only need enough text for item context. */
export const MAX_ATTACHMENT_OCR_PAGES = 10;

export type ScannedDocumentOcrOptions = {
  log?: (message: string) => void;
  shouldStop?: () => boolean;
  /**
   * Also read scanned agenda-item attachments (staff reports, certificates,
   * warrant lists). Off by default: attachment text feeds the summary source
   * hash, so turning it on re-summarizes every meeting with a scanned
   * attachment. Enable it per jurisdiction.
   */
  includeAgendaItemAttachments?: boolean;
};

/**
 * Signed minutes can be scanned pages plus a signature page with real text, so
 * the file as a whole looks readable. Typed minutes hold far more per page.
 */
const MIN_MINUTES_CHARACTERS_PER_PAGE = 200;

function isMostlyScannedMinutes(document: PrimeGovDocument) {
  return (
    OCR_DOCUMENT_TYPES.has(document.type) &&
    (document.extractedText || "").length < (document.pageCount || 0) * MIN_MINUTES_CHARACTERS_PER_PAGE
  );
}

function needsOcr(document: PrimeGovDocument) {
  return (
    !document.downloadError &&
    /\.pdf$/i.test(document.localPath || "") &&
    (isMostlyScannedMinutes(document) ||
      (document.isScanned && !hasUsableOfficialDocumentText(document)))
  );
}

function isAgendaItemAttachment(document: PrimeGovDocument) {
  return Boolean(document.isAgendaItemAttachment) || document.type === "Attachment";
}

/**
 * OCR downloaded PDFs that have no usable text layer: minutes always, and
 * agenda-item attachments when asked. Run this after archived extractions are
 * restored so each scan is read once, not every run.
 */
export async function ocrScannedDocumentsForMeetings(
  meetings: { documents: PrimeGovDocument[]; items?: { attachments?: PrimeGovDocument[] | null }[] | null }[],
  options: ScannedDocumentOcrOptions = {}
) {
  const log = options.log || (() => undefined);
  const wanted = (document: PrimeGovDocument) =>
    OCR_DOCUMENT_TYPES.has(document.type) ||
    (Boolean(options.includeAgendaItemAttachments) && isAgendaItemAttachment(document));
  // Item attachments may be separate copies of a meeting document; update every
  // copy of a URL so the item context and the stored document agree.
  const copiesByUrl = new Map<string, PrimeGovDocument[]>();
  for (const meeting of meetings) {
    const documents = [
      ...meeting.documents,
      ...(meeting.items || []).flatMap((item) => item.attachments || [])
    ];
    for (const document of documents) {
      if (!wanted(document) || !needsOcr(document)) continue;
      const copies = copiesByUrl.get(document.url) || [];
      if (!copies.includes(document)) copies.push(document);
      copiesByUrl.set(document.url, copies);
    }
  }
  if (copiesByUrl.size === 0) return 0;
  const minutesCount = [...copiesByUrl.values()].filter((copies) => copies.some((doc) => OCR_DOCUMENT_TYPES.has(doc.type))).length;
  const attachmentCount = copiesByUrl.size - minutesCount;
  const description = [
    minutesCount ? `${minutesCount} scanned minutes document(s)` : "",
    attachmentCount ? `${attachmentCount} scanned agenda attachment(s)` : ""
  ].filter(Boolean).join(" and ");
  if (!(await ocrToolsAvailable())) {
    log(`Skipping OCR for ${description}: Ghostscript and tesseract are not installed.`);
    return 0;
  }

  const results = new Map<string, Awaited<ReturnType<typeof ocrPdfText>>>();
  let recovered = 0;
  for (const [url, copies] of copiesByUrl) {
    if (options.shouldStop?.()) break;
    const isMinutes = copies.some((doc) => OCR_DOCUMENT_TYPES.has(doc.type));
    const localPath = copies.find((doc) => doc.localPath)?.localPath as string;
    if (!results.has(localPath)) {
      try {
        results.set(localPath, await ocrPdfText(localPath, isMinutes ? MAX_OCR_PAGES : MAX_ATTACHMENT_OCR_PAGES));
      } catch (error) {
        log(`OCR failed for ${url}: ${error instanceof Error ? error.message : "Unknown OCR error"}`);
        results.set(localPath, null);
      }
    }
    const result = results.get(localPath);
    if (!result) continue;
    // Real text is more exact than OCR, so replace it only when OCR finds much more.
    if (copies.some((document) => result.text.length < 2 * (document.extractedText || "").length)) continue;
    for (const document of copies) {
      document.extractedText = result.text;
      document.extractionCharacterCount = result.text.length;
      document.isScanned = false;
    }
    recovered += 1;
    log(`OCR read ${result.text.length} characters from ${result.pages} page(s) of ${url}.`);
  }
  return recovered;
}
