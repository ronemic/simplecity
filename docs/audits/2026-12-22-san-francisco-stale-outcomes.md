# San Francisco results the parser no longer produces

Reviewed 2026-12-22. **Applied to the production database on 2026-12-23:** 31 results deleted, 8 corrected, 4 kept.

43 saved results on published San Francisco cards are not reproduced by the current parser, before or after
[ronemic/simplecity#56](https://github.com/ronemic/simplecity/pull/56). They come from 24 meetings between June and
September 2026. Each was compared with its own item in that meeting's saved minutes (by six-digit file number) and with the
action saved from Legistar.

| Verdict | Rows | Plan |
| --- | --- | --- |
| Correct | 3 | Keep |
| Unclear | 1 | Keep |
| Wrong | 39 | Correct 8, delete 31 |

A row is wrong when its quoted evidence is page boilerplate or another item's action, or when its headline or summary
contradicts the item's own record.

**Why 31 are deleted**

- 14 items were only introduced, assigned to a committee or scheduled that day. 12 of them say "Referred", which is close to
  the truth (they were assigned to a committee), but the quote is boilerplate or another item's referral. In these 24
  meetings, 324 published cards were only assigned to a committee; the 13 that show a result are all in this list.
- 9 cards are for items the committee voted on at its June 17 meeting, not on the card's date.
- 8 are second cards for an item whose other card already shows its official result.

**Why 8 are corrected:** the item has its own recorded action that day and no other card shows it. Wording comes from the
current parser, except the summary of the June 16 hearing. The Spanish text was written for this repair.

Legistar's saved action was empty for 25 of the 41 rows with a single file number. Where present it matches an action in the
minutes, sometimes only the first of several. The full saved rows are in [the plan](2026-12-22-san-francisco-stale-outcomes.json).

## All 43 rows

| # | Meeting | File | Card | Saved headline | Quoted text comes from | Item's own record in the minutes | Verdict | Plan | Why |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 7/16/2026 Government Audit and Oversight | 250868 | Ordinance changing campaign public financing and contribution limits<br>`013318c8` | Passed | Vote on file 250867 | AMENDED 2-1 (Fielder no), then CONTINUED TO CALL OF THE CHAIR AS AMENDED, 3-0 | wrong | delete | Did not pass. A second card for this file already shows its official result |
| 2 | 7/14/2026 Board of Supervisors | 260596-260599 | Approve budget, salary, surety bond, and early care tax ordinances<br>`01acf556` | Continued | Files 260597, 260598 and 260599 (the card covers all of them) | All four ordinances CONTINUED ON FIRST READING to July 21, 11-0 (260596 as amended) | correct | keep | Matches |
| 3 | 6/22/2026 Budget and Appropriations | 260598 | Ordinance modifying Surety Bond Fund contributions<br>`0c67e9dc` | Approved | Title of file 260612 ("Previously Approved") | "The vote to RECOMMEND ... occurred during the June 17, 2026" meeting | wrong | delete | Committee's own minutes say its vote occurred at the June 17 meeting, so nothing was decided on this date; the June 17 meeting has its own card |
| 4 | 9/21/2026 Rules | 260828 | Vote on reappointing Jennifer Hand to Youth Advisory Committee<br>`0f2aabbe` | Passed | Procedural motion excusing an absent member, 2-0 | RECOMMENDED, 3-0 (Walton, Sherrill, Wong; Mandelman excused) | wrong | update | Wrong vote, and says the reappointment was approved when the committee only recommended it |
| 5 | 7/7/2026 Board of Supervisors | 260755 | Resolution to accept $200,000 grant for litigation outreach<br>`166ee786` | Referred | Standing notice about department-submitted legislation (page boilerplate) | 07/07/26 RECEIVED AND ASSIGNED to Budget and Finance Committee. Introduced only: no hearing or vote | wrong | delete | Not a decision |
| 6 | 6/23/2026 Board of Supervisors | 260698 | Ordinance to designate House of Latin Rock as landmark<br>`1705540b` | Referred | Standing notice about department-submitted legislation (page boilerplate) | 06/23/26 ASSIGNED to Land Use and Transportation Committee. Introduced only: no hearing or vote | wrong | delete | Not a decision |
| 7 | 6/22/2026 Budget and Appropriations | 260614 | Amend permit for Golden Gate Park concerts<br>`1b8a818d` | Approved with amendments | Vote on file 260723 | "The vote to RECOMMEND ... occurred during the June 17, 2026" meeting | wrong | delete | Committee's own minutes say its vote occurred at the June 17 meeting, so nothing was decided on this date; the June 17 meeting has its own card. It was not amended |
| 8 | 7/14/2026 Board of Supervisors | 260779 | Settlement of Cynthia Carrillo lawsuit for $175,000<br>`2c04f584` | Referred | Standing notice about department-submitted legislation (page boilerplate) | 07/14/26 RECEIVED AND ASSIGNED to Government Audit and Oversight Committee. Introduced only: no hearing or vote | wrong | delete | Not a decision |
| 9 | 6/30/2026 Board of Supervisors | 260768 | Motion approving the Mayor's nomination for the reappointment of Lydia So to the<br>`3d3b4231` | Approved | Charter note on what happens if the Board does not act within 60 days | 06/30/26 RECEIVED AND ASSIGNED to Rules Committee. Introduced only: no hearing or vote | wrong | delete | Says the Board approved the nomination; it had only been received |
| 10 | 6/29/2026 Rules | 260656 | Motion appointing Michael Chung (residency requirement waived), term ending Janu<br>`3f118167` | Approved with amendments | Own vote, run together with the next item | RECOMMENDED, 3-0; not amended | wrong | update | Headline says approved with amendments |
| 11 | 9/22/2026 Board of Supervisors | 260987 | Ethics Commission website requirement for campaign ads<br>`41a99865` | Referred | Referral of file 261029 | 09/22/26 ASSIGNED UNDER 30 DAY RULE to Government Audit and Oversight Committee. Introduced only: no hearing or vote | wrong | delete | Not a decision |
| 12 | 7/22/2026 Budget and Finance | 260794 | Approve rent forgiveness and reduction for Shew Yick property<br>`47c75d65` | Approved with amendments | Vote on file 260793 | AMENDED (30-day notice to the Clerk), then RECOMMENDED AS AMENDED, 3-0 | wrong | delete | Headline fits, but the summary describes 260793's amendment (striking CEQA references). A second card for this file already shows its official result |
| 13 | 9/15/2026 Board of Supervisors | 260980 | Ordinance amending the Planning Code to designate Finocchio’s, located at 500-50<br>`4a6c12b1` | Referred | Standing notice about department-submitted legislation (page boilerplate) | 09/15/26 ASSIGNED UNDER 30 DAY RULE to Land Use and Transportation Committee. Introduced only: no hearing or vote | wrong | delete | Not a decision |
| 14 | 6/25/2026 Budget and Appropriations | 260473 | Proposed Annual Salary Ordinance for Selected Departments FY 2026‑2028<br>`4ceb724f` | Passed | Vote on file 260472 | COMBINED into file 260597, 5-0 | wrong | delete | Says the Board gave final approval. A second card for this file already shows its official result |
| 15 | 7/2/2026 Government Audit and Oversight | 260538 | Inclusionary Housing program changes and fee reductions<br>`4ee35fe6` | Passed | Vote on file 260646, 3-0 | RECOMMENDED AS AMENDED, 2-1 (Fielder no) | wrong | update | Shows a unanimous vote and approval; it was a split recommendation |
| 16 | 6/24/2026 Budget and Appropriations | 260613 | Contract out adult probation and health security services<br>`58056f43` | Approved with amendments | Vote on file 260723 | "The vote that this Resolution be RECOMMENDED AS AMENDED ... occurred during the June 17, 2026" meeting | wrong | delete | Committee's own minutes say its vote occurred at the June 17 meeting, so nothing was decided on this date; the June 17 meeting has its own card |
| 17 | 6/9/2026 Board of Supervisors | 260653 | Hearing of the Board of Supervisors sitting as a Committee of the Whole on June <br>`6073c461` | Referred | Standing notice about department-submitted legislation (page boilerplate) | 06/09/26 SCHEDULED FOR PUBLIC HEARING to Board of Supervisors | wrong | delete | Scheduled, not referred |
| 18 | 7/14/2026 Board of Supervisors | — | Approve June 9 Board Meeting Minutes<br>`627be40b` | Passed | Own motion (the item has no file number) | June 9 minutes approved, 11-0 | correct | keep | Matches. The displayed vote has page text stuck to the end ("AGENDA CHANGES There were") |
| 19 | 7/6/2026 Rules | 260686 | Create Chestnut Street Entertainment Zone in San Francisco<br>`6486ac51` | Passed | Own first motion (to amend), 3-0 | AMENDED, then RECOMMENDED AS AMENDED AS A COMMITTEE REPORT, 3-0 | wrong | delete | Says the Board of Supervisors passed the ordinance; this was a committee recommendation. A second card for this file already shows its official result |
| 20 | 9/21/2026 Rules | 260899 | Reappoint members to Sweatfree Procurement Advisory Group<br>`692e1525` | Passed | Own vote | RECOMMENDED, 2-0 (Walton, Wong) | correct | keep | Right item and vote. "Passed" is older wording for a committee recommendation |
| 21 | 7/14/2026 Board of Supervisors | 260538 | Amend Inclusionary Housing Program requirements for new projects<br>`7166013c` | Continued | Motions on files 260606 to 260614 | PASSED ON FIRST READING AS AMENDED, 9-2 (Chen, Walton no) | wrong | delete | It passed and was not continued. A second card for this file already shows its official result |
| 22 | 7/21/2026 Board of Supervisors | 260808 | Settlement of Gabriel Shin lawsuit – $6,000,000 payment<br>`82764dfb` | Referred | Referral of file 260816 | 07/21/26 RECEIVED AND ASSIGNED to Government Audit and Oversight Committee. Introduced only: no hearing or vote | wrong | delete | Not a decision |
| 23 | 6/24/2026 Budget and Appropriations | 260614 | Amend permit for concerts at Golden Gate Park Polo Field<br>`86a8cdb4` | Approved with amendments | Vote on file 260723 | "The vote to RECOMMEND ... occurred during the June 17, 2026" meeting | wrong | delete | Committee's own minutes say its vote occurred at the June 17 meeting, so nothing was decided on this date; the June 17 meeting has its own card. It was not amended |
| 24 | 6/23/2026 Board of Supervisors | 260733 | Ordinance creating Downtown Market Street Entertainment Zone<br>`8a1d7d93` | Referred | Standing notice about department-submitted legislation (page boilerplate) | 06/23/26 ASSIGNED to Rules Committee. Introduced only: no hearing or vote | wrong | delete | Not a decision |
| 25 | 6/16/2026 Board of Supervisors | 260708 | Ordinance amending the Administrative Code to create the Lower Haight Entertainm<br>`99e430c9` | Referred | Standing notice about department-submitted legislation (page boilerplate) | 06/16/26 ASSIGNED UNDER 30 DAY RULE to Rules Committee. Introduced only: no hearing or vote | wrong | delete | Not a decision |
| 26 | 7/6/2026 Rules | 260766 | Appoint Vanessa Hartigan to San Francisco Port Commission<br>`9fe28251` | Amended | Motions on files 260765 and 260767 | CONTINUED TO CALL OF THE CHAIR, 3-0 | wrong | delete | Says the nomination was recommended; it was continued. A second card for this file already shows its official result |
| 27 | 6/24/2026 Budget and Appropriations | 260598 | Ordinance Allowing Pause of Surety Bond Fund Contributions<br>`a01331f6` | Approved | Title of file 260612 ("Previously Approved") | "The vote to RECOMMEND ... occurred during the June 17, 2026" meeting | wrong | delete | Committee's own minutes say its vote occurred at the June 17 meeting, so nothing was decided on this date; the June 17 meeting has its own card |
| 28 | 6/25/2026 Budget and Appropriations | 260618 | Hearing on FY 2027‑2028 Annual Salary Ordinance provisions<br>`ada78cb5` | Passed | Vote on file 260616 | "The vote for this Hearing to be HEARD AND FILED, occurred during the June 17, 2026" meeting | wrong | delete | Committee's own minutes say its vote occurred at the June 17 meeting, so nothing was decided on this date; the June 17 meeting has its own card |
| 29 | 7/15/2026 Budget and Finance | 260725 | Increase Sigillo plumbing supplies contract by $12.31 M<br>`b103fbed` | Approved with amendments | Vote on file 260673 | RECOMMENDED, 3-0; not amended | wrong | delete | Headline says approved with amendments. A second card for this file already shows its official result |
| 30 | 9/14/2026 Rules | 260705 | Appointment of seven members to Sunshine Ordinance Task Force<br>`bae6bd02` | Amended | Motion on file 260862 | RECOMMENDED, 3-0; not amended | wrong | update | Says the item was amended |
| 31 | 6/9/2026 Board of Supervisors | 251213 | Ordinance amending the Planning Code to exempt 100% affordable housing developme<br>`c0007283` | Referred | Standing notice about department-submitted legislation (page boilerplate) | 06/09/26 SUBSTITUTED AND ASSIGNED to Land Use and Transportation Committee. No hearing or vote | wrong | delete | Not a decision |
| 32 | 6/22/2026 Budget and Appropriations | 260613 | Contract private providers for protective and health security services<br>`c361b93a` | Approved with amendments | Vote on file 260723 | "The vote that this Resolution be RECOMMENDED AS AMENDED ... occurred during the June 17, 2026" meeting | wrong | delete | Committee's own minutes say its vote occurred at the June 17 meeting, so nothing was decided on this date; the June 17 meeting has its own card |
| 33 | 6/15/2026 Rules | 260651 | Reappoint Maria Davis to Entertainment Commission<br>`c50033d0` | Passed | Vote on file 250720 | RECOMMENDED, 3-0 (Walton, Mandelman, Wong; Sherrill excused) | wrong | update | Quotes another item. The tally happens to be the same, but this was a recommendation, not the appointment |
| 34 | 6/25/2026 Budget and Appropriations | 260598 | Ordinance allowing adjustment of Surety Bond Fund contributions<br>`c98c94e1` | Approved | Title of file 260612 ("Previously Approved") | "The vote to RECOMMEND ... occurred during the June 17, 2026" meeting | wrong | delete | Committee's own minutes say its vote occurred at the June 17 meeting, so nothing was decided on this date; the June 17 meeting has its own card |
| 35 | 6/25/2026 Budget and Appropriations | 260614 | Resolution to extend concert permit for Golden Gate Park Polo Field<br>`d10e44e2` | Previous vote rescinded | Rescinded vote on file 260723 | "The vote to RECOMMEND ... occurred during the June 17, 2026" meeting | wrong | delete | Committee's own minutes say its vote occurred at the June 17 meeting, so nothing was decided on this date; the June 17 meeting has its own card. Its vote was never rescinded |
| 36 | 6/30/2026 Board of Supervisors | 260540 | Expand Fair Chance protections in Police Code<br>`d6fd62e2` | Continued | Motion on file 250630 | PASSED, ON FIRST READING, 11-0 | wrong | delete | It passed and was not continued. A second card for this file already shows its official result |
| 37 | 9/1/2026 Board of Supervisors | 260914 | Landmark designation for Inverness Garage (1565 Bush St)<br>`decd444f` | Referred | Standing notice about department-submitted legislation (page boilerplate) | 09/01/26 ASSIGNED UNDER 30 DAY RULE to Land Use and Transportation Committee. Introduced only: no hearing or vote | wrong | delete | Not a decision |
| 38 | 6/16/2026 Board of Supervisors | 260565 | Hearing of the Board of Supervisors sitting as a Committee of the Whole on June <br>`e416a94d` | Referred | Text after file 260653, not this hearing | HEARD AND FILED; "No further action was taken" | wrong | update | The hearing was held and filed, not referred |
| 39 | 7/13/2026 Rules | 260731 | Vote on Ballot Simplification Council appointments<br>`e695cf58` | Passed | Vote on file 260763 | RECOMMENDED AS COMMITTEE REPORT, 3-0 | wrong | update | Says the Board of Supervisors passed the motion; this was a committee recommendation |
| 40 | 7/21/2026 Board of Supervisors | 260693 | Motion ordering submitted to the voters at an election to be held on November 3,<br>`ec67208c` | Outcome recorded | Own statement (also printed under file 260824) | "Not before the Board of Supervisors for consideration and the Hearing will not be held" | unclear | keep | Right item, but "Outcome recorded" tells readers nothing and no decision was made |
| 41 | 7/28/2026 Board of Supervisors | 260659 | Ordinance authorizing settlement of the lawsuit filed by Keka Robinson-Luqman, A<br>`f0499584` | Referred | Standing notice about department-submitted legislation (page boilerplate) | 07/28/26 RECEIVED AND ASSIGNED to Government Audit and Oversight Committee. Introduced only: no hearing or vote | wrong | delete | Not a decision |
| 42 | 6/9/2026 Board of Supervisors | 260667 | Motion approving the Mayor's nomination for the reappointment of Kate Stacy to t<br>`f756a678` | Approved | Charter note printed under files 260663, 260664 and 260668 | 06/05/26 RECEIVED AND ASSIGNED to Rules Committee. Introduced only: no hearing or vote | wrong | delete | Says the nomination was approved; it had only been received |
| 43 | 6/15/2026 Rules | 260512 | Appoint Athena Ng and Raymond Deng to Behavioral Health Council<br>`f89360c8` | Passed | Vote on file 260651 | RECOMMENDED, 3-0 (Walton, Mandelman, Wong; Sherrill excused) | wrong | update | Says the Board approved the appointments (and swaps the two term dates); this was a committee recommendation |

## Running the repair

```bash
node --import tsx/esm scripts/repair-san-francisco-stale-outcomes.ts
```

This is a dry run. `--execute` applies the plan; it has been applied, so both now report 39 already repaired. The script compares every row and Spanish translation with its reviewed
copy first and writes nothing if any of them changed. Deleted and replaced rows are copied to `admin_audit_log`. Correcting a
row can add an "outcome changed" event for people following that card.

## Should reconciliation remove such rows?

Not automatically. "The parser no longer produces it" is not proof that a row is wrong:

- 3 of these 43 rows are correct, and an earlier audit found about 7 correct Menlo Park rows in the same state.
- The 8 corrected rows would be deleted again, because the parser does not produce them yet.
- One unreadable minutes file would erase every good result for its meeting.

The safer change is for reconciliation to count and log these rows so they get reviewed. The one case that looks safe to
automate is a duplicate: when the same run gives an item's result to another card, the leftover row on the second card can go.
That covers 8 of the 43. `lib/db/upsertDecisionOutcomes.ts` is unchanged.
