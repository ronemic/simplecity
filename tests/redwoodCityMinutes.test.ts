import assert from "node:assert/strict";
import test from "node:test";
import { redwoodCityMinutesResult } from "@/lib/outcomes/redwoodCityMinutes";
import type { AgendaItem } from "@/lib/types";

// Wording and lost spaces as saved from Redwood City's 2026 minutes.
const MINUTES = `
6. PUBLIC COMMENT ONTHECONSENT CALENDAR, MATTERS OFCOUNCIL INTEREST AND
ITEMS NOT ON THE AGENDA
7. CONSENTCALENDAR
Motion and second, Howard and Chu, to approve all items on the Consent Calendar,
except items7A, 7 Eand 7D, passed unanimously byroll callvote.
Motionandsecond, GeeandHoward, to approve item7A, passed6-0-1 with Council Member Churecused.
7.A. AgreementforServiceswithUrbanFutures, Inc. to provide MunicipalAdvisoryServices
7.B. Finalacceptanceof the relocationof the Cityof Redwood City’s 24-inchRecycledWater
Transmission Main
7.D. Approve a parcel map for the Veterans Memorial Building
7.E. Adopt a resolution supporting the Central El Camino Real Plan
8. STAFF REPORTS
8.A. Introduce an ordinance amending the Redwood City Municipal Code related to
Motorized Vending
Motion and second, Eakin and Howard, to waive the first reading and introduce an
ordinance with a friendly amendment to Section 20.219. Motion passed 6-0-1 by rollcall vote.
8.B. Accept certification of an initiative to impose additional rent control
Motion andsecond, Gee andHoward, to: 1. Accept certification; and 2. Continue this item to a
date certain. The motion passed 6-0-1 by electronicvote.
9. MATTERS OF COUNCIL INTEREST
9.A. City Council appointments to the Board of Port Commissioners
Motion and second, Gee and Chu, to authorize use of the current applicant pool to fill
vacancies, passed unanimously byrollcall vote.
9.B. Response to the Grand Jury report on license plate cameras
Motionandsecond, to approve the letter, passed 5-1-1 with one opposed.
Motionandsecond, SturkenandHowardto extendthemeetingto 11:15p.m., passed 6-1.
`;

const result = (agendaNumber: string | null, title: string) =>
  redwoodCityMinutesResult({ agendaNumber, title } as AgendaItem, MINUTES)?.result ?? null;

test("consent items take the calendar's vote, and pulled items their own", () => {
  assert.equal(result("7.B", "Final acceptance of the relocation of the City of Redwood City’s 24-inch Recycled Water Transmission Main"), "Approved on the Consent Calendar, passed unanimously");
  assert.equal(result("7.A", "Agreement for Services with Urban Futures, Inc. to provide Municipal Advisory Services"), "Approved separately from the Consent Calendar, passed 6-0-1");
  // Pulled, but no vote of its own was recorded.
  assert.equal(result("7.D", "Approve a parcel map for the Veterans Memorial Building"), null);
  assert.equal(result("7.E", "Adopt a resolution supporting the Central El Camino Real Plan"), null);
});

test("the item's number and title must both agree with the minutes", () => {
  assert.equal(result("7.B", "Approve a parcel map for the Veterans Memorial Building"), null);
  assert.equal(result(null, "Final acceptance of the relocation of the City"), null);
  // The previous item's last line can run into the title.
  assert.equal(
    result(null, "This is not a project under California Environmental Quality Act (CEQA) 7.B. Final acceptance of the relocation of the City of Redwood City’s"),
    "Approved on the Consent Calendar, passed unanimously"
  );
});

test("other items need one motion that approves the item itself", () => {
  assert.equal(result("8.A", "Introduce an ordinance amending the Redwood City Municipal Code"), "Motion passed as amended 6-0-1");
  assert.equal(result("8.B", "Accept certification of an initiative to impose additional rent control"), null);
  assert.equal(result("9.A", "City Council appointments to the Board of Port Commissioners"), null);
  assert.equal(result("9.B", "Response to the Grand Jury report on license plate cameras"), "Motion passed 5-1-1");
});
