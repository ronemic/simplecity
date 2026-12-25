import assert from "node:assert/strict";
import test from "node:test";
import {
  compareDigestCards,
  compareCardsByPublicInterest,
  digestMeetingCutoff,
  isMeetingFreshForDigest,
  isDigestWorthyCard,
  isMeetingAnnouncementCard,
  isPublicInterestCard,
  publicAgendaTitle,
  publicInterestScore,
  selectDigestCardGroups,
  selectDigestCards
} from "@/lib/utils/civicPriority";
import type { SummaryCardRow } from "@/lib/types";

function card(input: Partial<SummaryCardRow> = {}): SummaryCardRow {
  const { meetings: meetingInput, ...rest } = input;
  return {
    id: rest.id || "card",
    meeting_id: "meeting",
    jurisdiction_name: "Santa Clara County",
    jurisdiction_slug: "santa-clara-county",
    platform: "iqm2",
    agenda_item: rest.agenda_item || "",
    what_is_happening: rest.what_is_happening || [],
    why_it_matters: rest.why_it_matters || "",
    who_it_affects: rest.who_it_affects || [],
    category_tags: rest.category_tags || [],
    status: rest.status || "Information only",
    comment_window_opens: "Not listed in the source document.",
    comment_window_closes: "Not listed in the source document.",
    how_to_act_attend: "Attend the meeting.",
    how_to_act_email: "Not listed in the source document.",
    how_to_act_submit_comment: "Not listed in the source document.",
    source_url: "https://example.com",
    confidence: "medium",
    is_published: true,
    is_featured: false,
    admin_notes: null,
    created_at: rest.created_at || "2026-06-01T00:00:00.000Z",
    updated_at: rest.updated_at || "2026-06-01T00:00:00.000Z",
    meetings:
      meetingInput === null
        ? null
        : {
          id: "meeting",
          external_id: "meeting",
          jurisdiction_name: "Santa Clara County",
          jurisdiction_slug: "santa-clara-county",
          platform: "iqm2",
          title: "Board of Supervisors",
          meeting_type: "Board of Supervisors",
          date_text: "June 18, 2026 1:30 PM",
          meeting_datetime: "2026-06-18T20:30:00.000Z",
          section: "Upcoming Meetings",
          status: "Upcoming",
          source_type: "Agenda",
          source_url: "https://example.com",
          row_text: "",
          has_html_agenda: false,
          has_pdf: true,
          llm_input_text: null,
          public_comments_input_text: null,
          source_hash: null,
          summarized_source_hash: null,
          cards_generated_at: null,
          extraction_notes: [],
          raw: {},
          scraped_at: null,
          created_at: null,
          updated_at: null,
          ...(meetingInput || {})
        },
    ...rest
  };
}

test("public-interest ranking puts impactful items before routine recognitions and minutes", () => {
  const budget = card({
    id: "budget",
    agenda_item: "Continued Budget Hearing",
    what_is_happening: ["The board will discuss budget funding and service levels."],
    category_tags: ["Budget & Taxes"],
    status: "Under discussion"
  });
  const minutes = card({
    id: "minutes",
    agenda_item: "Approve Consent Calendar minutes from February 19, 2026",
    category_tags: ["City Services"],
    status: "Routine approval"
  });
  const recognition = card({
    id: "recognition",
    agenda_item: "Recognize May 2027 as National Preservation Month",
    category_tags: ["Parks & Environment"],
    status: "Upcoming vote"
  });

  assert.ok(publicInterestScore(budget) > publicInterestScore(minutes));
  assert.ok(publicInterestScore(budget) > publicInterestScore(recognition));
  assert.deepEqual([minutes, budget, recognition].sort(compareCardsByPublicInterest).map((item) => item.id), [
    "budget",
    "recognition",
    "minutes"
  ]);
  assert.equal(isPublicInterestCard(budget), true);
  assert.equal(isPublicInterestCard(minutes), false);
});

test("digest selection keeps public-interest or featured cards only", () => {
  const budget = card({
    id: "budget",
    agenda_item: "Continued Budget Hearing",
    what_is_happening: ["The board will discuss budget funding and service levels."],
    category_tags: ["Budget & Taxes"],
    status: "Upcoming vote"
  });
  const minutes = card({
    id: "minutes",
    agenda_item: "Approve Consent Calendar minutes from February 19, 2026",
    category_tags: ["City Services"],
    status: "Routine approval"
  });
  const featuredMinutes = card({
    id: "featured-minutes",
    agenda_item: "Approve Consent Calendar minutes from February 19, 2026",
    category_tags: ["City Services"],
    status: "Routine approval",
    is_featured: true
  });

  assert.equal(isDigestWorthyCard(budget), true);
  assert.equal(isDigestWorthyCard(minutes), false);
  assert.equal(isDigestWorthyCard(featuredMinutes), true);
  assert.deepEqual(
    [budget, featuredMinutes].sort(compareDigestCards).map((item) => item.id),
    ["featured-minutes", "budget"]
  );
  assert.deepEqual(
    selectDigestCards([minutes, budget], 10).map((item) => item.id),
    ["budget"]
  );
  assert.deepEqual(
    selectDigestCards([minutes], 10).map((item) => item.id),
    ["minutes"]
  );
});

test("digest selection includes verified decision results alongside decisions", () => {
  const decision = card({
    id: "upcoming-decision",
    agenda_item: "Affordable housing zoning vote",
    category_tags: ["Housing"],
    status: "Upcoming vote"
  });
  const result = card({
    id: "verified-result",
    agenda_item: "Approve park contract",
    category_tags: ["City Services"],
    status: "Routine approval",
    outcome: {
      kind: "approved",
      headline: "Approved",
      summary: "The council approved the contract."
    }
  });

  assert.equal(isDigestWorthyCard(result), true);
  assert.deepEqual(
    new Set(selectDigestCards([decision, result], 2).map((item) => item.id)),
    new Set(["verified-result", "upcoming-decision"])
  );
});

test("digest selection reserves space for both results and decisions", () => {
  const results = Array.from({ length: 30 }, (_, index) =>
    card({
      id: `result-${index}`,
      agenda_item: `Result ${index}`,
      outcome: {
        kind: "approved",
        headline: "Approved",
        summary: "The council approved the item."
      }
    })
  );
  const decisions = Array.from({ length: 30 }, (_, index) =>
    card({
      id: `decision-${index}`,
      agenda_item: `Housing decision ${index}`,
      category_tags: ["Housing"],
      status: "Upcoming vote"
    })
  );

  const selected = selectDigestCards([...results, ...decisions], 20);
  assert.equal(selected.filter((item) => item.outcome).length, 10);
  assert.equal(selected.filter((item) => !item.outcome).length, 10);
});

test("digest freshness follows the meeting date instead of a backfill card timestamp", () => {
  const now = new Date("2026-07-27T17:00:00.000Z");
  const oldBackfill = card({
    created_at: "2026-07-27T16:00:00.000Z",
    meetings: {
      ...card().meetings!,
      meeting_datetime: "2026-04-28T19:00:00.000Z",
      status: "Past"
    }
  });
  const recentMeeting = card({
    meetings: {
      ...card().meetings!,
      meeting_datetime: "2026-07-20T00:00:00.000Z",
      status: "Past"
    }
  });
  const upcomingMeeting = card({
    meetings: {
      ...card().meetings!,
      meeting_datetime: "2026-08-10T19:00:00.000Z",
      status: "Upcoming"
    }
  });

  assert.equal(digestMeetingCutoff(now).toISOString(), "2026-07-20T00:00:00.000Z");
  assert.equal(isMeetingFreshForDigest(oldBackfill, now), false);
  assert.equal(isMeetingFreshForDigest(recentMeeting, now), true);
  assert.equal(isMeetingFreshForDigest(upcomingMeeting, now), true);
});

test("digest group selection keeps represented jurisdictions before filling extras", () => {
  const budget = card({
    id: "budget",
    agenda_item: "Continued Budget Hearing",
    what_is_happening: ["The board will discuss budget funding and service levels."],
    category_tags: ["Budget & Taxes"],
    status: "Upcoming vote"
  });
  const housing = card({
    id: "housing",
    agenda_item: "Affordable housing zoning vote",
    what_is_happening: ["The council will vote on zoning changes for affordable housing."],
    category_tags: ["Housing"],
    status: "Upcoming vote"
  });
  const minutes = card({
    id: "minutes",
    agenda_item: "Approve Consent Calendar minutes from February 19, 2026",
    category_tags: ["City Services"],
    status: "Routine approval"
  });

  const selected = selectDigestCardGroups(
    [
      { jurisdiction: "san-mateo-city", cards: [budget, housing] },
      { jurisdiction: "mountain-view", cards: [minutes] }
    ],
    2
  );

  assert.deepEqual(
    selected.map((group) => ({
      jurisdiction: group.jurisdiction,
      cardIds: group.cards.map((item) => item.id)
    })),
    [
      { jurisdiction: "san-mateo-city", cardIds: ["housing"] },
      { jurisdiction: "mountain-view", cardIds: ["minutes"] }
    ]
  );
});

test("future meetings sort ahead of past ones even when the past item scores higher", () => {
  const now = Date.UTC(2026, 5, 15, 12, 0, 0);
  const past = card({
    id: "past",
    agenda_item: "Transportation update",
    category_tags: ["Transportation"],
    status: "Upcoming vote",
    created_at: "2025-01-01T00:00:00.000Z",
    updated_at: "2025-01-01T00:00:00.000Z",
    meetings: {
      ...card().meetings!,
      meeting_datetime: "2025-01-01T20:00:00.000Z",
      date_text: "January 1, 2025 12:00 PM",
      status: "Past"
    }
  });
  const future = card({
    id: "future",
    agenda_item: "City services update",
    category_tags: ["City Services"],
    status: "Information only",
    created_at: "2026-06-14T00:00:00.000Z",
    updated_at: "2026-06-14T00:00:00.000Z",
    meetings: {
      ...card().meetings!,
      meeting_datetime: "2026-06-16T20:00:00.000Z",
      date_text: "June 16, 2026 12:00 PM",
      status: "Upcoming"
    }
  });

  assert.ok(publicInterestScore(past) > publicInterestScore(future));
  assert.deepEqual([past, future].sort((left, right) => compareCardsByPublicInterest(left, right, now)).map((item) => item.id), [
    "future",
    "past"
  ]);
});

test("agenda titles get plain-English wording for common procedural phrases", () => {
  assert.equal(
    publicAgendaTitle(card({ agenda_item: "Establish Nominating Ad Hoc Committee and appoint commissioners" })),
    "Create a temporary nominating committee and appoint commissioners"
  );
  assert.equal(
    publicAgendaTitle(card({ agenda_item: "Approve Consent Calendar minutes from February 19, 2026" })),
    "Approve minutes from February 19, 2026"
  );
});

test("a Spanish title keeps \"Ad Hoc\" instead of gaining an English word", () => {
  const spanish = card({ agenda_item: "Informe del Comité Ad Hoc de Vivienda" });
  assert.equal(publicAgendaTitle(spanish, "es"), "Informe del Comité Ad Hoc de Vivienda");
  assert.equal(
    publicAgendaTitle(card({ agenda_item: "Housing Ad Hoc Committee report" }), "en"),
    "Housing temporary Committee report"
  );
});

test("agenda titles translate broad official item names into resident-facing headlines", () => {
  assert.equal(
    publicAgendaTitle(card({
      agenda_item: "Adopt Resolution approving the Recommended Budget of the County of Santa Clara and Special Districts for FY 2026-2027 (Item 9)"
    })),
    "Santa Clara County 2026-27 budget vote"
  );
  assert.equal(
    publicAgendaTitle(card({ agenda_item: "Special Programs and Reserves adjustments (Item 10)" })),
    "Special program and reserve fund changes"
  );
  assert.equal(
    publicAgendaTitle(card({ agenda_item: "Behavioral Health Services Department staffing changes (Item 28)" })),
    "Staffing changes for behavioral health services"
  );
  assert.equal(
    publicAgendaTitle(card({ agenda_item: "Probation Department - FY 2026-2027 Budget" })),
    "Probation 2026-27 budget"
  );
});

test("agenda titles hide case numbers while keeping the concrete project", () => {
  assert.equal(
    publicAgendaTitle(card({
      agenda_item: "616 S. B Street - New Eight\u2011Story Commercial/Residential Mixed\u2011Use Building (PA-2025-039)"
    })),
    "New 8-story mixed-use building at 616 S. B Street"
  );
  assert.equal(
    publicAgendaTitle(card({ agenda_item: "Juvenile Diversion Program Case Management Services - Agreement" })),
    "Juvenile diversion case management contract"
  );
  assert.equal(
    publicAgendaTitle(card({ agenda_item: "Citywide Street Rehabilitation Package 6-B2 - Agreement" })),
    "Citywide street repairs 6-B2 contract"
  );
  assert.equal(
    publicAgendaTitle(card({
      agenda_item: "Gilead Sciences Campus Expansion - multiple resolutions (EA2025-0001, RZ2025-0005, UP2025-0012, RS2025-0002) and parking agreement"
    })),
    "Gilead campus expansion approvals and parking agreement"
  );
});

test("agenda titles simplify planning and policy phrases", () => {
  assert.equal(
    publicAgendaTitle(card({ agenda_item: "Storm Drain Master Plan - Adoption Recommendation" })),
    "Recommend adopting the storm drain plan"
  );
  assert.equal(
    publicAgendaTitle(card({ agenda_item: "Amendments to Accessory Dwelling Unit (ADU) Zoning (Chapter 17.78)" })),
    "Rules for accessory dwelling units (ADUs)"
  );
  assert.equal(
    publicAgendaTitle(card({ agenda_item: "5.2 Foster City Climate Action Plan Overview" })),
    "Foster City climate action plan update"
  );
});

test("agenda items that only announce a meeting are not daily-life decisions", () => {
  // These read circularly on the homepage: the "connected decision" restates the
  // meeting it belongs to.
  const announcement = card({
    id: "announcement",
    agenda_item: "Special meeting of Behavioral Health Board Cultural Competency Advisory Committee",
    category_tags: ["City Services"],
    status: "Upcoming vote"
  });
  assert.equal(isMeetingAnnouncementCard(announcement), true);
  assert.equal(isPublicInterestCard(announcement), false);

  // Anchored at the start, so a real item that mentions a special meeting stays.
  const realItem = card({
    id: "real",
    agenda_item: "Public hearing on rent stabilization at the special meeting of the City Council",
    what_is_happening: ["The council will hear public comment on rent stabilization."],
    category_tags: ["Housing"],
    status: "Upcoming vote"
  });
  assert.equal(isMeetingAnnouncementCard(realItem), false);
  assert.equal(isPublicInterestCard(realItem), true);
});
