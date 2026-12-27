import type { AgendaItem } from "@/lib/types";
import { cleanText } from "@/lib/utils/slug";

/**
 * San Francisco's Legistar pages list a status beside each agenda item. It
 * belongs to the whole file and keeps changing after the meeting: an item only
 * introduced that day reads "Passed" once a later meeting adopts it. Read as part
 * of the item, it says a meeting approved something it never voted on.
 *
 * The stages before that ("Pending Committee Action") are true of an item that is
 * still moving, so only a final status is taken out.
 */
const FINAL_FILE_STATUS =
  /^(?:passed|adopted|approved|enacted|failed|defeated|denied|disapproved|killed|filed|tabled|withdrawn|vetoed|expired|completed|closed)$/i;
/** Longer than any status Legistar shows ("Unfinished Business-Final Passage"). */
const MAX_FILE_STATUS_CHARACTERS = 60;
const TITLE_CHARACTERS_TO_MATCH = 200;

/** A Legistar table row without the file's final status, which sits just before the title. */
export function rowTextWithoutFinalFileStatus(
  rowText: string,
  item: { fileStatus?: string | null; title?: string | null }
) {
  const fileStatus = cleanText(item.fileStatus || "");
  if (!FINAL_FILE_STATUS.test(fileStatus)) return rowText;
  const title = cleanText(item.title || "");
  const start = rowText.lastIndexOf(` ${fileStatus} ${title}`);
  return start < 0 ? rowText : rowText.slice(0, start) + rowText.slice(start + fileStatus.length + 1);
}

/**
 * Item text given to the model, without any file status. Used only to compare two
 * versions of an item: a file moving on is not a change to what the agenda asked.
 */
export function modelInputWithoutFileStatus(
  text: string,
  item: Pick<AgendaItem, "itemType" | "sourceUrl" | "title">
) {
  const itemType = cleanText(item.itemType || "");
  const title = cleanText(item.title || "").slice(0, TITLE_CHARACTERS_TO_MATCH);
  if (!itemType || !title || !/\/LegislationDetail\.aspx/i.test(item.sourceUrl)) return text;
  return text.replace(/^Item context: .*$/m, (line) => {
    const titleStart = line.lastIndexOf(` ${title}`);
    const typeStart = titleStart < 0 ? -1 : line.lastIndexOf(` ${itemType} `, titleStart - 1);
    if (typeStart < 0) return line;
    const typeEnd = typeStart + itemType.length + 1;
    return titleStart - typeEnd > MAX_FILE_STATUS_CHARACTERS + 1
      ? line
      : line.slice(0, typeEnd) + line.slice(titleStart);
  });
}
