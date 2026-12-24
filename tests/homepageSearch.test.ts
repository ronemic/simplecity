import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SearchAndFilters } from "@/components/SearchAndFilters";

// A browser replaces the query string of a GET form's action with the form's
// fields, so the place has to be a field.
function submittedUrl(html: string, query: string) {
  const action = html.match(/<form[^>]*\saction="([^"]*)"/)![1].replace(/&amp;/g, "&");
  const url = new URL(action, "https://simplecity.example");
  const fields = new URLSearchParams();
  for (const [input] of html.matchAll(/<input[^>]*>/g)) {
    const name = input.match(/\sname="([^"]*)"/)?.[1];
    if (name) fields.append(name, name === "q" ? query : input.match(/\svalue="([^"]*)"/)?.[1] || "");
  }
  url.search = fields.toString();
  return url;
}

test("homepage search stays in the place the page is showing", () => {
  const page = fs.readFileSync("app/page.tsx", "utf8");
  const usage = page.match(/<SearchAndFilters[\s\S]*?\/>/)![0];
  const action = usage.match(/action=(?:"([^"]*)"|\{`([^`]*)`\})/)!;
  const place = "menlo-park";
  const html = renderToStaticMarkup(createElement(SearchAndFilters, {
    action: (action[1] || action[2]).replace(/\$\{[^}]*\}/, place),
    ...(/\bjurisdiction=\{/.test(usage) ? { jurisdiction: place } : {})
  }));
  const url = submittedUrl(html, "housing");
  assert.equal(url.pathname, "/decisions");
  assert.equal(url.searchParams.get("q"), "housing");
  assert.equal(url.searchParams.get("jurisdiction"), place);
});
