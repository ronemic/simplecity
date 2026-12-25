import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPOSITORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Runs before the script. It answers every request itself and prints what the
// script asked for, so nothing can reach a database or the email service.
const FAKE_NETWORK = `
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json" }
});
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? input.href);
  const table = url.pathname.split("/").pop();
  const method = init.method || "GET";
  console.log("REQUEST " + JSON.stringify({
    host: url.hostname, table, method, createdAt: url.searchParams.getAll("created_at"),
    body: method === "PATCH" ? JSON.parse(init.body) : null
  }));
  if (url.hostname === "api.resend.com") return json({ id: "message-1" });
  if (!url.hostname.endsWith(".example")) throw new Error("Blocked request to " + url.hostname);
  if (method !== "GET") return new Response(null, { status: 204 });
  if (table === "email_subscribers") return json([{
    id: "subscriber-1", email: "resident@example.com", status: "active", unsubscribe_token: "token",
    created_at: "2026-01-01T00:00:00Z",
    email_subscriptions: [{
      id: "subscription-1", jurisdiction_slug: "goleta", frequency: "weekly",
      last_digest_sent_at: "2026-01-05T17:00:00Z"
    }]
  }]);
  if (process.env.FAKE_AREA_DOWN) return json({ message: "database down" }, 400);
  if (table !== "summary_cards") return json([]);
  const meetingDate = new Date(Date.now() + 86400000).toISOString();
  return json([{
    id: "00000000-0000-4000-8000-000000000001", agenda_item: "Housing plan", jurisdiction_slug: "goleta",
    what_is_happening: "Housing vote", why_it_matters: "Rents", who_it_affects: [], category_tags: ["Housing"],
    status: "Upcoming vote", is_published: true, created_at: "2026-02-01T00:00:00Z",
    meetings: { id: "meeting-1", title: "City Council", status: "Upcoming", meeting_datetime: meetingDate }
  }]);
};`;

type FakeRequest = {
  host: string;
  table: string;
  method: string;
  createdAt: string[];
  body: Record<string, string> | null;
};

function runDigest(args: string[], env: Record<string, string> = {}) {
  // An empty working directory, so no .env file is loaded.
  const cwd = mkdtempSync(path.join(os.tmpdir(), "simplecity-digest-"));
  try {
    const result = spawnSync(process.execPath, [
      "--import", import.meta.resolve("tsx/esm"),
      "--import", `data:text/javascript,${encodeURIComponent(FAKE_NETWORK)}`,
      path.join(REPOSITORY, "scripts/send-weekly-digests.ts"),
      ...args
    ], {
      cwd,
      encoding: "utf8",
      timeout: 60_000,
      env: {
        NODE_ENV: "test",
        PATH: process.env.PATH,
        TSX_TSCONFIG_PATH: path.join(REPOSITORY, "tsconfig.json"),
        NEXT_PUBLIC_APP_URL: "https://simplecity.example",
        RESEND_API_KEY: "test",
        RESEND_FROM_EMAIL: "SimpleCity <digest@simplecity.example>",
        ...Object.fromEntries(["", "SAN_MATEO_CITY_", "SANTA_BARBARA_REGION_"].flatMap((prefix) => [
          [`NEXT_PUBLIC_${prefix}SUPABASE_URL`, "https://database.example"],
          [`NEXT_PUBLIC_${prefix}SUPABASE_ANON_KEY`, "anon"],
          [`${prefix}SUPABASE_SERVICE_ROLE_KEY`, "service"]
        ])),
        ...env
      }
    });
    const requests = result.stdout.split("\n")
      .filter((line) => line.startsWith("REQUEST "))
      .map((line) => JSON.parse(line.slice("REQUEST ".length)) as FakeRequest);
    return { requests, output: `${result.stdout}\n${result.stderr}` };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("a digest stops where the next one starts, so a card saved meanwhile is mailed once", () => {
  const { requests, output } = runDigest([]);
  const saved = requests.find(
    ({ table, method }) => table === "email_subscriptions" && method === "PATCH"
  )?.body?.last_digest_sent_at;
  assert.ok(saved, output);

  const windows = requests.filter(({ createdAt }) => createdAt.length > 0);
  assert.deepEqual(windows.map(({ table }) => table).sort(), ["decision_outcomes", "summary_cards"]);
  for (const { createdAt } of windows) {
    assert.deepEqual(createdAt, ["gt.2026-01-05T17:00:00Z", `lte.${saved}`]);
  }
});

test("a dry run writes nothing, even when an area cannot be read", () => {
  const { requests, output } = runDigest(["--dry-run"], { FAKE_AREA_DOWN: "1" });
  assert.match(output, /Failures: 1/);
  assert.deepEqual(requests.filter(({ method }) => method !== "GET"), []);
});
