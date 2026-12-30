import assert from "node:assert/strict";
import test from "node:test";
import {
  extractMeetingWideParticipationContext,
  hiddenCommentInstructions,
  extractAgendaItemsFromText,
  formatAgendaItemContexts,
  mergeAgendaItems
} from "../lib/scraper/agendaItemContext";
import type { AgendaItem, PrimeGovMeeting } from "../lib/types";

const meeting: PrimeGovMeeting = {
  externalId: "epa-pwtc-2026-07-15",
  section: "Upcoming Meetings",
  title: "Public Works and Transportation Commission",
  dateText: "Jul 15, 2026",
  meetingType: "Public Works and Transportation Commission",
  rowText: "",
  sourceUrl: "https://city.example/agenda",
  hasHtmlAgenda: false,
  hasPdf: true,
  documents: []
};

const agendaText = `
APPROVAL OF THE MINUTES
3.1 Commission Minutes
Recommendation: Approve the minutes as presented.
4. PUBLIC COMMENT
5. SPECIAL PRESENTATIONS
5.1 Canopy Informational Presentation
Recommendation: Receive a general informational presentation from Canopy.
5.2 Recology Informational Presentation
Recommendation: Receive a general informational presentation from Recology.
6. STAFF REPORTS
6.1 Draft Work Plan Framework
Recommendation: Receive an informational report. Provide comments and direction and consider adoption of the Work Plan.
EAST PALO ALTO PUBLIC WORKS AND TRANSPORTATION COMMISSION STAFF REPORT
SUBJECT: Canopy Informational Presentation
Recommendation: Receive a general informational presentation from Canopy.
Background: Canopy will explain its tree and environmental services.
`;

function mergeItem(
  agendaNumber: string,
  externalId: string,
  rowText: string,
  attachmentUrls: string[]
): AgendaItem {
  return {
    externalId,
    fileNumber: null,
    agendaNumber,
    itemType: "Business",
    title: "Library renovation contract",
    action: null,
    result: null,
    sourceUrl: "https://city.example/agenda",
    rowText,
    attachments: attachmentUrls.map((url) => ({
      type: "Staff Report",
      label: "Staff Report",
      url
    }))
  };
}

test("merges equivalent agenda-number punctuation and deduplicates attachment URLs", () => {
  const merged = mergeAgendaItems(
    [
      mergeItem(
        "7.A.",
        "existing-7a",
        "Short row",
        ["https://city.example/report.pdf"]
      )
    ],
    [
      mergeItem(
        "7.A",
        "extracted-7a",
        "Longer official agenda row with the recommended action",
        [
          "https://CITY.example/report.pdf",
          "https://city.example/exhibit.pdf"
        ]
      )
    ]
  );

  assert.equal(merged.length, 1);
  assert.equal(merged[0].agendaNumber, "7.A.");
  assert.match(merged[0].rowText, /Longer official agenda row/);
  assert.deepEqual(
    merged[0].attachments?.map((document) => document.url),
    ["https://city.example/report.pdf", "https://city.example/exhibit.pdf"]
  );
});

test("extracts shared participation instructions without leaking agenda items", () => {
  const context = extractMeetingWideParticipationContext(`
Current meeting agenda items (use each block only for its named item):
Official title: Contract approval

Current agenda and meeting-wide participation context:
REGULAR MEETING AGENDA
Join online with meeting ID 846 9472 6242.
Email comments to planning.commission@menlopark.gov.
1. CALL TO ORDER
2. Contract approval for $250
  `);

  assert.match(context, /846 9472 6242/);
  assert.match(context, /planning\.commission@menlopark\.gov/);
  assert.doesNotMatch(context, /Contract approval for \$250/);
});

test("does not treat an opening item at offset zero as shared participation context", () => {
  const context = extractMeetingWideParticipationContext(`
Current agenda and meeting-wide participation context:
1. CALL TO ORDER
2. Contract approval for $250
  `);

  assert.equal(context, "");
});

test("stops shared participation context before structured item blocks", () => {
  const context = extractMeetingWideParticipationContext(`
Current agenda and meeting-wide participation context:
Join online with meeting ID 846 9472 6242.
Current meeting agenda items (use each block only for its named item):
Official title: Contract approval for $250
  `);

  assert.match(context, /846 9472 6242/);
  assert.doesNotMatch(context, /Contract approval for \$250/);
});

test("does not expose unbounded agenda text as meeting-wide participation", () => {
  const context = extractMeetingWideParticipationContext(`
Current agenda and meeting-wide participation context:
Contract approval for $250 with no opening section marker.
  `);

  assert.equal(context, "");
});

test("extracts current numbered agenda items and their recommendations", () => {
  const items = extractAgendaItemsFromText(meeting, agendaText);
  assert.deepEqual(items.map((item) => item.agendaNumber), ["3.1", "5.1", "5.2", "6.1"]);
  assert.equal(items[0].itemType, "APPROVAL OF THE MINUTES");
  assert.match(items[0].rowText, /Agenda section: APPROVAL OF THE MINUTES/);
  assert.equal(items[1].title, "Canopy Informational Presentation");
  assert.match(items[1].action || "", /Receive a general informational presentation/);
  assert.match(items[1].rowText, /Linked staff report context/);
  assert.match(items[1].rowText, /tree and environmental services/);
  const context = formatAgendaItemContexts(items);
  assert.match(context, /Agenda item 5\.1/);
  assert.match(context, /Agenda section: APPROVAL OF THE MINUTES/);
  assert.match(context, /Recommended action: Receive a general informational presentation/);
});

test("supports common whole-number and Item-prefixed agenda formats", () => {
  const items = extractAgendaItemsFromText(
    meeting,
    "1. CALL TO ORDER 2. PUBLIC COMMENT Item 3: Library contract Recommendation: Award the library contract. 4 Transportation update Recommendation: Receive the update."
  );
  assert.deepEqual(items.map((item) => item.agendaNumber), ["3", "4"]);
  assert.match(items[0].action || "", /Award the library contract/);
  assert.match(items[1].action || "", /Receive the update/);
});

test("extracts PrimeGov whole-number items rendered on lines after an unnumbered opening", () => {
  const items = extractAgendaItemsFromText(
    meeting,
    `
CITY COUNCIL REGULAR MEETING AGENDA
CALL TO ORDER

Pledge of Allegiance

CEREMONIAL

1.

Pride Month – Proclamation

DOWNLOAD
2.

Community Access Update – Presentation

DOWNLOAD
CONSENT CALENDAR

3.

Library Renovation Contract

Approve the agreement for library renovation services.

DOWNLOAD
4.

445 South B Street Mixed-Use Development

Adopt the development agreement ordinance.

DOWNLOAD
5.

2026 Transportation Program Annual Review

Receive the annual progress update.

DOWNLOAD
ADJOURNMENT
`
  );

  assert.deepEqual(items.map((item) => item.agendaNumber), ["1", "2", "3", "4", "5"]);
  assert.equal(items[0].title, "Pride Month – Proclamation");
  assert.equal(items[2].title, "Library Renovation Contract");
  assert.match(items[2].rowText, /Approve the agreement/);
  assert.equal(items[3].title, "445 South B Street Mixed-Use Development");
  assert.equal(items[4].title, "2026 Transportation Program Annual Review");
});

test("uses lettered call-to-order and adjournment sections as current-agenda boundaries", () => {
  const items = extractAgendaItemsFromText(
    meeting,
    `
Prior packet cover material
A. CALL TO ORDER
F. PUBLIC HEARINGS
F1. Current contract
Recommendation: Approve the current contract.
H. ADJOURNMENT
1. Call To Order from attached historical minutes
2. Historical contract
Recommendation: Approve the historical contract.
`
  );

  assert.deepEqual(items.map((item) => item.agendaNumber), ["F1"]);
  assert.match(items[0].title ?? "", /Current contract/);
  assert.doesNotMatch(items[0].rowText, /Historical contract/);
});

test("does not split legal chapter numbers out of numbered agenda-item titles", () => {
  const items = extractAgendaItemsFromText(
    meeting,
    "1. CALL TO ORDER 2. CONSENT CALENDAR 2.1 Amend Chapter 11.87 of the City Code to update permits Recommendation: Adopt the ordinance. 2.2 Amend Chapter 17.78 governing accessory dwelling units Recommendation: Adopt the ordinance. 3. ADJOURNMENT"
  );

  assert.deepEqual(items.map((item) => item.agendaNumber), ["2.1", "2.2"]);
  assert.match(items[0].title ?? "", /Chapter 11\.87/);
  assert.match(items[1].title ?? "", /Chapter 17\.78/);
});

test("does not turn a number inside prose into an agenda item", () => {
  const items = extractAgendaItemsFromText(
    meeting,
    `1. CALL TO ORDER AND ROLL CALL
2. CONSENT CALENDAR
2.1 Award of contract for the Elm Street pavement rehabilitation project
Recommendation: Adopt a resolution awarding the construction contract.
Background: The corridor was last resurfaced in 2004 and has a pavement condition index of 42. Staff released an invitation for bids and received four responsive bids.
2.2 Second reading of an ordinance amending Chapter 17.78 of the Municipal Code
Recommendation: Adopt the ordinance amending accessory dwelling unit setbacks.
3. PUBLIC HEARINGS
3.1 Proposed water rate adjustment for fiscal years 2027 and 2028
Recommendation: Conduct a public hearing and adopt a resolution setting water rates.
4. ADJOURNMENT
`
  );

  // The out-of-sequence "42." belongs to item 2.1's background text. Accepting it
  // as item 42 also advanced the running section number, which discarded every
  // genuine item that followed it.
  assert.deepEqual(items.map((item) => item.agendaNumber), ["2.1", "2.2", "3.1"]);
  assert.match(items[0].rowText, /pavement condition index of 42/);
  assert.match(items[1].title ?? "", /^Second reading of an ordinance/);
  assert.match(items[2].title ?? "", /^Proposed water rate adjustment/);
});

test("keeps whole-number agenda items that skip a few unreadable numbers", () => {
  const items = extractAgendaItemsFromText(
    meeting,
    "1. CALL TO ORDER 2. PUBLIC COMMENT Item 3: Library contract Recommendation: Award the library contract. 6 Transportation update Recommendation: Receive the update."
  );

  assert.deepEqual(items.map((item) => item.agendaNumber), ["3", "6"]);
});

test("keeps numbered items whose official title starts with a lettered action", () => {
  const items = extractAgendaItemsFromText(
    meeting,
    "1. CALL TO ORDER 2. CONSENT CALENDAR 2.1 First contract Recommendation: Approve. 2.2. a) A Resolution approving the second contract b) Adopt Resolution 3. ADJOURNMENT"
  );

  assert.deepEqual(items.map((item) => item.agendaNumber), ["2.1", "2.2"]);
  assert.match(items[1].title ?? "", /^a\) A Resolution approving/);
});

test("extracts unnumbered agenda items without treating legal references as item numbers", () => {
  const items = extractAgendaItemsFromText(
    meeting,
    `
CALL TO ORDER AND ROLL CALL
DISCUSSION AND ACTION
EPASD AC Ad Hoc Committee Draft Workplan
Recommendation:
1. Receive an informational report concerning an EPASD Draft Workplan Framework.
1. Provide comments and direction and consider adoption of the workplan.
1. Select a topic within the framework to study and discuss.
Public Hearing and Approval of Previously Adopted Sewer Service Charges to
be Collected on the San Mateo County Tax Roll for FY 2026–27
Recommendation:
1. Give an informational report concerning sewer service charges pursuant to Health and Safety Code §5473–5473.4; and
1. The item will go to the EPASD Board later for approval.
FUTURE AGENDA ITEM REQUEST
Future EPASD AC Item Requests
Recommendation: Provide requests for future agenda items.
ADJOURNMENT
The packet is available 72 hours before the meeting.
COMMITTEE REPORTS 3.1
EAST PALO ALTO SANITARY DISTRICT STAFF REPORT
SUBJECT: Historical contract award
Recommendation: Approve a historical contract.
`
  );

  assert.deepEqual(
    items.map((item) => item.title),
    [
      "EPASD AC Ad Hoc Committee Draft Workplan",
      "Public Hearing and Approval of Previously Adopted Sewer Service Charges to be Collected on the San Mateo County Tax Roll for FY 2026–27"
    ]
  );
  assert.ok(items.every((item) => item.agendaNumber === null));
  assert.doesNotMatch(items.map((item) => item.rowText).join(" "), /historical contract/i);
});

test("a recommendation's numbered list does not become agenda items", () => {
  // Real shape from East Palo Alto's Sep 1, 2026 agenda packet, including the
  // page number printed directly above item 3.10.
  const items = extractAgendaItemsFromText(meeting, `
1. CALL TO ORDER AND ROLL CALL
2. APPROVAL OF THE AGENDA
3. APPROVAL OF CONSENT CALENDAR
3.8 PD Patrol Vehicles
Recommendation: Adopt the resolution
3.9 Second Amendment Retroactively Extending the Term of the Agreement
with Willdan Financial Services
Recommendation:
Adopt a resolution:
1. Finding, on the basis of this report, that the services were authorized; and
2. Authorizing the City Manager to execute the Second Amendment; and
3. Approving the City Manager to execute the Second Amendment; and
4. Ratifying payment of invoices totaling $12,000; and
5. Finding that the action is not a "project" within the meaning of CEQA.
East Palo Alto City Council September 1, 2026 Agenda

3

3.10 City Council Meeting Minutes
4. CLOSED SESSION
5. PUBLIC COMMENT
6. INFORMATIONAL REPORTS
6.1 City Council Strategic Priorities Work Plan
`);
  const numbers = items.map((item) => item.agendaNumber);
  assert.ok(numbers.includes("3.10"), "item 3.10 is kept");
  assert.equal(items.find((item) => item.agendaNumber === "3.10")?.title, "City Council Meeting Minutes");
  assert.ok(!items.some((item) => /^Finding|^Ratifying/.test(String(item.title))));
  assert.ok(numbers.includes("6.1"));
  const recommendation = items.find((item) => item.agendaNumber === "3.9")?.action || "";
  assert.match(recommendation, /1\. Finding[\s\S]*2\. Authorizing[\s\S]*4\. Ratifying[\s\S]*5\. Finding/);
});

test("a numbered step that cites another item keeps the words before the number", () => {
  // East Palo Alto, January 5, 2027. The step was dropped up to "4.1", so the
  // summary said the council would make the appointment it was asked to rescind.
  const items = extractAgendaItemsFromText(meeting, `
1. CALL TO ORDER AND ROLL CALL
2. APPROVAL OF THE AGENDA
3. APPROVAL OF CONSENT CALENDAR
4. CLOSED SESSION
5. PUBLIC COMMENT
6. SPECIAL PRESENTATIONS
7. INFORMATIONAL REPORTS
8. PUBLIC HEARINGS
9. POLICY AND ACTION
9.1 Response to December 9, 2026 Demand to Cure or Correct
Recommendation:
1. By motion, rescind the City Council's December 1, 2026 action under
Item 4.1 (Commission Appointments) appointing the alternate member of
the Planning Commission (Seat No. 8).
2. Receive the City Clerk's report that a special vacancy notice was posted.
9.2 Statewide Park Program Grant Application
Recommendation:
Adopt a resolution:
1. Authorizing the City Manager to apply for a Statewide Park Program grant of up to
$8.5 Million for Martin Luther King Junior Park Expansion Phase 1; and
2. Finding that the action is not a project under CEQA.
10. ADJOURNMENT
`);
  const action = (number: string) => items.find((item) => item.agendaNumber === number)?.action || "";
  assert.match(action("9.1"), /By motion, rescind the City Council's December 1, 2026 action under\s+(?:Item )?4\.1/);
  assert.match(action("9.1"), /2\. Receive the City Clerk's report/);
  assert.match(action("9.2"), /apply for a Statewide Park Program grant of up to \$8\.5 Million/);
});

test("numbering that restarts under a lettered section still yields items", () => {
  // Los Altos School District numbers each lettered section from 1.
  const items = extractAgendaItemsFromText(meeting, `
D. RECONVENE TO OPEN SESSION
1. Roll Call
2. Pledge of Allegiance
3. Agenda Approval
4. Closed Session Report
5. Superintendent's Update
E. CONSENT CALENDAR
1. Minutes of the August 17, 2026 Regular Meeting
2. Purchase Order Report, August 2026
3. Warrant Report, August 2026
4. Agreement with A1 Fence for Almond School
5. Construction Services Agreement with Ross Recreation - Almond School Improvements
6. Construction Services Agreement with Ross Recreation - Covington School Improvements
7. Construction Services Agreement with Ross Recreation - Oak School Improvements
`);
  assert.ok(items.some((item) => /Ross Recreation - Covington/.test(String(item.title))));
  assert.ok(items.some((item) => /Ross Recreation - Oak/.test(String(item.title))));
});

test("saved Menlo Park packet keeps rental assistance under D2 and minutes under D1", async () => {
  const { readFile } = await import("node:fs/promises");
  const text = await readFile(new URL("./fixtures/menlo-park-2026-10-07-agenda.txt", import.meta.url), "utf8");
  const items = extractAgendaItemsFromText(meeting, text);
  const minutes = items.find((item) => item.agendaNumber === "D1")!;
  const rental = items.find((item) => item.agendaNumber === "D2")!;
  assert.match(minutes.title!, /September 2/);
  assert.doesNotMatch(minutes.rowText, /rental|Linked staff report|August 5/i);
  assert.match(rental.title!, /recommendation.*rental assistance/);
  assert.match(rental.rowText, /Linked staff report context/);
  assert.match(rental.action!, /recommend approval/);
  assert.doesNotMatch(rental.rowText, /26-012-HC|subject not listed|August 5/);
});

test("reordered letter-number items do not turn prose references into headings", () => {
  const items = extractAgendaItemsFromText(meeting, `
A. Call To Order
D. Regular Business
D1. Approve the commission meeting minutes
ACTION: Motion to approve the minutes passed unanimously.
The commission reordered the agenda, moving item D3 before item D2.
D3. Select a presenter for the annual report
ACTION: Motion to select a presenter passed unanimously.
D2. Recommend a housing in-lieu fee
ACTION: Motion to recommend the fee passed unanimously.
E. Reports and Announcements
`);

  assert.deepEqual(items.map((item) => item.agendaNumber), ["D1", "D3", "D2"]);
  assert.match(items[1].title!, /^Select a presenter/);
  assert.match(items[2].title!, /^Recommend a housing in-lieu fee/);
  assert.doesNotMatch(items[1].rowText, /housing in-lieu fee/i);
});

test("saved Los Altos Hills lot factor does not create an agenda item", async () => {
  const { readFile } = await import("node:fs/promises");
  const text = await readFile(new URL("./fixtures/los-altos-hills-2026-10-13-agenda.txt", import.meta.url), "utf8");
  assert.deepEqual(extractAgendaItemsFromText(meeting, text), []);
  const items = extractAgendaItemsFromText(meeting, "1. CALL TO ORDER\n2.1 Site development at Elena Road\nLot Unit Factor: 1.098\nFloor and Development Area: 6550\n2.2 Landscape screening\nRecommendation: Approve screening.");
  assert.deepEqual(items.map((item) => item.agendaNumber), ["2.1", "2.2"]);
  assert.match(items[0].rowText, /Lot Unit Factor: 1.098.*Floor and Development Area/);
});

test("conflicting merged titles retain coherent original fields and flag the conflict", () => {
  const first = { ...mergeItem("1", "original", "Arbor Day Proclamation", []), title: "Arbor Day Proclamation" };
  const other = { ...mergeItem("1", "extracted", "Approve the April 8 meeting minutes as presented.", ["https://city.example/minutes.pdf"]), title: "Approval of meeting minutes" };
  const [result] = mergeAgendaItems([first], [other]);
  assert.equal(result.rowText, first.rowText);
  assert.deepEqual(result.attachments, []);
  assert.match(result.extractionError!, /Conflicting agenda titles/);
});

test("one item listed under two spellings of its title is not a conflict", () => {
  const merge = (left: string, right: string) => {
    const [result, ...rest] = mergeAgendaItems(
      [{ ...mergeItem("4", "original", left, []), title: left }],
      [{ ...mergeItem("4", "extracted", right, []), title: right }]
    );
    assert.equal(rest.length, 0);
    assert.equal(result.externalId, "original");
    return result;
  };
  const same: Array<[string, string]> = [
    // Santa Clara County
    ["Approve License Agreement with Vysh Inc.", "Approve License Agreement with Vysh Inc. (ID# 131290)"],
    ["BOS-2026-94 : Adopt Resolution approving the sale of property.", "Adopt Resolution approving the sale of property. (ID# 129882)"],
    ["Minutes Approval:", "Minutes Approval: a. Approve minutes of the September 18, 2026 Regular Meeting."],
    // Menlo Park
    ["Approve fiscal year 2026 -27 budget principles", "Approve fiscal year 2026-27 budget principles (Staff Report #26-055-CC)"]
  ];
  for (const [left, right] of same) {
    const result = merge(left, right);
    assert.equal(result.extractionError ?? null, null, left);
    assert.equal(result.title, left);
  }

  // A title cut off mid-sentence takes the complete one.
  for (const [left, right] of [
    ["Consider", "Consider recommendations relating to election of Officers."],
    ["Consider and make a", "Consider and make a recommendation to the Planning Commission."],
    ["Senate Bill 9 (SB", "Senate Bill 9 (SB 9) Ordinance Update"]
  ]) {
    const result = merge(left, right);
    assert.equal(result.extractionError ?? null, null, left);
    assert.equal(result.title, right);
  }

  for (const [left, right] of [
    ["Approve the February 26 meeting minutes", "Approve the March 18 meeting minutes"],
    ["Park maintenance contract", "Library maintenance contract"],
    ["Public", "Public hearing on the housing element"]
  ]) {
    assert.match(merge(left, right).extractionError!, /Conflicting agenda titles/, left);
  }
});

test("a printed heading that shares a number with a real item does not break the item", () => {
  const text = [
    "1. ROLL CALL AND PLEDGE OF ALLEGIANCE",
    "2. PRESENTATIONS FROM THE FLOOR",
    "Persons wishing to address the Commission on any subject not on the agenda are invited to do so now.",
    "3. PUBLIC HEARING Consider an ordinance on tree removal",
    "4. REPORTS FROM THE COMMISSIONERS",
    "5. COMMUNITY DEVELOPMENT DIRECTOR’S REPORT"
  ].join("\n");
  const extracted = extractAgendaItemsFromText(meeting, text);
  const headings = extracted
    .filter((item) => item.itemType === "Section Heading")
    .map((item) => item.agendaNumber);
  assert.deepEqual(headings, ["1", "2", "4", "5"]);

  const permit = { ...mergeItem("4", "permit", "Site development permit", []), title: "Site development permit at Estacada Way" };
  const merged = mergeAgendaItems([permit], extracted);
  assert.deepEqual(merged.find((item) => item.agendaNumber === "4"), permit);
});


test("wrapped and flattened property labels never turn decimal values into headings", () => {
  for (const separator of [" ", "\n"]) {
    const items = extractAgendaItemsFromText(meeting, `1. CALL TO ORDER${separator}1.1 Site development${separator}Lot Unit Factor:${separator}1.098${separator}Floor and Development Area${separator}1.2 Landscape screening`);
    assert.deepEqual(items.map((item) => item.agendaNumber), ["1.1", "1.2"]);
    assert.match(items[0].rowText, /1.098/);
  }
});

test("minutes attached after an adjournment heading with a detached first letter are not this meeting's items", () => {
  // As extracted from Menlo Park's April 15, 2026 Environmental Quality Commission packet.
  const text = [
    "A. Call To Order",
    "D. Regular Business",
    "D1. Recognize outgoing Commissioners ",
    "D2. Approve the March 18, 2026, Environmental Quality Commission meeting minutes (Attachment) ",
    "G.A",
    "djournment",
    "6620. (Posted: 4/9/2026)",
    "GULAR MEETING MINUTES – DRAFT ",
    "D1. Approve the February 26, 2026, Environmental Quality Commission meeting minutes (Attachment)",
    "ACTION: Motion and second (Hill/ Hedley), to approve the minutes, passed 7-0.",
    "E1. Reports and announcements from staff and Commissioners",
    "G.Adjournment"
  ].join("\n");
  assert.deepEqual(
    extractAgendaItemsFromText(meeting, text).map((item) => `${item.agendaNumber} ${item.title?.slice(0, 27)}`),
    ["D1 Recognize outgoing Commissi", "D2 Approve the March 18, 2026,"]
  );
});

const COUNTY_NOTICE = `Agenda
Telephone (408) 299-5001
${"-- Supporting documents are available for review before the meeting.\n".repeat(60)}`;

test("finds comment rules printed after the adjournment line", () => {
  const rule = hiddenCommentInstructions(`CITY COUNCIL AGENDA
SEE END OF AGENDA FOR OPTIONS AND INSTRUCTIONS
CALL TO ORDER
1. Contract approval
ADJOURNMENT
PUBLIC COMMENTS/REQUEST TO SPEAK
Prior to the Meeting
Send comments to: clerk@cityofsanmateo.org until 4 p.m. the day of the meeting.
By Zoom: select the “Raise Your Hand” icon and you will be called on.
`);
  assert.match(rule, /clerk@cityofsanmateo\.org until 4 p\.m\./);
  assert.match(rule, /Raise Your Hand/);
  assert.doesNotMatch(rule, /\n/);
});

test("finds comment rules below a notice too long for the shared context", () => {
  const rule = hiddenCommentInstructions(`${COUNTY_NOTICE}
Written public comments may be submitted at the meeting or emailed to BoardOperations@cob.sccgov.org.
1. Call to Order.
`);
  assert.match(rule, /^Written public comments may be submitted at the meeting or emailed to BoardOperations/);
});

test("adds no comment rule that is already shown, belongs to a report, or is not about comments", () => {
  const shown = "Email comments to clerk@city.example.\nCALL TO ORDER\n1. Contract\nADJOURNMENT\n";
  assert.equal(hiddenCommentInstructions(shown), "");
  assert.equal(hiddenCommentInstructions(
    "CALL TO ORDER\n1. Contract\nCOMMUNITY DEVELOPMENT STAFF REPORT\nSend comments to planner@other.example.\n"
  ), "");
  assert.equal(hiddenCommentInstructions(
    "CALL TO ORDER\nPUBLIC COMMENT\nADJOURNMENT\nFor a disability accommodation, email ada@city.example.\n"
  ), "");
});
