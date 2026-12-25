import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UnloadedFollow } from "@/components/FollowingList";

const render = (checkFailed: boolean, locale: "en" | "es") =>
  renderToStaticMarkup(createElement(UnloadedFollow, {
    follow: { cardId: "card-1", title: "Housing plan" },
    checkFailed,
    locale
  }));

test("a followed decision is only called unavailable when the check worked", () => {
  assert.match(render(false, "en"), /no longer available/);
  assert.match(render(false, "es"), /ya no está disponible/);

  for (const locale of ["en", "es"] as const) {
    const markup = render(true, locale);
    assert.match(markup, /Housing plan/);
    assert.doesNotMatch(markup, /no longer available|ya no está disponible/);
  }
});
