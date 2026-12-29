import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { ocrScannedDocumentsForMeetings, stripRunningPageLines } from "@/lib/scraper/ocr";
import { extractPdfTextForMeetings } from "@/lib/scraper/pdfText";
import type { PrimeGovDocument } from "@/lib/types";

const run = promisify(execFile);
const ocrTools = Promise.all([run("gs", ["--version"]), run("tesseract", ["--version"])]).then(() => true, () => false);

const footer = (page: number) =>
  `Minutes are DRAFT and will be approved at the Board meeting on September 14, 2026 ${page}`;

test("running page footers and page numbers are removed from OCR'd minutes", () => {
  // Real shape from los-altos-school-district scanned minutes.
  const pages = [
    `Regular Meeting of the Board of Trustees\nMotion made by: Stella Kam\nMotion seconded by: Bryan Johnson\n${footer(1)}`,
    `Voting results: Unanimously approved\nYes: Vaishali Sirkay, Brandon Stroy\n\nE. CONSENT CALENDAR\n${footer(2)}`,
    `Voting results: Unanimously approved\nYes: Vaishali Sirkay, Brandon Stroy\n\nG. COMMUNITY COMMENTS\n${footer(3)}\n4`
  ];
  const stripped = stripRunningPageLines(pages).join("\n");

  assert.ok(!/Minutes are DRAFT/.test(stripped));
  assert.ok(!/^4$/m.test(stripped));
  // Repeated body lines are not page furniture.
  assert.equal(stripped.match(/Voting results: Unanimously approved/g)?.length, 2);
  assert.ok(stripped.includes("Motion seconded by: Bryan Johnson"));
});

test("short documents keep lines that merely repeat on two pages", () => {
  const pages = ["Board of Trustees\nItem one approved", "Board of Trustees\nItem two approved"];
  assert.deepEqual(stripRunningPageLines(pages), pages);
});

async function scannedPdf(dir: string) {
  // pdfimage8 rasterizes the page, so the PDF has no text layer, like a scan.
  const source = path.join(dir, "page.ps");
  const output = path.join(dir, "scanned.pdf");
  await fs.writeFile(source, [
    "%!PS", "/Helvetica findfont 20 scalefont setfont",
    "72 700 moveto (CERTIFICATE OF ELECTION RESULTS) show",
    "72 610 moveto (Mountain View Los Altos Union High School District) show",
    "72 580 moveto (Total ballots counted in Trustee Area 3: 18,452.) show",
    "72 670 moveto (Trustee Area 3: Thida Cornes was elected on November 3, 2026.) show",
    "72 640 moveto (The Registrar of Voters certifies the canvass of all ballots cast.) show",
    "showpage"
  ].join("\n"));
  await run("gs", ["-q", "-dNOPAUSE", "-dBATCH", "-dSAFER", "-sDEVICE=pdfimage8", "-r150", `-sOutputFile=${output}`, source]);
  return output;
}

test("scanned agenda attachments are read only when the jurisdiction opts in", async (t) => {
  if (!(await ocrTools)) return t.skip("Ghostscript and tesseract are not installed.");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "simplecity-ocr-test-"));
  try {
    const localPath = await scannedPdf(dir);
    const meeting = () => {
      const attachment: PrimeGovDocument = {
        type: "Attachment", label: "Certificates.pdf", url: "https://example.test/Attachments/cert.pdf",
        localPath, isScanned: true, isAgendaItemAttachment: true
      };
      // The item keeps its own copy of the document, as after a database restore.
      return { documents: [attachment], items: [{ attachments: [{ ...attachment }] }] };
    };

    const optedOut = meeting();
    assert.equal(await ocrScannedDocumentsForMeetings([optedOut]), 0);
    assert.equal(optedOut.documents[0].extractedText, undefined);

    const optedIn = meeting();
    assert.equal(await ocrScannedDocumentsForMeetings([optedIn], { includeAgendaItemAttachments: true }), 1);
    for (const document of [optedIn.documents[0], optedIn.items[0].attachments[0]]) {
      assert.match(document.extractedText || "", /Thida Cornes was elected/);
      assert.equal(document.isScanned, false);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("minutes whose pages are mostly scans are read even when a page has text", async (t) => {
  if (!(await ocrTools)) return t.skip("Ghostscript and tesseract are not installed.");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "simplecity-ocr-test-"));
  try {
    // MVLA's signed minutes: scanned pages, then a signature page with real text.
    const source = path.join(dir, "signature.ps");
    const signature = path.join(dir, "signature.pdf");
    const signed = path.join(dir, "signed.pdf");
    await fs.writeFile(source, [
      "%!PS", "/Helvetica findfont 14 scalefont setfont",
      "72 700 moveto (Signature: Thida Cornes, October 22, 2026. Agreement completed.) show", "showpage"
    ].join("\n"));
    const toPdf = (output: string, inputs: string[]) =>
      run("gs", ["-q", "-dNOPAUSE", "-dBATCH", "-dSAFER", "-sDEVICE=pdfwrite", `-sOutputFile=${output}`, ...inputs]);
    await toPdf(signature, [source]);
    await toPdf(signed, [await scannedPdf(dir), signature]);

    const read = async (type: PrimeGovDocument["type"], localPath: string) => {
      const document: PrimeGovDocument = { type, label: type, url: `https://example.test/${type}.pdf`, localPath };
      await extractPdfTextForMeetings([{ documents: [document] }]);
      const before = document.extractedText;
      await ocrScannedDocumentsForMeetings([{ documents: [document] }]);
      return { before, after: document.extractedText };
    };

    const minutes = await read("Minutes", signed);
    assert.match(minutes.before || "", /^Signature: Thida Cornes/);
    assert.match(minutes.after || "", /Thida Cornes was elected[\s\S]*Agreement completed/);

    // Short minutes that are all text, and agendas, keep the text they have.
    for (const kept of [await read("Minutes", signature), await read("Agenda", signed)]) {
      assert.match(kept.before || "", /Agreement completed/);
      assert.equal(kept.after, kept.before);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
