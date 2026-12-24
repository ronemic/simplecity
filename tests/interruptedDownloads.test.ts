import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { downloadOfficialSiteDocuments, isTransientOfficialDocumentError } from "@/lib/scraper/downloadDocuments";
import type { PrimeGovMeeting } from "@/lib/types";

test("a download cut off partway through is tried again", async (t) => {
  const file = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(200_000, 97)]);
  let requests = 0;
  const server = http.createServer((request, response) => {
    requests += 1;
    response.writeHead(200, { "content-type": "application/pdf", "content-length": file.length });
    if (requests > 1) return void response.end(file);
    response.write(file.subarray(0, 50_000));
    setTimeout(() => request.socket.destroy(), 50);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "simplecity-interrupted-"));
  t.after(async () => {
    server.close();
    await fs.rm(outputDir, { recursive: true, force: true });
  });

  const meeting = {
    title: "City Council", section: "Past Meetings", dateText: "12/1/2026", rowText: "",
    documents: [{
      type: "Minutes", label: "Minutes",
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/minutes.pdf`
    }]
  } as unknown as PrimeGovMeeting;
  const result = await downloadOfficialSiteDocuments(null, [meeting], {
    outputDir, minFreeBytes: 0, retryDelayMs: 0
  });

  assert.deepEqual(result, { downloaded: 1, failed: 0 });
  assert.equal(requests, 2);
  // Chromium's wording for the same failure, used for eSCRIBE documents.
  assert.equal(isTransientOfficialDocumentError(new Error("jsHandle.evaluate: TypeError: network error")), true);
});
