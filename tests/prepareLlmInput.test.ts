import assert from "node:assert/strict";
import test from "node:test";
import {
  authoritativeAgendaItemSourceIds,
  buildLlmReadyMeeting,
  hasAgendaToSummarize,
  isMeetingCancelled,
  MAX_CHARS_FOR_LLM
} from "@/lib/scraper/prepareLlmInput";
import { extractMeetingWideParticipationContext, MAX_SHARED_PROMPT_CONTEXT_CHARS } from "@/lib/scraper/agendaItemContext";
import { sharedAgendaSummaryInput } from "@/lib/llm/agendaItemReuse";
import { buildAgendaItemSummaryBatches } from "@/lib/llm/groq";
import { classifyCivicClerkFile } from "@/lib/sources/civicclerk";
import type { PrimeGovMeeting } from "@/lib/types";

function repeatSentence(sentence: string, count: number) {
  return Array.from({ length: count }, () => sentence).join(" ");
}

test("complete official item inventories replace PDF-derived fragments for any adapter", async () => {
  const meeting = {
    jurisdictionSlug: "example-jurisdiction",
    agendaItemInventoryComplete: true,
    items: [
      {
        externalId: "official-item-118874",
        title: "Consider a catalytic-converter ordinance"
      }
    ]
  } as PrimeGovMeeting;

  assert.deepEqual(authoritativeAgendaItemSourceIds(meeting), [
    "official-item-118874"
  ]);
  assert.equal(
    authoritativeAgendaItemSourceIds({
      ...meeting,
      agendaItemInventoryComplete: false
    }),
    null
  );
  assert.equal(
    authoritativeAgendaItemSourceIds({
      ...meeting,
      agendaItemInventoryComplete: undefined
    } as PrimeGovMeeting),
    null
  );

  const prepared = await buildLlmReadyMeeting({
    ...meeting,
    section: "Upcoming Meetings",
    title: "Board of Supervisors",
    dateText: "August 18, 2026",
    timeText: "9:00 AM",
    rowText: "Board of Supervisors August 18, 2026",
    hasHtmlAgenda: false,
    hasPdf: true,
    documents: [
      {
        type: "Agenda",
        label: "Agenda",
        url: "https://county.example/agenda.pdf",
        extractedText: repeatSentence(
          "5.64 MWh battery energy storage system. A-29) Consider the actual item.",
          20
        )
      }
    ],
    items: [
      {
        externalId: "official-item-118874",
        fileNumber: "26-00732",
        agendaNumber: "A-29",
        itemType: "Administrative Item",
        title: "Consider the Calle Real battery storage project",
        action: null,
        result: null,
        sourceUrl: "https://county.example/item/118874",
        rowText: "A-29 26-00732 Consider the Calle Real battery storage project"
      }
    ]
  } as PrimeGovMeeting);

  assert.deepEqual((prepared.items || []).map((item) => item.externalId), [
    "official-item-118874"
  ]);
  assert.ok(
    prepared.extractionNotes.some((note) =>
      note.includes("PDF text was retained as evidence but not reparsed")
    )
  );
});

test("falls back to packet text when the agenda document is unreadable", async () => {
  const packetText = repeatSentence(
    "Item 7 approves a $100 contract for playground repairs at Central Park.",
    12
  );
  const meeting: PrimeGovMeeting = {
    section: "Upcoming Meetings",
    title: "City Council",
    dateText: "June 13, 2026",
    timeText: "7:00 PM",
    meetingType: "City Council",
    rowText: "City Council June 13, 2026 7:00 PM Agenda Packet",
    hasHtmlAgenda: false,
    hasPdf: true,
    documents: [
      {
        type: "Agenda",
        label: "Agenda",
        url: "https://city.example/agenda.pdf",
        extractedText: "Scanned"
      },
      {
        type: "Agenda Packet",
        label: "Agenda Packet",
        url: "https://city.example/packet.pdf",
        extractedText: packetText
      }
    ]
  };

  const prepared = await buildLlmReadyMeeting(meeting);

  assert.equal(prepared.sourceType, "Agenda Packet");
  assert.equal(prepared.sourceUrl, "https://city.example/packet.pdf");
  assert.match(prepared.llmInputText, /playground repairs/);
  assert.ok(
    prepared.extractionNotes.some((note) => note.includes("Agenda document had little"))
  );
});

test("cancelled meetings never expose stale agenda or packet text to the LLM", async () => {
  const meeting: PrimeGovMeeting = {
    section: "Upcoming Meetings",
    title: "Cancelled City Council",
    dateText: "August 12, 2026",
    timeText: "7:00 PM",
    meetingType: "City Council",
    rowText: "City Council August 12, 2026 - Cancelled",
    status: "Cancelled",
    sourceUrl: "https://city.example/meeting",
    hasHtmlAgenda: false,
    hasPdf: true,
    documents: [
      {
        type: "Agenda Packet",
        label: "Agenda Packet",
        url: "https://city.example/stale-packet.pdf",
        extractedText: repeatSentence(
          "Approve a contract that is no longer scheduled for consideration.",
          20
        )
      },
      {
        type: "Notice of Cancellation",
        label: "Notice of Cancellation",
        url: "https://city.example/cancellation.pdf",
        extractedText: "The August 12 City Council meeting has been cancelled."
      }
    ]
  };

  const prepared = await buildLlmReadyMeeting(meeting);

  assert.equal(prepared.status, "Cancelled");
  assert.equal(prepared.sourceType, "Notice of Cancellation");
  assert.equal(prepared.sourceUrl, "https://city.example/cancellation.pdf");
  assert.equal(prepared.llmInputText, "");
  assert.ok(
    prepared.extractionNotes.some((note) =>
      note.includes("not sent for decision-card summarization")
    )
  );
});

test("recognizes a cancellation notice published under an Agenda link", async () => {
  const meeting: PrimeGovMeeting = {
    jurisdictionSlug: "los-altos",
    section: "Past Meetings",
    title: "Planning Commission",
    dateText: "July 16, 2026",
    meetingType: "Planning Commission",
    rowText: "Planning Commission July 16, 2026 Agenda",
    status: "Past",
    hasHtmlAgenda: false,
    hasPdf: true,
    documents: [{
      type: "Agenda",
      label: "Agenda",
      url: "https://city.example/cancellation.pdf",
      extractedText: repeatSentence(
        "CANCELLATION NOTICE The regular Planning Commission meeting has been cancelled.",
        5
      )
    }]
  };

  const prepared = await buildLlmReadyMeeting(meeting);

  assert.equal(prepared.status, "Cancelled");
  assert.equal(prepared.sourceType, "Cancellation");
  assert.equal(prepared.llmInputText, "");
  assert.deepEqual(prepared.items, []);
  assert.ok(prepared.extractionNotes.some((note) => note.includes("cancellation notice")));
});

test("uses a valid packet instead of a challenge-page agenda", async () => {
  const challengeText = repeatSentence(
    "Access denied. Verify that you are human before continuing to the requested agenda.",
    12
  );
  const packetText = repeatSentence(
    "Item 7 approves a contract for playground repairs at Central Park.",
    12
  );
  const meeting: PrimeGovMeeting = {
    section: "Upcoming Meetings",
    title: "City Council",
    dateText: "June 13, 2026",
    timeText: "7:00 PM",
    meetingType: "City Council",
    rowText: "City Council June 13, 2026 7:00 PM Agenda Packet",
    hasHtmlAgenda: false,
    hasPdf: true,
    documents: [
      {
        type: "Agenda",
        label: "Agenda",
        url: "https://city.example/agenda.pdf",
        extractedText: challengeText
      },
      {
        type: "Agenda Packet",
        label: "Agenda Packet",
        url: "https://city.example/packet.pdf",
        extractedText: packetText
      }
    ]
  };

  const prepared = await buildLlmReadyMeeting(meeting);

  assert.equal(prepared.sourceType, "Agenda Packet");
  assert.equal(prepared.sourceUrl, "https://city.example/packet.pdf");
  assert.match(prepared.llmInputText, /playground repairs/);
  assert.doesNotMatch(prepared.llmInputText, /Access denied|Verify that you are human/);
});

test("uses Accessible Agenda text before packet text for Mountain View", async () => {
  const accessibleAgendaText = repeatSentence(
    "Item 4 considers a safe routes project near downtown Mountain View.",
    12
  );
  const packetText = repeatSentence(
    "This large packet contains backup material for many agenda items.",
    12
  );
  const meeting: PrimeGovMeeting = {
    jurisdictionSlug: "mountain-view",
    section: "Upcoming Meetings",
    title: "City Council",
    dateText: "6/23/2026",
    timeText: "6:30 PM",
    meetingType: "City Council",
    rowText: "City Council 6/23/2026 6:30 PM Agenda Accessible Agenda Agenda Packet",
    hasHtmlAgenda: true,
    hasPdf: true,
    documents: [
      {
        type: "Agenda",
        label: "Agenda",
        url: "https://mountainview.example/agenda.pdf",
        extractedText: "Scanned"
      },
      {
        type: "Accessible Agenda",
        label: "Accessible Agenda",
        url: "https://mountainview.example/accessible-agenda",
        localPath: "/tmp/accessible-agenda.html",
        extractedText: accessibleAgendaText
      },
      {
        type: "Agenda Packet",
        label: "Agenda Packet",
        url: "https://mountainview.example/packet.pdf",
        extractedText: packetText
      }
    ]
  };

  const prepared = await buildLlmReadyMeeting(meeting);

  assert.equal(prepared.sourceType, "Accessible Agenda HTML");
  assert.equal(prepared.sourceUrl, "https://mountainview.example/accessible-agenda");
  assert.match(prepared.llmInputText, /safe routes project/);
  assert.doesNotMatch(prepared.llmInputText, /large packet/);
});

test("rejects PrimeGov translation chrome and falls back to the official agenda PDF", async () => {
  const agendaText = `
CITY COUNCIL REGULAR MEETING AGENDA
Residents may email comments to clerk@city.example.
1. CALL TO ORDER
2. Library renovation contract
Recommendation: Approve the library renovation contract.
3. ADJOURNMENT
${repeatSentence("Official agenda instructions.", 20)}
`;
  const meeting: PrimeGovMeeting = {
    section: "Upcoming Meetings",
    title: "City Council",
    dateText: "July 20, 2026",
    meetingType: "City Council",
    rowText: "City Council July 20, 2026 HTML Agenda Agenda",
    hasHtmlAgenda: true,
    hasPdf: true,
    htmlAgendaText: `Select Language ${repeatSentence(
      "Abkhaz Acehnese Afrikaans Albanian Arabic",
      100
    )} Powered by Translate`,
    documents: [
      {
        type: "HTML Agenda",
        label: "HTML Agenda",
        url: "https://city.primegov.com/Portal/Meeting?meetingTemplateId=1"
      },
      {
        type: "Agenda",
        label: "Agenda",
        url: "https://city.primegov.com/Public/CompiledDocument?id=agenda",
        extractedText: agendaText
      }
    ]
  };

  const prepared = await buildLlmReadyMeeting(meeting);

  assert.equal(prepared.sourceType, "Agenda");
  assert.match(prepared.llmInputText, /Library renovation contract/);
  assert.doesNotMatch(prepared.llmInputText, /Select Language|Abkhaz/);
  assert.ok(
    prepared.extractionNotes.some((note) =>
      note.includes("did not contain structured official agenda content")
    )
  );
});

test("structures an unnumbered current agenda and excludes historical packet pages", async () => {
  const packetText = `
CITY COMMISSION SPECIAL MEETING AGENDA
Residents may email comments to clerk@city.example.
CALL TO ORDER AND ROLL CALL
DISCUSSION AND ACTION
Draft Committee Workplan
Recommendation:
1. Receive an informational report.
1. Provide direction and consider adoption of the workplan.
Public Hearing on Sewer Service Charges
Recommendation:
1. Receive an informational report on the charges.
1. The regional board will consider approval at a later meeting.
ADJOURNMENT
This packet is available 72 hours before the meeting.
COMMITTEE REPORTS 3.1
CITY COMMISSION STAFF REPORT
SUBJECT: Historical contract award
Recommendation: Approve the historical contract.
${repeatSentence("Historical supporting material.", 20)}
`;
  const meeting: PrimeGovMeeting = {
    externalId: "commission-2026-07-14",
    section: "Upcoming Meetings",
    title: "Commission",
    dateText: "July 14, 2026",
    meetingType: "Commission",
    rowText: "Commission July 14, 2026 Agenda Packet",
    status: "Upcoming",
    sourceUrl: "https://city.example/agenda",
    hasHtmlAgenda: false,
    hasPdf: true,
    documents: [
      {
        type: "Agenda Packet",
        label: "Agenda Packet",
        url: "https://city.example/packet.pdf",
        extractedText: packetText
      }
    ]
  };

  const prepared = await buildLlmReadyMeeting(meeting);

  assert.deepEqual(
    prepared.items?.map((item) => item.title),
    ["Draft Committee Workplan", "Public Hearing on Sewer Service Charges"]
  );
  assert.match(prepared.llmInputText, /clerk@city\.example/);
  assert.doesNotMatch(prepared.llmInputText, /Historical contract award/);
  assert.doesNotMatch(prepared.llmInputText, /72 hours before/);
});

test("keeps meeting-wide participation context ahead of oversized item inventories", async () => {
  const agendaText = `
CITY COMMISSION REGULAR MEETING AGENDA
Join online with meeting ID 846 9472 6242.
Email comments to planning.commission@menlopark.gov.
1. CALL TO ORDER
2. Contract approval
Recommendation: Approve the contract.
3. ADJOURNMENT
${repeatSentence("Agenda source context.", 20)}
`;
  const meeting: PrimeGovMeeting = {
    externalId: "large-commission-2026-07-13",
    section: "Upcoming Meetings",
    title: "Large Commission",
    dateText: "July 13, 2026",
    meetingType: "Commission",
    rowText: "Large Commission July 13, 2026 Agenda Packet",
    status: "Upcoming",
    sourceUrl: "https://city.example/agenda.pdf",
    hasHtmlAgenda: false,
    hasPdf: true,
    documents: [
      {
        type: "Agenda Packet",
        label: "Agenda Packet",
        url: "https://city.example/agenda.pdf",
        extractedText: agendaText
      }
    ],
    items: Array.from({ length: 20 }, (_, index) => ({
      externalId: `large-item-${index + 1}`,
      fileNumber: null,
      agendaNumber: String(index + 10),
      itemType: "Business",
      title: `Large item ${index + 1}`,
      action: "Review the item.",
      result: null,
      sourceUrl: "https://city.example/agenda.pdf",
      rowText: repeatSentence(`UNIQUE_LARGE_ITEM_${index + 1}`, 400)
    }))
  };

  const prepared = await buildLlmReadyMeeting(meeting);
  const participationContext = extractMeetingWideParticipationContext(
    prepared.llmInputText
  );

  assert.ok(prepared.llmInputText.length <= MAX_CHARS_FOR_LLM);
  assert.match(prepared.llmInputText, /Source item ID: large-item-1/);
  assert.match(prepared.llmInputText, /Source item ID: large-item-20/);
  assert.match(prepared.llmInputText, /Official title: Large item 20/);
  assert.match(participationContext, /846 9472 6242/);
  assert.match(participationContext, /planning\.commission@menlopark\.gov/);
});

test("builds agenda items before enriching their attachments for any jurisdiction", async () => {
  const agendaText = `
CITY COUNCIL AGENDA
Residents may comment in person during the meeting. ${repeatSentence(
    "The agenda lists the current business before the council.",
    8
  )}
1. CALL TO ORDER
2. Central Park playground repair contract
Recommendation: Approve the playground repair contract.
3. ADJOURNMENT
`;
  const attachmentText = repeatSentence(
    "The supporting document provides the playground repair schedule and funding details.",
    12
  );
  const meeting: PrimeGovMeeting = {
    externalId: "foster-city-council-2026-07-21",
    jurisdictionSlug: "foster-city",
    section: "Upcoming Meetings",
    title: "City Council",
    dateText: "July 21, 2026",
    meetingType: "City Council",
    rowText: "City Council July 21, 2026 Agenda",
    status: "Upcoming",
    sourceUrl: "https://city.example/agenda.pdf",
    hasHtmlAgenda: false,
    hasPdf: true,
    documents: [
      {
        type: "Agenda",
        label: "Agenda",
        url: "https://city.example/agenda.pdf",
        extractedText: agendaText
      },
      {
        type: "Attachment",
        label: "Playground Contract Staff Report",
        url: "https://city.example/playground-staff-report.pdf",
        extractedText: attachmentText,
        agendaItemNumber: "2"
      }
    ]
  };

  const prepared = await buildLlmReadyMeeting(meeting);

  assert.deepEqual(prepared.items?.map((item) => item.agendaNumber), ["2"]);
  assert.equal(prepared.items?.[0].attachments?.length, 1);
  assert.match(prepared.llmInputText, /playground repair schedule and funding details/);
  assert.ok(
    prepared.extractionNotes.some((note) =>
      note.includes("Included item-aware context from 1 agenda attachment")
    )
  );
});

test("availability messages cannot survive through the row-text fallback", async () => {
  const prepared = await buildLlmReadyMeeting({
    section: "Upcoming Meetings", title: "Assessment Appeals Board", dateText: "November 3, 2026",
    meetingType: "Assessment Appeals Board", sourceUrl: "https://county.example/meeting",
    jurisdictionSlug: "santa-clara-county", rowText: "County navigation. The meeting is not available.",
    hasHtmlAgenda: false, hasPdf: false, documents: []
  });
  assert.doesNotMatch(prepared.llmInputText, /The meeting is not available/);
  assert.ok(prepared.extractionNotes.some((note) => /source is not available/.test(note)));
});

test("an agenda item about cancelling another meeting does not cancel this one", async () => {
  const agenda = {
    type: "Agenda" as const,
    label: "Agenda",
    url: "https://city.example/agenda.pdf",
    extractedText: repeatSentence("Item 7. Consider cancellation of the December 22 regular meeting.", 20)
  };
  const meeting = {
    title: "City Council Regular Meeting",
    jurisdictionSlug: "los-altos",
    section: "Upcoming Meetings",
    status: "Upcoming",
    dateText: "December 8, 2026",
    timeText: "7:00 PM",
    rowText: "City Council Regular Meeting December 8, 2026 7:00 PM",
    items: [{
      externalId: "item-7", agendaNumber: "7", title: "Cancellation of the December 22 regular meeting",
      sourceUrl: agenda.url, rowText: "7. Cancellation of the December 22 regular meeting"
    }],
    documents: [agenda, {
      // How CivicClerk's staff report for that item is classified.
      type: classifyCivicClerkFile("Staff Report", "7. Cancellation of the December 22 regular meeting"),
      label: "Staff Report",
      url: "https://city.example/item-7.pdf",
      isAgendaItemAttachment: true
    }]
  } as unknown as PrimeGovMeeting;

  assert.equal(meeting.documents[1].type, "Notice of Cancellation");
  assert.equal(isMeetingCancelled(meeting), false);
  const prepared = await buildLlmReadyMeeting(meeting);
  assert.equal(prepared.status, "Upcoming");
  assert.equal(prepared.items?.length, 1);

  // The meeting's own notice still cancels it.
  const notice = { ...meeting.documents[1], isAgendaItemAttachment: false };
  assert.equal(isMeetingCancelled({ ...meeting, documents: [agenda, notice] }), true);
});

test("a meeting known only from its calendar listing has nothing to summarize", async () => {
  // Los Altos Hills lists its Town Hall address, which became a published card
  // about "Fast Track site development at 26379 W Fremont Rd".
  const listing: PrimeGovMeeting = {
    jurisdictionSlug: "los-altos-hills",
    section: "Upcoming Meetings",
    title: "Fast Track/Site Development",
    meetingType: "Meeting",
    dateText: "January 26, 2027",
    timeText: "10:00 AM",
    rowText:
      "Tuesday JAN 26, 2027 10:00 AM PST Fast Track/Site Development 26379 W FREMONT RD LOS ALTOS HILLS, CA 94022",
    hasHtmlAgenda: false,
    hasPdf: false,
    documents: [],
    items: []
  };
  const prepared = await buildLlmReadyMeeting(listing);
  assert.equal(prepared.sourceType, "Row Text");
  assert.notEqual(prepared.llmInputText, "");
  assert.equal(hasAgendaToSummarize(prepared), false);

  // The source's own list of items is enough, even before an agenda is posted.
  const withItems = await buildLlmReadyMeeting({
    ...listing,
    items: [
      { externalId: "item-1", title: "Approve a site development permit", rowText: "1. Approve a site development permit" }
    ] as PrimeGovMeeting["items"]
  });
  assert.equal(withItems.sourceType, "Row Text");
  assert.equal(hasAgendaToSummarize(withItems), true);

  // So is agenda text that no items could be read from.
  const withAgenda = await buildLlmReadyMeeting({
    ...listing,
    documents: [
      {
        type: "Agenda",
        label: "Agenda",
        url: "https://town.example/agenda.pdf",
        extractedText: repeatSentence("The following request will be considered at a public hearing.", 10)
      }
    ]
  });
  assert.notEqual(withAgenda.sourceType, "Row Text");
  assert.equal(withAgenda.items?.length, 0);
  assert.equal(hasAgendaToSummarize(withAgenda), true);

  assert.equal(hasAgendaToSummarize({ ...withAgenda, llmInputText: "" }), false);
});

test("a short cancellation notice posted as the agenda cancels its own meeting only", async () => {
  // The whole document Los Altos posted for January 7, 2027: 278 characters.
  const notice = {
    type: "Agenda" as const,
    label: "Agenda",
    url: "https://losaltos.example/cancellation.pdf",
    extractedText:
      "PLANNING COMMISSION MEETING \nCANCELLATION NOTICE \n \n \n 6:00 PM - Thursday, January 7, 2027 \n \n" +
      "Community Meeting Chambers, Los Altos City Hall \n1 North San Antonio Road, Los Altos, CA \n \n \n" +
      "NOTICE TO THE PUBLIC \nThe Planning Commission meeting of January 7, 2027 has been cancelled."
  };
  const meeting: PrimeGovMeeting = {
    jurisdictionSlug: "los-altos",
    section: "Upcoming Meetings",
    title: "Planning Commission Meeting",
    meetingType: "Meeting",
    dateText: "Jan 7, 2027",
    timeText: "6:00 PM PST",
    rowText:
      "Thursday JAN 7, 2027 6:00 PM PST Planning Commission Meeting Community Meeting Chambers, Los Altos City Hall 1 North San Antonio Road Los Altos, CA 94022",
    status: "Upcoming",
    hasHtmlAgenda: false,
    hasPdf: true,
    documents: [notice],
    items: []
  };
  const build = (changes: Partial<PrimeGovMeeting>) =>
    buildLlmReadyMeeting({ ...structuredClone(meeting), ...changes });

  const cancelled = await build({});
  assert.equal(cancelled.status, "Cancelled");
  assert.equal(cancelled.sourceType, "Cancellation");
  assert.equal(cancelled.sourceUrl, notice.url);
  assert.equal(cancelled.llmInputText, "");

  // The same notice left on the meeting that replaced it.
  const replacement = await build({ dateText: "Jan 14, 2027" });
  assert.equal(replacement.status, "Upcoming");

  // A real agenda beside a notice, as when a special meeting takes a regular one's place.
  const agenda = {
    type: "Agenda Packet" as const,
    label: "Agenda Packet",
    url: "https://losaltos.example/packet.pdf",
    extractedText: repeatSentence("1. Approve the design review for a new two-story house.", 12)
  };
  const special = await build({ documents: [notice, agenda] });
  assert.equal(special.status, "Upcoming");
  assert.equal(special.sourceUrl, agenda.url);

  // Agenda items read from the source also mean the meeting is on.
  const listed = await build({
    items: [
      { externalId: "item-1", title: "Approve a design review", rowText: "1. Approve a design review" }
    ] as PrimeGovMeeting["items"]
  });
  assert.equal(listed.status, "Upcoming");

  // A file attached to an agenda item is about that item, not this meeting.
  const attached = await build({ documents: [{ ...notice, isAgendaItemAttachment: true }] });
  assert.equal(attached.status, "Upcoming");
});

test("sends late comment rules with every request without rewriting existing cards", async () => {
  const build = (rule: string) => buildLlmReadyMeeting({
    externalId: "late-comment-rule",
    section: "Upcoming Meetings",
    title: "City Council",
    dateText: "January 11, 2027",
    meetingType: "City Council",
    rowText: "City Council January 11, 2027 Agenda",
    status: "Upcoming",
    sourceUrl: "https://city.example/agenda.pdf",
    hasHtmlAgenda: false,
    hasPdf: true,
    documents: [{
      type: "Agenda",
      label: "Agenda",
      url: "https://city.example/agenda.pdf",
      extractedText: `CITY COUNCIL AGENDA
Join by telephone: (408) 638-0968.
${repeatSentence("The agenda lists the current business before the council.", 8)}
1. CALL TO ORDER
2. Central Park playground repair contract
Recommendation: Approve the playground repair contract.
3. ADJOURNMENT
${rule}
`
    }]
  });
  const withRule = await build("Send comments to: clerk@city.example until 4 p.m. the day of the meeting.");
  const withoutRule = await build("");

  const batches = buildAgendaItemSummaryBatches(withRule);
  assert.ok(batches.length > 0);
  for (const batch of batches) assert.match(batch.llmInputText, /clerk@city\.example until 4 p\.m\./);
  const context = extractMeetingWideParticipationContext(withRule.llmInputText);
  assert.ok(context.indexOf("clerk@city.example") < MAX_SHARED_PROMPT_CONTEXT_CHARS);
  assert.match(context, /638-0968/);
  assert.equal(sharedAgendaSummaryInput(withRule), sharedAgendaSummaryInput(withoutRule));
});
