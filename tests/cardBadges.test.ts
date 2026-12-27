import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  SummaryCard,
  commentSummary,
  isOfficialSourceFallbackCard,
  officialSourceFallbackInfo,
  statusSummary
} from "../components/SummaryCard";
import { t } from "../lib/i18n";
import { decisionOutcomeTranslationFingerprint } from "../lib/db/translationFingerprint";
import { applyDecisionOutcomeTranslation } from "../lib/i18n/decisionOutcome";
import type { DecisionOutcome, SummaryCardRow } from "../lib/types";

test("official-source fallback cards are identified without affecting normal summaries", () => {
  assert.equal(
    isOfficialSourceFallbackCard({
      why_it_matters:
        "SimpleCity could not verify a generated summary for this item. The official agenda text is shown instead."
    }),
    true
  );
  assert.equal(
    isOfficialSourceFallbackCard({ why_it_matters: "This proposal would add 40 homes." }),
    false
  );
});

test("official-source fallback cards explain why the summary was unavailable", () => {
  assert.deepEqual(
    officialSourceFallbackInfo(
      {
        why_it_matters:
          "SimpleCity could not verify a generated summary for this item. The official agenda text is shown instead."
      },
      "en"
    ),
    {
      reason: "validation_failed",
      label: "Summary couldn’t be verified"
    }
  );
  assert.equal(
    officialSourceFallbackInfo(
      {
        why_it_matters:
          "SimpleCity could not generate a summary for this item. The official agenda text is shown instead."
      },
      "es"
    )?.label,
    "No se generó el resumen"
  );
  assert.equal(
    officialSourceFallbackInfo(
      { why_it_matters: "This proposal would add 40 homes." },
      "en"
    ),
    null
  );
});

test("information-only status and comment availability remain separate badges", () => {
  const card = {
    status: "Information only",
    meetings: { status: "Upcoming", date_text: "Jul 15, 2026", meeting_datetime: null }
  } as SummaryCardRow;

  assert.equal(statusSummary(card, "en").label, "Info only");
  assert.equal(commentSummary(null, true, "en")?.label, "Open for comment");
});

test("a comment option on a past meeting reads as closed, not open", () => {
  // Ochre is reserved for windows a reader can still act inside, so the same
  // comment path must not advertise itself once the meeting has happened.
  const open = commentSummary(null, true, "en", true);
  assert.equal(open?.label, "Open for comment");
  assert.match(open?.className || "", /bg-\[#f1fbf4\]/);

  const closed = commentSummary(null, true, "en", false);
  assert.equal(closed?.label, "Comment period has passed");
  assert.match(closed?.className || "", /bg-black/);
});

test("no comment path at all yields no comment badge", () => {
  assert.equal(commentSummary(null, false, "en"), null);
});

test("routine approvals have a distinct localized status badge", () => {
  const card = {
    status: "Routine approval",
    meetings: { status: "Upcoming", date_text: "Jul 15, 2026", meeting_datetime: null }
  } as SummaryCardRow;

  assert.equal(statusSummary(card, "en").label, "Routine approval");
  assert.equal(statusSummary(card, "es").label, "Aprobación rutinaria");
  assert.match(statusSummary(card, "en").className, /bg-\[#f4f5f8\]/);
});

test("past decision cards without a result clearly show that the official result is pending", () => {
  const card = {
    status: "Upcoming vote",
    outcome: null,
    meetings: { status: "Past", date_text: "Jul 15, 2026", meeting_datetime: null }
  } as SummaryCardRow;

  assert.equal(statusSummary(card, "en").label, "Awaiting official result");
  assert.equal(statusSummary(card, "es").label, "Esperando resultado oficial");
  assert.match(statusSummary(card, "en").className, /bg-\[#eef2ff\]/);
});

test("Santa Barbara Planning Commission cards use advisory recommendation language", () => {
  const pastCard = {
    jurisdiction_slug: "santa-barbara-county",
    status: "Upcoming vote",
    outcome: null,
    meetings: {
      jurisdiction_slug: "santa-barbara-county",
      meeting_type: "County Planning Commission",
      title: "Planning Commission",
      status: "Past",
      date_text: "Aug 12, 2026",
      meeting_datetime: null
    }
  } as SummaryCardRow;
  const upcomingCard = {
    ...pastCard,
    meetings: { ...pastCard.meetings!, status: "Upcoming" }
  } as SummaryCardRow;

  assert.equal(statusSummary(pastCard, "en").label, "Awaiting official recommendation");
  assert.equal(statusSummary(upcomingCard, "en").label, "Recommendation scheduled Aug 12");
});

test("an attached result takes precedence over the awaiting-result state", () => {
  const card = {
    status: "Upcoming vote",
    outcome: null,
    meetings: { status: "Past", date_text: "Jul 15, 2026", meeting_datetime: null }
  } as SummaryCardRow;
  const outcome = {
    kind: "approved",
    headline: "Approved",
    summary: "The council approved the item."
  } as const;

  assert.equal(statusSummary(card, "en", outcome).label, "Passed");
  assert.equal(statusSummary(card, "es", outcome).label, "Aprobada");
});

test("a referred item has the same badge in English and Spanish", () => {
  const card = {
    status: "Under discussion",
    meetings: { status: "Past", date_text: "Jul 15, 2026", meeting_datetime: null }
  } as SummaryCardRow;
  const outcome = {
    kind: "continued" as const,
    headline: "Referred",
    summary: "The committee referred this item to staff.",
    vote: null,
    next_step: null
  };
  const spanish = applyDecisionOutcomeTranslation(outcome, {
    headline: "Derivado",
    summary: "El comité derivó este punto al personal.",
    vote: null,
    next_step: null,
    source_fingerprint: decisionOutcomeTranslationFingerprint(outcome)
  });
  assert.equal(spanish.headline, "Derivado");
  assert.equal(statusSummary(card, "en", outcome).label, "Other action");
  assert.equal(statusSummary(card, "es", spanish).label, "Otra acción");
});

test("the status badge never contradicts a recorded result", () => {
  const label = (
    status: string,
    kind: DecisionOutcome["kind"],
    headline: string,
    locale: "en" | "es" = "en",
    meetingStatus = "Past"
  ) =>
    statusSummary(
      {
        status,
        meetings: { status: meetingStatus, date_text: "Jul 15, 2026", meeting_datetime: null }
      } as SummaryCardRow,
      locale,
      { kind, headline } as DecisionOutcome
    ).label;

  assert.equal(label("Upcoming vote", "continued", "Continued to July 28"), "Tabled");
  assert.equal(label("Under discussion", "rejected", "Motion failed"), "Rejected");
  assert.equal(label("Passed", "other", "Recommended for approval"), "Result recorded");
  assert.equal(label("Passed", "other", "Recomendado para aprobación", "es"), "Resultado registrado");
  assert.equal(label("Passed", "amended", "Amended in committee"), "Amended");
  assert.equal(label("Under discussion", "continued", "Referred"), "Other action");
  // Statuses that claim nothing about the vote stay as they are.
  assert.equal(label("Information only", "approved", "Approved"), "Info only");
  assert.equal(label("Routine approval", "approved", "Approved"), "Routine approval");
  assert.equal(label("Passed", "approved", "Approved"), "Passed");
  // A rescheduled meeting is open again.
  assert.equal(label("Upcoming vote", "approved", "Approved", "en", "Upcoming"), "Vote scheduled Jul 15");
});

test("upcoming and non-decision cards are not marked as awaiting a result", () => {
  const upcomingCard = {
    status: "Upcoming vote",
    outcome: null,
    meetings: { status: "Upcoming", date_text: "Jul 29, 2026", meeting_datetime: null }
  } as SummaryCardRow;
  const informationalCard = {
    status: "Information only",
    outcome: null,
    meetings: { status: "Past", date_text: "Jul 15, 2026", meeting_datetime: null }
  } as SummaryCardRow;

  assert.equal(statusSummary(upcomingCard, "en").label, "Vote scheduled Jul 29");
  assert.equal(statusSummary(informationalCard, "en").label, "Info only");
});

test("upcoming vote badges format the meeting date in the reader's language", () => {
  const card = {
    status: "Upcoming vote",
    meetings: {
      status: "Upcoming",
      date_text: "October 14, 2026",
      meeting_datetime: "2026-10-14T01:00:00.000Z"
    }
  } as SummaryCardRow;

  assert.equal(statusSummary(card, "en").label, "Vote scheduled Oct 13");
  assert.equal(statusSummary(card, "es").label, "Votación programada 13 oct");
});

test("upcoming vote badges without a meeting date fall back to the localized label", () => {
  const card = {
    status: "Upcoming vote",
    meetings: { status: "Upcoming", date_text: null, meeting_datetime: null }
  } as SummaryCardRow;

  assert.equal(statusSummary(card, "es").label, t("es", "voteUpcoming"));
  assert.equal(statusSummary(card, "en").label, t("en", "voteUpcoming"));
});

test("a missing detail is shown in the page's language, whichever placeholder was saved", () => {
  const english = "Not listed in the source document.";
  const spanish = "No indicado en el documento fuente.";
  const render = (saved: string, locale: "en" | "es") =>
    renderToStaticMarkup(createElement(SummaryCard, {
      card: {
        id: "card-1",
        agenda_item: "Discuss the workplan",
        what_is_happening: "The commission will discuss its workplan.",
        why_it_matters: saved,
        how_to_act_attend: "Attend at 70 West Hedding Street.",
        how_to_act_email: saved,
        how_to_act_submit_comment: saved
      } as SummaryCardRow,
      locale,
      presentation: "share"
    }));

  for (const [saved, locale, shown, hidden] of [
    [spanish, "en", english, spanish],
    [english, "es", spanish, english]
  ] as const) {
    const markup = render(saved, locale);
    assert.match(markup, /Attend at 70 West Hedding Street\./);
    assert.ok(!markup.includes(hidden), `${locale} page shows "${hidden}"`);
    assert.equal(markup.split(shown).length - 1, 3);
  }
});
