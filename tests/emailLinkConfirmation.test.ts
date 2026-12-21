import assert from "node:assert/strict";
import test from "node:test";
import { linkConfirmationPage, tokenFromPost } from "@/lib/email/linkConfirmationPage";

test("emailed links render a button instead of acting on GET", async () => {
  const response = linkConfirmationPage("unsubscribe", "/api/email/unsubscribe", 'a"><script>x</script>');
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.match(html, /<form method="post" action="\/api\/email\/unsubscribe">/);
  assert.doesNotMatch(html, /<script>x<\/script>/);
  assert.match(html, /value="a&quot;&gt;&lt;script&gt;/);
});

test("reads the token from a form post", async () => {
  const request = new Request("https://simplecity.example/api/email/confirm", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "token=abc123"
  });
  assert.deepEqual(await tokenFromPost(request), { token: "abc123", oneClick: false });
});

test("recognizes an RFC 8058 one-click unsubscribe post", async () => {
  const request = new Request("https://simplecity.example/api/email/unsubscribe?token=tok", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "List-Unsubscribe=One-Click"
  });
  assert.deepEqual(await tokenFromPost(request), { token: "tok", oneClick: true });
});
