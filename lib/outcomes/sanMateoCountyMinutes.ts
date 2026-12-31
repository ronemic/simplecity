import type { AgendaItem } from "@/lib/types";

/**
 * San Mateo County adopts its consent agenda with one motion, recorded before any
 * item ("ACTION TO SET AGENDA and TO APPROVE CONSENT AGENDA ITEMS"). What the
 * minutes record under each item is the number it was given once adopted:
 * "Enactment No: Resolution-082199". Items that were withdrawn, continued or only
 * received get no number, so its absence says nothing and gives no result.
 */
const ITEM_NUMBER_LINE = /^\s*(\d{1,3})\s*\.\s*$/;
const ENACTMENT_LINE = /^\s*Enactment No\s*:\s*(\S.*)$/;
/** Only an appropriation transfer request, which is approved rather than adopted. */
const TRANSFER_REQUEST_ONLY = /^ATRs?\s*[-:]\s*[\d,;\s]+$/;
/** An item that was also put off has no single result here. */
const LEAVES_ITEM_OPEN = /\b(?:withdrawn|tabled|motion to (?:have item )?continue|was continued)\b/i;
/** Page breaks print these between the lines of an item. */
const PAGE_FURNITURE = /^\s*(?:Page \d+|County of San Mateo|[A-Z][a-z]+ \d{1,2}, \d{4}.*\bMinutes - \w+)\s*$/;
/** Many titles share their first 50 letters ("Adopt a resolution authorizing an agreement with"). */
const TITLE_CHARACTERS = 120;
const MIN_TITLE_CHARACTERS = 15;

const letters = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The item's own tally, printed above its number as "Yes: 5 - Speier, ... No: 0" or
 * "Yes: Speier, ... 5 - No: 0". Consent items have none, and the shared motion's
 * is not copied: items can join the calendar by a different vote.
 */
function ownVote(text: string) {
  const tallies = Array.from(text.matchAll(/\bYes:([^:]*)\bNo:\s*(\d)\b/g));
  if (tallies.length !== 1) return null;
  const ayes = tallies[0][1].match(/\d+(?=\s*-)/g);
  return ayes?.length === 1 ? `${ayes[0]}-${tallies[0][2]}` : null;
}

/** The recorded result of one agenda item, or null unless the minutes state exactly one. */
export function sanMateoCountyMinutesResult(item: AgendaItem, minutesText: string) {
  const number = String(item.agendaNumber || "").match(/^\s*(\d{1,3})\s*\.?\s*$/)?.[1];
  const title = letters(String(item.title || "")).slice(0, TITLE_CHARACTERS);
  if (!number || title.length < MIN_TITLE_CHARACTERS) return null;

  const lines = minutesText.split("\n").filter((line) => !PAGE_FURNITURE.test(line));
  const starts = lines.flatMap((line, index) => (ITEM_NUMBER_LINE.test(line) ? [index] : []));
  // Agendas are renumbered between versions, so the title has to agree as well.
  const blocks = starts.flatMap((start, position) => {
    const block = lines.slice(start + 1, starts[position + 1] ?? lines.length);
    const matches = lines[start].match(ITEM_NUMBER_LINE)?.[1] === number &&
      letters(block.join("\n")).startsWith(title);
    return matches ? [block] : [];
  });
  if (blocks.length !== 1) return null;

  const [block] = blocks;
  const enactments = block.filter((line) => ENACTMENT_LINE.test(line));
  if (enactments.length !== 1 || LEAVES_ITEM_OPEN.test(block.join(" "))) return null;
  const enactment = enactments[0].match(ENACTMENT_LINE)![1].trim();
  const verb = TRANSFER_REQUEST_ONLY.test(enactment) ? "Approved" : "Adopted";
  const vote = ownVote(block.slice(0, block.indexOf(enactments[0])).join(" "));
  return { number, result: `${verb}${vote ? ` ${vote}` : ""} (Enactment No: ${enactment})`, block: block.join("\n") };
}
