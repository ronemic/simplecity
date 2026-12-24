import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEastPaloAltoDocumentFetch, eastPaloAltoViewerPdfUrl, fetchOfficialPage } from "@/lib/sources/east-palo-alto";
import { streamDownloadToTemp } from "@/lib/scraper/streamDownload";

const agenda = "https://cityofepa.granicus.com/AgendaViewer.php?view_id=1&event_id=368";
const pdf = "https://granicus_production_attachments.s3.amazonaws.com/cityofepa/agenda.pdf";
const viewer = `https://docs.google.com/gview?url=${encodeURIComponent(pdf)}&embedded=true`;

test("downloads the official PDF behind a Granicus Google viewer redirect", async () => {
  const requests: string[] = [];
  const fetcher = createEastPaloAltoDocumentFetch(async (input, init) => {
    const url = String(input);
    requests.push(url);
    assert.equal(init?.redirect, "manual");
    if (url === agenda) return new Response(null, { status: 302, headers: { location: viewer } });
    assert.equal(url, pdf);
    return new Response("%PDF-official-agenda", { headers: { "content-type": "application/pdf" } });
  });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "epa-viewer-test-"));
  try {
    const transfer = await streamDownloadToTemp(null, agenda, path.join(dir, "agenda.pdf"), {
      fetchImpl: fetcher, minFreeBytes: 0
    });
    try {
      assert.equal(await fs.readFile(transfer.tempPath, "utf8"), "%PDF-official-agenda");
      assert.deepEqual(requests, [agenda, pdf]);
    } finally { await transfer.cleanup(); }
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test("viewer extraction accepts only official East Palo Alto PDF locations", () => {
  assert.equal(eastPaloAltoViewerPdfUrl(viewer), pdf);
  for (const target of ["https://example.com/cityofepa/agenda.pdf",
    "https://granicus_production_attachments.s3.amazonaws.com/othercity/agenda.pdf",
    "http://granicus_production_attachments.s3.amazonaws.com/cityofepa/agenda.pdf",
    "https://127.0.0.1/agenda.pdf"]) {
    assert.equal(eastPaloAltoViewerPdfUrl(`https://docs.google.com/gview?url=${encodeURIComponent(target)}`), null);
  }
});

test("rejects a viewer pointing outside official city PDFs", async () => {
  const fetcher = createEastPaloAltoDocumentFetch(async () => new Response(null, {
    status: 302, headers: { location: "https://docs.google.com/gview?url=https://example.com/agenda.pdf" }
  }));
  await assert.rejects(fetcher(agenda), /did not identify an official city PDF/);
});

test("the listing page is requested again when its connection drops partway through", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let requests = 0;
  globalThis.fetch = (async () => {
    requests += 1;
    if (requests > 1) return new Response("<table>meetings</table>");
    return new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError("terminated")); }
    }));
  }) as typeof fetch;

  assert.equal(await fetchOfficialPage("https://epa.example/agendas"), "<table>meetings</table>");
  assert.equal(requests, 2);
});
