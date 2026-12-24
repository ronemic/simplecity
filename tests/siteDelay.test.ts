import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createSiteDelay } from "@/lib/scraper/siteDelay";
import { streamDownloadToTemp } from "@/lib/scraper/streamDownload";

// Timers can fire a hair early relative to Date.now().
const TOLERANCE_MS = 5;

test("parallel requests to one site start one interval apart", async () => {
  const wait = createSiteDelay(() => 60);
  const starts: number[] = [];
  const begin = Date.now();
  await Promise.all(["/a", "/b?x=1", "/c"].map(async (path) => {
    await wait(`https://city.example${path}`);
    starts.push(Date.now());
  }));
  assert.equal(starts.length, 3);
  // Measured from the first call, not from the previous start: on a busy machine
  // one start can be noticed late, which makes the gap to the next look short.
  assert.ok(starts[1] - begin >= 60 - TOLERANCE_MS);
  assert.ok(starts[2] - begin >= 120 - TOLERANCE_MS);
});

test("different sites do not wait for each other, and idle time counts", async () => {
  const wait = createSiteDelay(() => 200);
  const start = Date.now();
  await wait("https://one.example/");
  await wait("https://two.example/");
  assert.ok(Date.now() - start < 150);
  await new Promise((resolve) => setTimeout(resolve, 210));
  const resumed = Date.now();
  await wait("https://one.example/");
  assert.ok(Date.now() - resumed < 150);
});

test("the default is two seconds and a bad setting cannot disable it", async (t) => {
  const previous = process.env.SCRAPER_SITE_DELAY_MS;
  t.after(() => {
    if (previous === undefined) delete process.env.SCRAPER_SITE_DELAY_MS;
    else process.env.SCRAPER_SITE_DELAY_MS = previous;
  });
  for (const value of [undefined, "", "soon", "-1"]) {
    if (value === undefined) delete process.env.SCRAPER_SITE_DELAY_MS;
    else process.env.SCRAPER_SITE_DELAY_MS = value;
    const wait = createSiteDelay();
    await wait("https://city.example/");
    let finished = false;
    const second = wait("https://city.example/").then(() => { finished = true; });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(finished, false, `setting ${JSON.stringify(value)}`);
    if (value === undefined) {
      const start = Date.now();
      await second;
      assert.ok(Date.now() - start >= 1_800);
    }
  }
});

test("time spent queued does not use up a download's timeout", async (t) => {
  const previous = process.env.SCRAPER_SITE_DELAY_MS;
  // The timeout must stay shorter than the delay, but long enough that a busy
  // machine still finishes a tiny download within it.
  process.env.SCRAPER_SITE_DELAY_MS = "1500";
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "site-delay-"));
  t.after(async () => {
    if (previous === undefined) delete process.env.SCRAPER_SITE_DELAY_MS;
    else process.env.SCRAPER_SITE_DELAY_MS = previous;
    await fs.rm(directory, { recursive: true, force: true });
  });
  const starts: number[] = [];
  const download = (name: string) => streamDownloadToTemp(
    null, `https://queue.example/${name}`, path.join(directory, name),
    {
      totalTimeoutMs: 1_200,
      minFreeBytes: 0,
      fetchImpl: async () => {
        starts.push(Date.now());
        return new Response("%PDF-1.7");
      }
    }
  );
  const begin = Date.now();
  const files = await Promise.all([download("a"), download("b")]);
  await Promise.all(files.map((file) => file.cleanup()));
  assert.ok(starts[1] - begin >= 1_500 - TOLERANCE_MS);
});
