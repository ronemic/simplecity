import type { AgendaItem } from "@/lib/types";

const STRUCTURAL_AGENDA_HEADING = /^(?:consent\s+calendar|communications?|new\s+business|old\s+business|unfinished\s+business|regular\s+agenda|reports?|resolutions?\s+for\s+adoption|study\s+sessions?|public\s+hearings?|closed\s+sessions?)[\s:;,.\-–—]*$/i;

export function isStructuralAgendaHeadingText(value?: string | null) {
  return STRUCTURAL_AGENDA_HEADING.test(String(value || "").trim());
}

/**
 * Headings printed in capitals above a group of items, such as Los Altos Hills'
 * "REPORTS FROM THE COMMISSIONERS". Case matters: "Reports on approved projects"
 * can be a real item, and "PUBLIC HEARING Consider an ordinance" always is one.
 */
const CAPITALIZED_GROUP_HEADING =
  /^(?:(?:CALL TO ORDER|ROLL CALL)(?:(?:,| AND| &) [A-Z ,&]+)?|PLEDGE OF ALLEGIANCE|PRESENTATIONS? FROM THE FLOOR|PUBLIC HEARINGS|(?:ONGOING|NEW|OLD|UNFINISHED) BUSIN[A-Z]*ESS|REPORTS FROM (?:THE )?[A-Z ]+|REPORTS ON (?:PAST|APPROVED|UPCOMING) [A-Z /&-]+|(?:[A-Z]+ ){1,4}(?:DIRECTOR|MANAGER|ATTORNEY|CLERK)['’]S REPORT)$/;
const HEADING_BOILERPLATE =
  /\s+(?:Persons wishing to address|Public hearings are specially noticed)\b[\s\S]*$/;

export function isAgendaGroupHeadingText(value?: string | null) {
  const heading = String(value || "").replace(HEADING_BOILERPLATE, "").replace(/[\s:.]+$/, "").trim();
  return isStructuralAgendaHeadingText(heading) || CAPITALIZED_GROUP_HEADING.test(heading);
}

export function isStructuralAgendaHeading(
  item: Pick<AgendaItem, "title" | "rowText">
) {
  return isStructuralAgendaHeadingText(item.title || item.rowText);
}
