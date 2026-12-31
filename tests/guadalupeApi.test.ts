import assert from "node:assert/strict";
import test from "node:test";
import { fetchGuadalupeDocumentPage } from "@/lib/sources/guadalupe";

const url = "https://cityofguadalupe.org/wp-json/wp/v2/lsvrdocument?page=2";
const posts = [{ id: 123, date: "2026-11-24T10:00:00", title: { rendered: "CC Agenda 11-24-2026" } }];

test("retries an HTTP 200 HTML response before accepting the official document inventory", async () => {
  let attempts = 0;
  const logs: string[] = [];
  const result = await fetchGuadalupeDocumentPage(url, {
    retryDelayMs: 0,
    log: (message) => logs.push(message),
    fetchImpl: async (target, init) => {
      assert.equal(target, url);
      assert.equal(new Headers(init?.headers).get("accept"), "application/json");
      assert.equal(new Headers(init?.headers).has("user-agent"), false);
      assert.equal(init?.cache, "no-store");
      attempts += 1;
      return attempts === 1
        ? new Response("<!DOCTYPE html><title>Temporarily unavailable</title>", { headers: { "content-type": "text/html" } })
        : new Response(JSON.stringify(posts), { headers: { "content-type": "application/json", "x-wp-totalpages": "3" } });
    }
  });
  assert.deepEqual(result, { posts, totalPages: 3 });
  assert.equal(attempts, 2);
  assert.equal(logs.length, 1);
});

test("retries transient HTTP failures and invalid payloads within the same bounded request", async () => {
  let attempts = 0;
  const result = await fetchGuadalupeDocumentPage(url, {
    retryDelayMs: 0,
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) return new Response("Unavailable", { status: 503 });
      if (attempts === 2) return new Response(JSON.stringify({ message: "temporary error" }));
      return new Response("[]");
    }
  });
  assert.deepEqual(result, { posts: [], totalPages: 1 });
  assert.equal(attempts, 3);
});

test("reports persistent non-JSON responses after four attempts per official route without inventing an empty inventory", async () => {
  let attempts = 0;
  await assert.rejects(fetchGuadalupeDocumentPage(url, {
    retryDelayMs: 0,
    fetchImpl: async () => {
      attempts += 1;
      return new Response("<!DOCTYPE html><title>Maintenance</title>", { headers: { "content-type": "text/html" } });
    }
  }), /Guadalupe document API returned invalid JSON \(HTTP 200, Content-Type: text\/html\)/);
  assert.equal(attempts, 8);
});

test("recovers an inaccessible rewrite route through the equivalent official API with all filters and pagination intact", async () => {
  const target = `${url}&categories=9%2C35%2C17&after=2026-09-10T07%3A00%3A00&per_page=100&_fields=id%2Cdate%2Clink%2Ctitle%2Ccategories%2Cmeta_box`;
  let primaryRequests = 0;
  let alternateRequests = 0;
  const result = await fetchGuadalupeDocumentPage(target, {
    retryDelayMs: 0,
    fetchImpl: async (requested) => {
      const parsed = new URL(String(requested));
      if (parsed.pathname.startsWith("/wp-json/")) {
        primaryRequests++;
        return new Response("Access Denied", { status: 403 });
      }
      alternateRequests++;
      assert.equal(parsed.origin, "https://cityofguadalupe.org");
      assert.equal(parsed.pathname, "/");
      assert.equal(parsed.searchParams.get("rest_route"), "/wp/v2/lsvrdocument");
      for (const [key, value] of new URL(target).searchParams) assert.equal(parsed.searchParams.get(key), value);
      return new Response(JSON.stringify(posts), { headers: { "x-wp-totalpages": "3" } });
    }
  });
  assert.deepEqual(result, { posts, totalPages: 3 });
  assert.equal(primaryRequests, 4);
  assert.equal(alternateRequests, 1);
});

test("both official routes refusing access stays a failure", async () => {
  let attempts = 0;
  await assert.rejects(fetchGuadalupeDocumentPage(url, {
    retryDelayMs: 0,
    fetchImpl: async () => { attempts++; return new Response("Access Denied", { status: 403 }); }
  }), /Both official Guadalupe document API routes failed:.*HTTP 403/);
  assert.equal(attempts, 8);
});

test("alternate-route recovery is restricted to the official HTTPS document API", async () => {
  for (const target of [
    "https://cityofguadalupe.org.example.com/wp-json/wp/v2/lsvrdocument",
    "http://cityofguadalupe.org/wp-json/wp/v2/lsvrdocument",
    "https://cityofguadalupe.org/some-other-resource"
  ]) {
    let attempts = 0;
    await assert.rejects(fetchGuadalupeDocumentPage(target, {
      retryDelayMs: 0,
      fetchImpl: async (requested) => {
        attempts++;
        assert.equal(requested, target);
        return new Response("Unavailable", { status: 503 });
      }
    }), /HTTP 503/);
    assert.equal(attempts, 4);
  }
});


test("access failures report useful markers without exposing response secrets", async () => {
  await assert.rejects(fetchGuadalupeDocumentPage(url, {
    retryDelayMs: 0,
    fetchImpl: async () => new Response(
      '<title>Access Denied</title><p>Wordfence blocked this request</p><script>secret-token-value</script>',
      { status: 403, headers: { "content-type": "text/html", server: "example-firewall", "set-cookie": "private-cookie" } }
    )
  }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /HTTP 403/);
    assert.match(error.message, /content-type: text\/html/);
    assert.match(error.message, /server: example-firewall/);
    assert.match(error.message, /response markers: wordfence, access denied/);
    assert.doesNotMatch(error.message, /secret-token-value|private-cookie/);
    return true;
  });
});
