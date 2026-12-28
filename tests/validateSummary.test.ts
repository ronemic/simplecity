import assert from "node:assert/strict";
import test from "node:test";
import {
  validateSimpleCitySummary,
  validationOptionsForMeeting
} from "@/lib/llm/validateSummary";
import type { LlmReadyMeeting } from "@/lib/types";

const baseSummary = {
  meetingSummary: {
    title: "Council Meeting",
    date: "June 13, 2026",
    status: "Upcoming",
    oneSentenceSummary: "A regular meeting."
  }
};

function groundedCard(overrides: Record<string, unknown> = {}) {
  return {
    agendaItem: "Item 4 - Contract approval",
    whatIsHappening: ["The council will consider a $100 contract for park maintenance."],
    whyItMatters: "The contract affects park maintenance work.",
    whoItAffects: ["park users"],
    categoryTags: ["Parks & Environment"],
    status: "Upcoming vote",
    commentWindow: {
      opens: "Not listed in the source document.",
      closes: "Not listed in the source document."
    },
    howToAct: {
      attend: "Attend the meeting at 7:00 PM.",
      email: "Not listed in the source document.",
      submitComment: "Not listed in the source document."
    },
    source: "https://city.example/agendas/4",
    confidence: "high",
    ...overrides
  };
}

function itemScopedMeeting(): LlmReadyMeeting {
  return {
    id: "meeting-item-grounding",
    section: "Upcoming Meetings",
    title: "Council Meeting",
    dateText: "June 13, 2026",
    timeText: "7:00 PM",
    meetingType: "City Council",
    rowText: "",
    status: "Upcoming",
    sourceType: "Agenda PDF",
    sourceUrl: "https://city.example/agendas/4",
    hasHtmlAgenda: false,
    hasPdf: true,
    documents: [],
    extractionNotes: [],
    llmInputText:
      "Park maintenance contract costs $100. Road paving contract costs $250.",
    publicCommentsInputText:
      "A commenter requested a different park maintenance contract costing $250.",
    items: [
      {
        externalId: "item-parks",
        fileNumber: null,
        agendaNumber: "4",
        itemType: "Business",
        title: "Park maintenance contract",
        action: "Approve a $100 park maintenance contract.",
        result: null,
        sourceUrl: "https://city.example/agendas/4",
        rowText: "The park maintenance contract costs $100."
      },
      {
        externalId: "item-roads",
        fileNumber: null,
        agendaNumber: "5",
        itemType: "Business",
        title: "Road paving contract",
        action: "Approve a $250 road paving contract.",
        result: null,
        sourceUrl: "https://city.example/agendas/4",
        rowText: "The road paving contract costs $250."
      }
    ]
  };
}

test("drops cards with exact values that are not grounded in the source text", () => {
  const issues: Array<{ reason: string; value?: string }> = [];
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          whatIsHappening: ["The council will consider a $250 contract for park maintenance."]
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText: "Item 4 - Contract approval. The council will consider a $100 contract at 7:00 PM.",
      onIssue: (issue) => issues.push(issue)
    }
  );

  assert.equal(result.cards.length, 0);
  assert.match(issues[0]?.reason || "", /exact values/);
  assert.equal(issues[0]?.value, "$250");
});

test("grounds who-it-affects values the same way as the rest of the card", () => {
  const options = {
    fallbackSource: "https://city.example/agendas/4",
    allowedSourceUrls: ["https://city.example/agendas/4"],
    sourceText:
      "Item 4 - Contract approval. The council will consider a $100 contract serving 1,200 households at 7:00 PM."
  };

  const issues: Array<{ reason: string; value?: string }> = [];
  const fabricated = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard({ whoItAffects: ["$8.5 million in affected property value"] })]
    },
    { ...options, onIssue: (issue) => issues.push(issue) }
  );

  assert.equal(fabricated.cards.length, 0);
  assert.match(issues[0]?.reason || "", /exact values/);
  assert.equal(issues[0]?.value, "$8.5 million");

  const grounded = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard({ whoItAffects: ["1,200 households"] })]
    },
    options
  );
  assert.equal(grounded.cards.length, 1);

  // Plain audience descriptors carry no groundable values and stay unaffected.
  const descriptors = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard({ whoItAffects: ["Renters", "Park users", "Local businesses"] })]
    },
    options
  );
  assert.equal(descriptors.cards.length, 1);
});

test("accepts an explicitly day-prior comment deadline derived from the meeting date", () => {
  const meeting = itemScopedMeeting();
  const issues: Array<{ reason: string; value?: string }> = [];
  meeting.dateText = "August 11, 2026";
  meeting.llmInputText = [
    "Current agenda and meeting-wide participation context:",
    "Written comments may be emailed by 5:00 PM on the day prior to the meeting.",
    "Current meeting agenda items (use each block only for its named item):",
    meeting.llmInputText
  ].join("\n");

  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard({
        sourceItemId: "item-parks",
        commentWindow: {
          opens: "Not listed in the source document.",
          closes: "5:00 PM on August 10, 2026"
        }
      })]
    },
    validationOptionsForMeeting(meeting, (issue) => issues.push(issue))
  );

  assert.equal(result.cards.length, 1, JSON.stringify(issues));
});

test("accepts deadlines each jurisdiction states relative to its meeting", () => {
  const closes = (meetingDate: string, instruction: string, deadline: string) => {
    const meeting = itemScopedMeeting();
    meeting.dateText = meetingDate;
    meeting.llmInputText = [
      "Current agenda and meeting-wide participation context:",
      instruction,
      "Current meeting agenda items (use each block only for its named item):",
      meeting.llmInputText
    ].join("\n");
    const result = validateSimpleCitySummary(
      {
        ...baseSummary,
        cards: [groundedCard({
          sourceItemId: "item-parks",
          commentWindow: { opens: "Not listed in the source document.", closes: deadline }
        })]
      },
      validationOptionsForMeeting(meeting)
    );
    assert.equal(result.cards.length, 1, instruction);
    return result.cards[0].commentWindow.closes;
  };
  const accepted: Array<[string, string, string]> = [
    // Santa Barbara County Board of Supervisors
    ["December 15, 2026", "Comments must be emailed by 5:00 PM on the day prior to the Board meeting.", "5:00 PM on December 14, 2026"],
    // Santa Barbara County Planning Commission
    ["December 9, 2026", "Submit comments by 12:00 noon on the Monday before the Planning Commission hearing.", "12:00 PM on December 7, 2026"],
    // Solvang
    ["December 14, 2026", "Written comments are due by noon on the Friday before the meeting.", "12:00 PM on December 11, 2026"],
    // San Mateo
    ["December 7, 2026", "Send comments by 4:00pm on the Friday preceding each Council meeting.", "4:00 PM on December 4, 2026"],
    ["December 7, 2026", "Send comments by 4 p.m. the day in advance of the meeting.", "4:00 PM on December 6, 2026"],
    // Mountain View
    ["December 8, 2026", "Email comments by 5:00 PM the day before each meeting.", "5:00 PM on December 7, 2026"],
    // The business day before a Monday meeting is a Friday.
    ["December 14, 2026", "Email comments by 5:00 PM one business day before the meeting.", "5:00 PM on December 11, 2026"]
  ];
  for (const [meetingDate, instruction, deadline] of accepted) {
    assert.equal(closes(meetingDate, instruction, deadline), deadline, instruction);
  }

  const missing = "Not listed in the source document.";
  const rejected: Array<[string, string, string]> = [
    // The wrong Friday, the wrong day and the wrong time.
    ["December 14, 2026", "Written comments are due by noon on the Friday before the meeting.", "12:00 PM on December 4, 2026"],
    ["December 15, 2026", "Comments must be emailed by 5:00 PM on the day prior to the Board meeting.", "5:00 PM on December 13, 2026"],
    ["December 15, 2026", "Comments must be emailed by 5:00 PM on the day prior to the Board meeting.", "4:00 PM on December 14, 2026"],
    ["December 15, 2026", "Email comments by 5:00 PM on the second business day before the meeting.", "5:00 PM on December 14, 2026"],
    ["December 14, 2026", "Agendas are posted 72 hours prior to the meeting.", "5:00 PM on December 13, 2026"]
  ];
  for (const [meetingDate, instruction, deadline] of rejected) {
    assert.equal(closes(meetingDate, instruction, deadline), missing, `${instruction} ${deadline}`);
  }
});

test("does not use a derived comment deadline to ground item claims", () => {
  const meeting = itemScopedMeeting();
  meeting.dateText = "August 11, 2026";
  meeting.llmInputText = [
    "Current agenda and meeting-wide participation context:",
    "Written comments may be emailed by 5:00 PM on the day prior to the meeting.",
    "Current meeting agenda items (use each block only for its named item):",
    meeting.llmInputText
  ].join("\n");
  const issues: Array<{ value?: string }> = [];

  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard({
        sourceItemId: "item-parks",
        whatIsHappening: ["The contract will take effect on August 10, 2026."]
      })]
    },
    validationOptionsForMeeting(meeting, (issue) => issues.push(issue))
  );

  assert.equal(result.cards.length, 0);
  assert.ok(
    issues.some((issue) => issue.value?.includes("August 10, 2026")),
    JSON.stringify(issues)
  );
});

test("resolves a missing item ID before grounding against exact item evidence", () => {
  const meeting = itemScopedMeeting();
  const issues: Array<{ reason: string; value?: string }> = [];
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          agendaItem: "Park maintenance contract",
          whatIsHappening: ["The park maintenance contract would cost $250."]
        })
      ]
    },
    validationOptionsForMeeting(meeting, (issue) => issues.push(issue))
  );

  assert.equal(result.cards.length, 0);
  assert.ok(issues.some((issue) => issue.value === "$250"));
});

test("attaches a resolved exact item ID before accepting an item-scoped card", () => {
  const meeting = itemScopedMeeting();
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          agendaItem: "Park maintenance contract",
          whatIsHappening: ["The park maintenance contract would cost $100."]
        })
      ]
    },
    validationOptionsForMeeting(meeting)
  );

  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0].sourceItemId, "item-parks");
});

test("does not use a public-comment body as decision-card grounding", () => {
  const meeting = itemScopedMeeting();
  meeting.items = meeting.items?.slice(0, 1);
  meeting.llmInputText = "The park maintenance contract costs $100.";
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          agendaItem: "Park maintenance contract",
          whatIsHappening: ["The park maintenance contract would cost $250."]
        })
      ]
    },
    validationOptionsForMeeting(meeting)
  );

  assert.equal(result.cards.length, 0);
});

test("accepts a grounded agenda identifier with sentence punctuation", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          agendaItem: "Review Seaport assessment, agenda item 7.B."
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText:
        "Agenda item 7.B\nThe council will consider a $100 contract at 7:00 PM for park maintenance."
    }
  );

  assert.equal(result.cards.length, 1);
});

test("still rejects a mismatched agenda identifier", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          agendaItem: "Review Seaport assessment, agenda item 7.C."
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText:
        "Agenda item 7.B\nThe council will consider a $100 contract at 7:00 PM for park maintenance."
    }
  );

  assert.equal(result.cards.length, 0);
});

test("normalizes an LLM agenda identifier from structured source metadata without requesting repair", () => {
  const issues: Array<{ reason: string; repairable?: boolean; outcome?: string }> = [];
  const sourceText =
    "Agenda item 4. Contract approval. The council will consider a $100 contract at 7:00 PM for park maintenance.";
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          sourceItemId: "official-item-4",
          agendaItem: "Contract approval, agenda item 79"
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      allowedSourceItemIds: ["official-item-4"],
      sourceText,
      sourceTextForCard: () => sourceText,
      sourceIdentityForCard: () => ({
        title: "Contract approval",
        agendaNumber: "4"
      }),
      onIssue: (issue) => issues.push(issue)
    }
  );

  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0].agendaItem, "Contract approval, Agenda item 4");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].repairable, false);
  assert.equal(issues[0].outcome, "warning");
});

test("does not mistake a numbered assessment phrase for a street address", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          agendaItem: "500 assessment for Seaport Boulevard"
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText:
        "Item 4. The assessment covers 500 properties along Seaport Boulevard. The council will consider a $100 contract at 7:00 PM for park maintenance."
    }
  );

  assert.equal(result.cards.length, 1);
});

test("drops cards containing leaked JSON braces or degenerate repeated text", () => {
  for (const agendaItem of [
    "Approve minutes from April 8, {{{{{{{{{{{{",
    "Approve minutes approve minutes approve minutes approve minutes approve minutes approve minutes"
  ]) {
    const issues: Array<{ reason: string }> = [];
    const result = validateSimpleCitySummary(
      {
        ...baseSummary,
        cards: [groundedCard({ agendaItem })]
      },
      {
        fallbackSource: "https://city.example/agendas/4",
        allowedSourceUrls: ["https://city.example/agendas/4"],
        sourceText:
          "Item 4 - Contract approval. The council will consider a $100 contract at 7:00 PM.",
        onIssue: (issue) => issues.push(issue)
      }
    );

    assert.equal(result.cards.length, 0);
    assert.match(issues[0]?.reason || "", /malformed generated text/i);
  }
});

test("drops only a corrupted translation and reports a validation issue", () => {
  const issues: Array<{ reason: string }> = [];
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard()],
      translations: {
        es: {
          cards: [
            {
              agendaItem: "Aprobar contrato {{{{{{{{{{{{",
              whatIsHappening: ["El concejo considerará un contrato para mantenimiento."],
              whyItMatters: "El contrato afecta el mantenimiento del parque.",
              whoItAffects: ["usuarios del parque"],
              status: "Upcoming vote"
            }
          ]
        }
      }
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText:
        "Item 4 - Contract approval. The council will consider a $100 contract at 7:00 PM for park maintenance.",
      onIssue: (issue) => issues.push(issue)
    }
  );

  assert.equal(result.cards.length, 1);
  assert.equal(result.translations?.es?.cards[0], null);
  assert.match(issues[0]?.reason || "", /translated agenda item/i);
});

test("drops a Spanish translation that was left in English", () => {
  const issues: Array<{ reason: string }> = [];
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard()],
      translations: {
        es: {
          cards: [
            {
              agendaItem: "Punto 4 - Aprobación de contrato",
              whatIsHappening: ["The council will consider a $100 contract for park maintenance."],
              whyItMatters: "El contrato afecta el mantenimiento del parque.",
              whoItAffects: ["usuarios del parque"],
              status: "Upcoming vote"
            }
          ]
        }
      }
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText:
        "Item 4 - Contract approval. The council will consider a $100 contract at 7:00 PM for park maintenance.",
      onIssue: (issue) => issues.push(issue)
    }
  );

  assert.equal(result.cards.length, 1);
  assert.equal(result.translations?.es?.cards[0], null);
  assert.match(issues[0]?.reason || "", /left in English in whatIsHappening/);
});

test("accepts equivalent abbreviated and expanded numeric values", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          whatIsHappening: ["The council will consider a 200 million bond for park improvements."]
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText:
        "Item 4 - Bond approval. The council will consider a 200,000,000 bond at 7:00 PM."
    }
  );

  assert.equal(result.cards.length, 1);
});

for (const scenario of [
  { name: "currency prefixes", summaryValue: "$100", sourceValue: "$1000" },
  { name: "currency decimals", summaryValue: "$100", sourceValue: "$100.50" },
  { name: "currency scales", summaryValue: "$100", sourceValue: "$100 million" },
  { name: "unit-bearing suffixes", summaryValue: "5 homes", sourceValue: "15 homes" },
  { name: "percentage suffixes", summaryValue: "20 percent", sourceValue: "120 percent" },
  { name: "incompatible units sharing a prefix", summaryValue: "5 miles", sourceValue: "5 minutes" }
]) {
  test(`rejects numeric substring matches for ${scenario.name}`, () => {
    const issues: Array<{ reason: string; value?: string }> = [];
    const result = validateSimpleCitySummary(
      {
        ...baseSummary,
        cards: [groundedCard({
          whatIsHappening: [`The proposal includes ${scenario.summaryValue}.`]
        })]
      },
      {
        fallbackSource: "https://city.example/agendas/4",
        sourceText: `Item 4. The proposal includes ${scenario.sourceValue} at 7:00 PM.`,
        onIssue: (issue) => issues.push(issue)
      }
    );

    assert.equal(result.cards.length, 0);
    assert.ok(issues.some((issue) => issue.value === scenario.summaryValue));
  });
}

test("compares the full amount in the Menlo Park June 23 clinician agreement", () => {
  // Official agenda, page 2, item I3:
  // https://www.menlopark.gov/files/sharedassets/public/v/2/agendas-and-minutes/city-council/2026-meetings/20260623/20260623-city-council-special-and-regular-agenda.pdf
  const sourceText = "I3. Authorize the city manager to execute a professional services agreement with Meredith Roberts, LMFT for an amount not to exceed $160,000 for services as a Community Wellness Crisis Response Team Clinician (Staff Report #26-106-CC)";
  for (const [amount, expectedCards] of [["$160", 0], ["$160,000", 1], ["$160 thousand", 1]] as const) {
    const result = validateSimpleCitySummary(
      {
        ...baseSummary,
        cards: [groundedCard({
          agendaItem: "Community Wellness Crisis Response Team clinician agreement",
          whatIsHappening: [`The agreement with Meredith Roberts would cost up to ${amount}.`],
          howToAct: {}
        })]
      },
      { fallbackSource: "https://city.example/agendas/4", sourceText }
    );

    assert.equal(result.cards.length, expectedCards, amount);
  }
});

test("keeps exact numbers next to words that start with scale abbreviations", () => {
  for (const [summaryValue, sourceValue] of [
    ["$100", "$100 maintenance contract"],
    ["$100 maintenance contract", "$100 maintenance contract"],
    ["100 minutes", "100 minutes"],
    ["$100", "$100 known cost"],
    ["$100 known cost", "$100 known cost"]
  ]) {
    const result = validateSimpleCitySummary(
      {
        ...baseSummary,
        cards: [groundedCard({ whatIsHappening: [`The proposal includes ${summaryValue}.`] })]
      },
      {
        fallbackSource: "https://city.example/agendas/4",
        sourceText: `Item 4. The proposal includes ${sourceValue} at 7:00 PM.`
      }
    );
    assert.equal(result.cards.length, 1, sourceValue);
  }
});

test("does not interpret the first letter after a street number as millions", () => {
  const issues: Array<{ reason: string; value?: string }> = [];
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          agendaItem: "Item 1 - 1237 M residential project",
          whatIsHappening: ["The hearing concerns the residential project."],
          whyItMatters: "The proposal affects nearby residents."
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText:
        "Item 1. The 7:00 PM hearing concerns the residential project at 1237 Montecito Road and nearby residents.",
      onIssue: (issue) => issues.push(issue)
    }
  );

  assert.equal(result.cards.length, 1, JSON.stringify(issues));
  assert.equal(issues.some((issue) => issue.value === "1237 M"), false);
});

test("accepts equivalent abbreviated and expanded month names", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          whatIsHappening: ["The lawsuit was filed on Jan 31, 2023."]
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText:
        "Item 4. The lawsuit was filed on January 31, 2023. The meeting begins at 7:00 PM."
    }
  );

  assert.equal(result.cards.length, 1);
});

test("accepts equivalent named and numeric dates", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          whatIsHappening: ["The lawsuit was filed on Jan 31, 2023."]
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText: "Item 4. The lawsuit was filed on 1/31/2023. The meeting begins at 7:00 PM."
    }
  );

  assert.equal(result.cards.length, 1);
});

test("accepts equivalent area units with a source qualifier", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          whatIsHappening: [
            "The lease begins Aug 1, 2026 and covers 8,646 sq ft."
          ]
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText:
        "Item 4. The lease begins August 1, 2026 and covers approximately 8,646 rentable square feet. The meeting begins at 7:00 PM."
    }
  );

  assert.equal(result.cards.length, 1);
});

test("does not ground a different abbreviated date", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          whatIsHappening: ["The lawsuit was filed on Jan 30, 2023."]
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText:
        "Item 4. The lawsuit was filed on January 31, 2023. The meeting begins at 7:00 PM."
    }
  );

  assert.equal(result.cards.length, 0);
});

for (const scenario of [
  {
    name: "decimal billions",
    summaryValue: "$0.2 billion",
    sourceValue: "$200,000,000"
  },
  {
    name: "short currency suffixes",
    summaryValue: "$200M",
    sourceValue: "$200,000,000"
  },
  {
    name: "percentage words and symbols",
    summaryValue: "20 percent",
    sourceValue: "20%"
  },
  {
    name: "compatible length aliases",
    summaryValue: "200 ft",
    sourceValue: "200 feet"
  },
  {
    name: "thousand suffixes",
    summaryValue: "200 thousand homes",
    sourceValue: "200,000 homes"
  }
]) {
  test(`accepts equivalent numeric values using ${scenario.name}`, () => {
    const result = validateSimpleCitySummary(
      {
        ...baseSummary,
        cards: [
          groundedCard({
            whatIsHappening: [`The proposal includes ${scenario.summaryValue}.`]
          })
        ]
      },
      {
        fallbackSource: "https://city.example/agendas/4",
        allowedSourceUrls: ["https://city.example/agendas/4"],
        sourceText: `Item 4. The proposal includes ${scenario.sourceValue} at 7:00 PM.`
      }
    );

    assert.equal(result.cards.length, 1);
  });
}

test("rejects matching ordinary numbers when their units are incompatible", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          whatIsHappening: ["The project would build 200 million homes."]
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText: "Item 4. The project would use 200,000,000 units at 7:00 PM."
    }
  );

  assert.equal(result.cards.length, 0);
});

test("grounds participation details against shared meeting-wide context", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          sourceItemId: "item-parks",
          howToAct: {
            attend: "Attend the meeting at 7:00 PM.",
            email: "Email planning.commission@menlopark.gov.",
            submitComment: "Not listed in the source document."
          }
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      allowedSourceItemIds: ["item-parks"],
      sourceText: "Item 4 parks contract for $100.",
      sourceTextForCard: () => "Item 4 parks contract for $100.",
      meetingWideParticipationText:
        "Meeting starts at 7:00 PM. Email comments to planning.commission@menlopark.gov."
    }
  );

  assert.equal(result.cards.length, 1);
});

test("grounds a meeting venue when PDF extraction joins the address words", () => {
  const meeting = itemScopedMeeting();
  meeting.location = null;
  meeting.llmInputText = [
    "Current agenda and meeting-wide participation context:",
    "Meeting Access",
    "Board meetings are open to the public at the location shown below.",
    "DistrictOfficeBoardRoom",
    "201CovingtonRoad,LosAltos",
    "A.CALL TO ORDER (6:00 PM)",
    "Current meeting agenda items (use each block only for its named item):"
  ].join("\n");

  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          sourceItemId: "item-parks",
          howToAct: {
            attend: "Attend at 201 Covington Road.",
            email: "Not listed in the source document.",
            submitComment: "Not listed in the source document."
          }
        })
      ]
    },
    validationOptionsForMeeting(meeting)
  );

  assert.equal(result.cards.length, 1);
});

test("grounds participation details against the structured meeting location", () => {
  const meeting = itemScopedMeeting();
  meeting.location = "District Office Board Room, 201 Covington Road";

  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          sourceItemId: "item-parks",
          howToAct: {
            attend: "Attend at 201 Covington Road.",
            email: "Not listed in the source document.",
            submitComment: "Not listed in the source document."
          }
        })
      ]
    },
    validationOptionsForMeeting(meeting)
  );

  assert.equal(result.cards.length, 1);
});

test("does not treat sentence punctuation after a grounded participation URL as part of the URL", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          howToAct: {
            attend:
              "Watch at https://www.countyofsb.org/1333/CSBTV-Livestream, or attend in person at 7:00 PM.",
            email: "Not listed in the source document.",
            submitComment: "Not listed in the source document."
          }
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText: "Item 4 parks contract for $100.",
      meetingWideParticipationText:
        "Meeting starts at 7:00 PM. Watch at https://www.countyofsb.org/1333/CSBTV-Livestream."
    }
  );

  assert.equal(result.cards.length, 1);
});

test("grounds an address when PDF extraction splits adjacent address digits", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          howToAct: {
            attend: "Attend at 751 Laurel St.",
            email: "Not listed in the source document.",
            submitComment: "Not listed in the source document."
          }
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText:
        "Item 4 - Contract approval. The council will consider a $100 contract at 7:00 PM for park maintenance. Attend at 75 1 Laurel St."
    }
  );

  assert.equal(result.cards.length, 1);
});

test("does not use shared participation context to ground item-specific facts", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          sourceItemId: "item-parks",
          whatIsHappening: ["The parks contract would cost $250."]
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      allowedSourceItemIds: ["item-parks"],
      sourceText: "Item 4 parks contract for $100.",
      sourceTextForCard: () => "Item 4 parks contract for $100. Meeting at 7:00 PM.",
      meetingWideParticipationText: "General instructions updated for fiscal year 2026 at a cost of $250."
    }
  );

  assert.equal(result.cards.length, 0);
});

test("grounds values only against the matched agenda item when item context is available", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          sourceItemId: "item-parks",
          whatIsHappening: ["The parks contract would cost $250."]
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      allowedSourceItemIds: ["item-parks", "item-roads"],
      sourceText:
        "Item 4 parks contract for $100. Item 5 roads contract for $250. Meeting at 7:00 PM.",
      sourceTextForCard: (sourceItemId) =>
        sourceItemId === "item-parks"
          ? "Item 4 parks contract for $100. Meeting at 7:00 PM."
          : "Item 5 roads contract for $250. Meeting at 7:00 PM."
    }
  );

  assert.equal(result.cards.length, 0);
});

test("does not ground a currency amount from a plain number", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          whatIsHappening: ["The proposal would cost $200 million."]
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText: "Item 4. The proposal includes 200,000,000 units at 7:00 PM."
    }
  );

  assert.equal(result.cards.length, 0);
});

for (const scenario of [
  {
    name: "case number",
    summaryValue: "3:23-cv-000456-VC",
    sourceValue: "3:23-cv-000457-VC"
  },
  {
    name: "street address",
    summaryValue: "601 Van Ness Avenue",
    sourceValue: "601 Van Ness Road"
  }
]) {
  test(`keeps ${scenario.name} matching strict`, () => {
    const result = validateSimpleCitySummary(
      {
        ...baseSummary,
        cards: [
          groundedCard({
            whatIsHappening: [`The item concerns ${scenario.summaryValue}.`]
          })
        ]
      },
      {
        fallbackSource: "https://city.example/agendas/4",
        allowedSourceUrls: ["https://city.example/agendas/4"],
        sourceText: `Item 4 concerns ${scenario.sourceValue}. The meeting begins at 7:00 PM.`
      }
    );

    assert.equal(result.cards.length, 0);
  });
}

test("falls back to the official source URL and caps confidence", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          source: "https://unofficial.example/card",
          confidence: "high"
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText: "Item 4 - Contract approval. The council will consider a $100 contract at 7:00 PM.",
      maxConfidence: "medium"
    }
  );

  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0].source, "https://city.example/agendas/4");
  assert.equal(result.cards[0].confidence, "medium");
});

test("dedupes cards for the same agenda item and source", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard(), groundedCard()]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText: "Item 4 - Contract approval. The council will consider a $100 contract at 7:00 PM."
    }
  );

  assert.equal(result.cards.length, 1);
});

test("keeps Spanish card translations aligned with validated cards", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard()],
      translations: {
        es: {
          meeting: {
            title: "Reunión del Concejo",
            meetingType: "Concejo Municipal"
          },
          cards: [
            {
              agendaItem: "Aprobación de contrato",
              whatIsHappening: [
                "El concejo considerará un contrato de $100 para mantenimiento de parques."
              ],
              whyItMatters: "El contrato afecta el mantenimiento de parques.",
              whoItAffects: ["usuarios de parques"],
              status: "Votación próxima",
              commentWindow: {
                opens: "No indicado en el documento fuente.",
                closes: "No indicado en el documento fuente."
              },
              howToAct: {
                attend: "Asiste a la reunión a las 7:00 PM.",
                email: "No indicado en el documento fuente.",
                submitComment: "No indicado en el documento fuente."
              }
            }
          ]
        }
      }
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText: "Item 4 - Contract approval. The council will consider a $100 contract at 7:00 PM."
    }
  );

  assert.equal(result.cards.length, 1);
  assert.equal(result.translations?.es?.meeting?.title, "Reunión del Concejo");
  assert.equal(result.translations?.es?.cards.length, 1);
  assert.equal(result.translations?.es?.cards[0]?.agendaItem, "Aprobación de contrato");
  assert.equal(result.translations?.es?.cards[0]?.status, "Upcoming vote");
});

test("preserves structured point boundaries around punctuation-heavy civic text", () => {
  const points = [
    "The hearing concerns Smith v. City of Los Altos on Jan. 15 at 6:30 p.m.",
    "Staff called the U.S. Dept. report “complete.” Council review is still required."
  ];
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard({ whatIsHappening: points })]
    },
    { fallbackSource: "https://city.example/agendas/4" }
  );

  assert.deepEqual(result.cards[0].whatIsHappening, points);
});

test("rejects legacy summary strings and arrays longer than three points", () => {
  assert.throws(() =>
    validateSimpleCitySummary({
      ...baseSummary,
      cards: [groundedCard({ whatIsHappening: "One combined summary string." })]
    })
  );

  assert.throws(() =>
    validateSimpleCitySummary({
      ...baseSummary,
      cards: [groundedCard({ whatIsHappening: ["One.", "Two.", "Three.", "Four."] })]
    })
  );
});

test("drops cards with duplicate structured points", () => {
  const issues: Array<{ reason: string }> = [];
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard({ whatIsHappening: ["Same point.", "same point."] })]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      onIssue: (issue) => issues.push(issue)
    }
  );

  assert.equal(result.cards.length, 0);
  assert.match(issues[0].reason, /duplicate what-is-happening points/);
});

test("drops a Spanish translation when its point count does not match English", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard({ whatIsHappening: ["One.", "Two."] })],
      translations: {
        es: {
          cards: [
            {
              agendaItem: "Aprobación de contrato",
              whatIsHappening: ["Uno."],
              whyItMatters: "El contrato afecta el mantenimiento de parques.",
              whoItAffects: ["usuarios de parques"],
              status: "Upcoming vote",
              commentWindow: {
                opens: "No indicado en el documento fuente.",
                closes: "No indicado en el documento fuente."
              },
              howToAct: {
                attend: "Asista.",
                email: "No indicado en el documento fuente.",
                submitComment: "No indicado en el documento fuente."
              }
            }
          ]
        }
      }
    },
    { fallbackSource: "https://city.example/agendas/4" }
  );

  assert.deepEqual(result.cards[0].whatIsHappening, ["One.", "Two."]);
  assert.equal(result.translations?.es?.cards[0], null);
});

test("removes an ungrounded contact detail in both languages and keeps the card", () => {
  const issues: Array<{ reason: string; value?: string; outcome?: string }> = [];
  const missing = "Not listed in the source document.";
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          commentWindow: { opens: missing, closes: "5:00 PM on June 12, 2026" },
          howToAct: {
            attend: "Attend the meeting at 7:00 PM.",
            email: "Email comments to clerk@example.com by June 12, 2026.",
            submitComment: missing
          }
        })
      ],
      translations: {
        es: {
          cards: [
            {
              agendaItem: "Punto 4 - Aprobación del contrato",
              whatIsHappening: ["El concejo considerará un contrato de $100 para mantener parques."],
              whyItMatters: "El contrato afecta el mantenimiento de los parques.",
              whoItAffects: ["usuarios del parque"],
              status: "Upcoming vote",
              commentWindow: {
                opens: "No indicado en el documento fuente.",
                closes: "5:00 PM del 12 de junio de 2026"
              },
              howToAct: {
                attend: "Asista a la reunión a las 7:00 PM.",
                email: "Envíe comentarios a clerk@example.com antes del 12 de junio de 2026.",
                submitComment: "No indicado en el documento fuente."
              }
            }
          ]
        }
      }
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText: "Item 4 - Contract approval. The council will consider a $100 contract at 7:00 PM.",
      onIssue: (issue) => issues.push(issue)
    }
  );

  assert.equal(result.cards.length, 1);
  assert.deepEqual(result.cards[0].howToAct, {
    attend: "Attend the meeting at 7:00 PM.",
    email: missing,
    submitComment: missing
  });
  // The deadline must not come back from the email text that was removed.
  assert.equal(result.cards[0].commentWindow.closes, missing);

  const spanish = result.translations?.es?.cards[0];
  assert.equal(spanish?.howToAct.attend, "Asista a la reunión a las 7:00 PM.");
  assert.equal(spanish?.howToAct.email, "No indicado en el documento fuente.");
  assert.equal(spanish?.commentWindow.closes, "No indicado en el documento fuente.");

  const removed = issues.filter((issue) => issue.value?.includes("clerk@example.com"));
  assert.equal(removed.length, 1);
  assert.equal(removed[0].outcome, "warning");
});

test("instructions to name the item in a comment are kept", () => {
  const submit = (instruction: string, agendaNumber: string, rowText: string) => {
    const meeting = itemScopedMeeting();
    Object.assign(meeting.items![0], { agendaNumber, rowText });
    const missing = "Not listed in the source document.";
    const result = validateSimpleCitySummary(
      {
        ...baseSummary,
        cards: [groundedCard({
          sourceItemId: "item-parks",
          howToAct: { attend: missing, email: instruction, submitComment: missing }
        })]
      },
      validationOptionsForMeeting(meeting)
    );
    return result.cards[0].howToAct.email;
  };
  const instruction = "Write 'agenda item 8.C' in the subject line.";
  const text = "The park maintenance contract costs $100.";
  assert.equal(submit(instruction, "8.C", text), instruction);
  // Redwood City prints the number only in the item's text.
  assert.equal(submit(instruction, "4", `8.C. ${text}`), instruction);
  assert.equal(submit(instruction, "9.A", text), "Not listed in the source document.");
});

test("an unsupported fact in the summary still rejects the card", () => {
  const issues: Array<{ value?: string; outcome?: string }> = [];
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard({ whatIsHappening: ["The council will consider a $900 contract."] })]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      sourceText: "Item 4 - Contract approval. The council will consider a $100 contract at 7:00 PM.",
      onIssue: (issue) => issues.push(issue)
    }
  );
  assert.equal(result.cards.length, 0);
  assert.ok(issues.some((issue) => issue.value === "$900" && issue.outcome === "reject"));
});

test("drops historical outcome statuses from upcoming meeting cards", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard({ status: "Passed" })]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText: "Item 4 - Contract approval. The council will consider a $100 contract at 7:00 PM.",
      meetingStatus: "Upcoming"
    }
  );

  assert.equal(result.cards.length, 0);
});

test("accepts routine approval as a current procedural status", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          agendaItem: "Approve meeting minutes",
          whatIsHappening: ["The council will approve its meeting minutes."],
          whyItMatters: "The minutes provide the official record of the meeting.",
          categoryTags: ["City Services"],
          status: "Routine approval",
          confidence: "medium"
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText: "Approve meeting minutes. The council will approve its meeting minutes. The minutes provide the official record of the meeting. Attend at 7:00 PM.",
      meetingStatus: "Upcoming"
    }
  );

  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0].status, "Routine approval");
});

test("keeps at most two unique supported topics in model order", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          categoryTags: [
            "Transportation",
            "Transportation",
            "City Services",
            "Public Safety"
          ]
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText: "Item 4 - Contract approval. The council will consider a $100 contract at 7:00 PM."
    }
  );

  assert.deepEqual(result.cards[0].categoryTags, ["Transportation", "City Services"]);
});

test("rejects English cards that leaked Spanish translation text", () => {
  const issues: Array<{ reason: string; repairable?: boolean }> = [];
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          commentWindow: {
            opens: "Not listed in the source document.",
            closes: "5:00 PM del 17 de agosto de 2026"
          },
          howToAct: {
            attend: "Asistir en persona en el Edificio de Administración del Condado.",
            email: "Not listed in the source document.",
            submitComment: "Enviar comentario escrito antes de las 5:00 PM al correo del Secretario."
          }
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText:
        "Item 4 - Contract approval. The council will consider a $100 contract at 7:00 PM. Written comments are due by 5:00 PM on August 17, 2026 at the County Administration Building.",
      onIssue: (issue) => issues.push(issue)
    }
  );

  assert.equal(result.cards.length, 0);
  assert.equal(
    issues.some((issue) => issue.repairable && /leaked Spanish/.test(issue.reason)),
    true
  );
});

test("keeps English cards that carry Spanish place names", () => {
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [
        groundedCard({
          howToAct: {
            attend: "Attend in person at De La Guerra Plaza in Santa Barbara.",
            email: "Not listed in the source document.",
            submitComment: "Not listed in the source document."
          }
        })
      ]
    },
    {
      fallbackSource: "https://city.example/agendas/4",
      allowedSourceUrls: ["https://city.example/agendas/4"],
      sourceText:
        "Item 4 - Contract approval. The council will consider a $100 contract at De La Guerra Plaza in Santa Barbara."
    }
  );

  assert.equal(result.cards.length, 1);
  assert.equal(
    result.cards[0].howToAct.attend,
    "Attend in person at De La Guerra Plaza in Santa Barbara."
  );
});

function validateClaim(claim: string, source: string) {
  return validateSimpleCitySummary({ ...baseSummary, cards: [groundedCard({
    agendaItem: "Contract details", whatIsHappening: [claim],
    whyItMatters: "The contract affects residents.", howToAct: { attend: "Not listed in the source document.", email: "Not listed in the source document.", submitComment: "Not listed in the source document." }
  })] }, { sourceText: source, fallbackSource: "https://city.example/agendas/4" });
}

test("bare numbers need complete numeric matches, including joined PDF text", () => {
  assert.equal(validateClaim("The count is 200.", "The count is 2000.").cards.length, 0);
  assert.equal(validateClaim("The count is 200.", "The count is200people.").cards.length, 1);
  assert.equal(validateClaim("The count is 200.", "The count is 1,200.").cards.length, 0);
});

test("amounts must belong to their claimed subjects, even within one item", () => {
  const source = "The park contract costs $250 and the road contract costs $100.";
  assert.equal(validateClaim("The park contract costs $100 and the road contract costs $250.", source).cards.length, 0);
  assert.equal(validateClaim(source, source).cards.length, 1);
});

test("checks contradictory actions and proposed versus approved wording", () => {
  assert.equal(validateClaim("The contract eliminates park maintenance.", "The contract expands park maintenance.").cards.length, 0);
  assert.equal(validateClaim("The contract expands park maintenance.", "The contract expands park maintenance.").cards.length, 1);
  assert.equal(validateClaim("The park contract was approved.", "Staff recommends approval of the park contract.").cards.length, 0);
  assert.equal(validateClaim("The park contract was approved.", "The park contract was not approved.").cards.length, 0);
});

test("checks deadline attribution and preserves reimbursements", () => {
  assert.equal(validateClaim("Park bids are due by October 10, 2026.", "Park bids are due by October 20, 2026. Road bids are due by October 10, 2026.").cards.length, 0);
  const source = "Gilbane's amendment adds $189,940, bringing the ceiling to $5,526,565. Thompson Builders Corporation will reimburse both amendments.";
  assert.equal(validateClaim("Gilbane's amendment adds $189,940.", source).cards.length, 0);
  assert.equal(validateClaim("Gilbane's amendment adds $189,940. Thompson Builders Corporation will reimburse both amendments.", source).cards.length, 1);
});

test("placeholder and unavailable-source cards are not publishable", () => {
  assert.equal(validateClaim("Not listed in the source document.", "Arbor Day Proclamation").cards.length, 0);
  assert.equal(validateClaim("The meeting is not available.", "County assessment appeals board. The meeting is not available.").cards.length, 0);
});

test("confidence is capped per item and conflicts block publication", () => {
  const meeting = itemScopedMeeting();
  meeting.llmInputText = "Full official agenda text. ".repeat(100);
  const input = { ...baseSummary, cards: [groundedCard({ sourceItemId: "item-parks" })] };
  assert.equal(validateSimpleCitySummary(input, validationOptionsForMeeting(meeting)).cards[0].confidence, "low");
  meeting.items![0].extractionError = 'Conflicting agenda titles: Arbor Day / Meeting minutes';
  assert.equal(validateSimpleCitySummary(input, validationOptionsForMeeting(meeting)).cards.length, 0);
});

test("preserves action negation and distinguishes additional spending from ceilings", () => {
  assert.equal(validateClaim("The contract will not expand park maintenance.", "The contract will expand park maintenance.").cards.length, 0);
  assert.equal(validateClaim("The contract will expand park maintenance.", "The contract will not expand park maintenance.").cards.length, 0);
  assert.equal(validateClaim("The park contract total is $100.", "The park contract increase is $100.").cards.length, 0);
  assert.equal(validateClaim("The park contract increase is $100.", "The park contract increase is $100.").cards.length, 1);
});


test("spending preserves explicitly named payers and funding sources", () => {
  const source = "The park contract costs $100. Thompson Builders Corporation will reimburse the city.";
  assert.equal(validateClaim("The park contract costs $100. The city will reimburse the contractor.", source).cards.length, 0);
  assert.equal(validateClaim("The park contract costs $100. Thompson Builders Corporation will reimburse the city.", source).cards.length, 1);
  const funded = "The park contract costs $100. The contract is funded by the Community Benefit Fund.";
  assert.equal(validateClaim("The park contract costs $100.", funded).cards.length, 0);
  assert.equal(validateClaim("The park contract costs $100, funded by the Community Benefit Fund.", funded).cards.length, 1);
});

test("unrelated financial qualifiers do not block a correctly scoped spending summary", () => {
  for (const qualifier of [
    "The previous road contract was reimbursed by the county.",
    "The road contract will be reimbursed by the county.",
    "The road contract is funded by the General Fund."
  ]) {
    assert.equal(validateClaim("The park contract costs $100.", `The park contract costs $100. ${qualifier}`).cards.length, 1, qualifier);
  }
  const source = "The park contract costs $100. The road contract costs $250. It will be reimbursed by the county.";
  assert.equal(validateClaim("The park contract costs $100.", source).cards.length, 1);
  assert.equal(validateClaim("The road contract costs $250.", source).cards.length, 0);
});

test("funding-source names end before subsequent clauses", () => {
  for (const suffix of [" and will start next summer", ", with work starting next summer", " which also supports other projects"]) {
    const source = `The park contract costs $100. It is funded by the General Fund${suffix}.`;
    assert.equal(validateClaim("The park contract costs $100, funded by the General Fund.", source).cards.length, 1, suffix);
    assert.equal(validateClaim("The park contract costs $100.", source).cards.length, 0, suffix);
  }
  const joint = "The park contract costs $100. It is funded by the General Fund and the Community Benefit Fund.";
  assert.equal(validateClaim("The park contract costs $100, funded by the General Fund.", joint).cards.length, 0);
  assert.equal(validateClaim("The park contract costs $100, funded by the General Fund and the Community Benefit Fund.", joint).cards.length, 1);
});

test("an evening meeting's day-prior deadline is the previous Pacific day", () => {
  const meeting = itemScopedMeeting();
  const issues: Array<{ reason: string; value?: string }> = [];
  // 6 PM Pacific is already the next day in UTC.
  meeting.dateText = "August 11, 2026 6:00 PM";
  meeting.llmInputText = [
    "Current agenda and meeting-wide participation context:",
    "Written comments may be emailed by 5:00 PM on the day prior to the meeting.",
    "Current meeting agenda items (use each block only for its named item):",
    meeting.llmInputText
  ].join("\n");

  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      cards: [groundedCard({
        sourceItemId: "item-parks",
        commentWindow: {
          opens: "Not listed in the source document.",
          closes: "5:00 PM on August 10, 2026"
        }
      })]
    },
    validationOptionsForMeeting(meeting, (issue) => issues.push(issue))
  );

  assert.equal(result.cards.length, 1, JSON.stringify(issues));
});

test("keeps two distinct source items that share a title", () => {
  const meeting = itemScopedMeeting();
  const title = "Conference with Legal Counsel - Existing Litigation";
  meeting.items = (meeting.items || []).map((item) => ({ ...item, title, action: null, rowText: title }));
  meeting.llmInputText = `${title}\n${title}`;
  const issues: Array<{ reason: string; value?: string }> = [];
  const card = (sourceItemId: string) => groundedCard({
    sourceItemId,
    agendaItem: title,
    whatIsHappening: ["The council will meet privately with its lawyers about existing litigation."],
    whyItMatters: "The council gets legal advice about a lawsuit.",
    whoItAffects: ["residents"],
    categoryTags: ["Parks & Environment"],
    status: "Under discussion"
  });

  const result = validateSimpleCitySummary(
    { ...baseSummary, cards: [card("item-parks"), card("item-roads")] },
    validationOptionsForMeeting(meeting, (issue) => issues.push(issue))
  );

  assert.deepEqual(
    result.cards.map((entry) => entry.sourceItemId),
    ["item-parks", "item-roads"],
    JSON.stringify(issues)
  );
});

test("rejects a Passed card when the official record shows the item was continued", () => {
  const meeting = itemScopedMeeting();
  meeting.status = "Past";
  meeting.items = (meeting.items || []).map((item) =>
    item.externalId === "item-parks" ? { ...item, action: "CONTINUED", result: "Pass" } : item
  );
  const issues: Array<{ reason: string }> = [];
  const result = validateSimpleCitySummary(
    {
      ...baseSummary,
      meetingSummary: { ...baseSummary.meetingSummary, status: "Past" },
      cards: [groundedCard({ sourceItemId: "item-parks", status: "Passed" })]
    },
    validationOptionsForMeeting(meeting, (issue) => issues.push(issue))
  );

  assert.equal(result.cards.length, 0);
  assert.ok(issues.some((issue) => /continued/.test(issue.reason)), JSON.stringify(issues));
});

test("asks for a repair when a card reports the start of a process as its final decision", () => {
  const sourceText =
    "Agenda item 66. Initiating Landmark Designation - Valencia Rose. Resolution initiating landmark designation for Valencia Rose. 7:00 PM.";
  const validate = (point: string) => {
    const issues: Array<{ reason: string; repairable?: boolean }> = [];
    const result = validateSimpleCitySummary(
      {
        ...baseSummary,
        cards: [groundedCard({
          sourceItemId: "item-66",
          agendaItem: "Landmark status for Valencia Rose",
          whatIsHappening: [point],
          whyItMatters: "It concerns a historic building."
        })]
      },
      {
        fallbackSource: "https://city.example/agendas/4",
        allowedSourceUrls: ["https://city.example/agendas/4"],
        allowedSourceItemIds: ["item-66"],
        sourceText,
        sourceTextForCard: () => sourceText,
        sourceIdentityForCard: () => ({ title: "Initiating Landmark Designation - Valencia Rose", agendaNumber: "66" }),
        onIssue: (issue) => issues.push(issue)
      }
    );
    return { cards: result.cards.length, issue: issues.find((issue) => /only initiates/.test(issue.reason)) };
  };

  const dropped = validate("The Board will adopt a resolution designating Valencia Rose as a landmark.");
  assert.equal(dropped.cards, 0);
  assert.equal(dropped.issue?.repairable, true);
  assert.equal(validate("The Board will consider starting landmark designation for Valencia Rose.").cards, 1);
});
