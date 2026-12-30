import type { AgendaItem } from "@/lib/types";

/**
 * Redwood City records every vote as "Motion and second, Gee and Chu, to ...,
 * passed 6-0-1 by electronic vote". The text saved from its scanned minutes has
 * lost many of the spaces ("Motionandsecond, GeeandHoward"), so neither titles
 * nor votes can be read the usual way. This compares text with all spaces removed.
 */
const ITEM_HEADING = /^\s*(\d{1,2})\s?\.\s?([A-Z])\.\s*\S/;
const SECTION_HEADING = /^\s*\d{1,2}\s?\.\s*[A-Z][A-Z/&,’' -]{5,}/;
const MOTION = /motionandsecond.{0,2500}?(?:passed(?:by)?(unanimously|\d{1,2}-\d{1,2}(?:-\d{1,2})?)|failed)/g;
/** What a motion sets out to do. Only the first group makes "passed" mean the item was approved. */
const APPROVES = "approve|adopt|waive|authorize|appoint|accept|award|introduce|designate";
const MOTION_PURPOSE = new RegExp(
  `to:?(?:\\(?1[.)])?(?:bymotion,?)?(?:(${APPROVES})|(?:deny|reject|continue|postpone|table|defer|refer|reconsider|rescind|direct|take|use|receive|support|oppose))`
);
/** The item was also put off, or the vote was only on how to fill later vacancies. */
const MOTION_LEAVES_ITEM_OPEN = /continue(?:this|the)item|applicantpool/;
/** Enough of a title that two items of one meeting cannot share it. */
const TITLE_CHARACTERS = 40;
const MIN_TITLE_CHARACTERS = 15;

const squash = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
const letters = (text: string) => squash(text).replace(/[^a-z0-9]/g, "");

type Heading = { number: string | null; start: number };

/** "7.C" and the item's own title, also when the previous item's last line runs into it. */
function numberAndTitle(item: AgendaItem) {
  const title = String(item.title || "");
  const embedded = title.match(/(?:^|\s)(\d{1,2})\.([A-Z])\.\s+(\S[\s\S]*)$/);
  if (embedded) return { number: `${embedded[1]}.${embedded[2]}`, title: embedded[3] };
  const number = String(item.agendaNumber || "").toUpperCase();
  return /^\d{1,2}\.[A-Z]$/.test(number) ? { number, title } : null;
}

const recorded = (vote: string) => (vote === "unanimously" ? "unanimously" : vote);

/** The recorded result of one agenda item, or null unless the minutes state exactly one. */
export function redwoodCityMinutesResult(item: AgendaItem, minutesText: string) {
  const own = numberAndTitle(item);
  if (!own) return null;
  const lines = minutesText.split("\n");
  const headings = lines.flatMap((line, start): Heading[] => {
    const match = line.match(ITEM_HEADING);
    if (match) return [{ number: `${match[1]}.${match[2]}`, start }];
    return SECTION_HEADING.test(line) ? [{ number: null, start }] : [];
  });
  const matches = headings.filter((heading) => heading.number === own.number);
  if (matches.length !== 1) return null;
  const position = headings.indexOf(matches[0]);
  const block = lines.slice(matches[0].start, headings[position + 1]?.start ?? lines.length).join("\n");

  // Agendas are renumbered between versions, so the title has to agree as well.
  const title = letters(own.title).slice(0, TITLE_CHARACTERS);
  if (title.length < MIN_TITLE_CHARACTERS ||
      !letters(block).slice(own.number.length - 1).startsWith(title)) return null;

  let sectionStart = position;
  while (sectionStart > 0 && headings[sectionStart].number !== null) sectionStart -= 1;
  const sectionEnd = headings.findIndex((heading, index) => index > position && heading.number === null);
  const section = lines
    .slice(headings[sectionStart].start, sectionEnd < 0 ? lines.length : headings[sectionEnd].start)
    .join("\n");
  const isConsent = /^\s*\d{1,2}\s?\.\s*consentcalendar/.test(squash(lines[headings[sectionStart].start]));

  const motions = Array.from(squash(isConsent ? section : block).matchAll(MOTION), (match) => ({
    text: match[0],
    vote: match[1] || null
  })).filter((motion) => !/toextendthemeeting/.test(motion.text));

  if (isConsent) {
    const code = own.number.replace(".", "").toLowerCase();
    const names = (text: string) => new RegExp(`(?<![0-9])${code}(?=and|passed|,|;|$)`).test(text.replace(/\./g, ""));
    const separate = motions.filter((motion) => /toapproveitems?\d/.test(motion.text) && names(motion.text));
    if (separate.length === 1 && separate[0].vote) {
      return { number: own.number, result: `Approved separately from the Consent Calendar, passed ${recorded(separate[0].vote)}`, block };
    }
    const calendar = motions.filter((motion) => /toapprove(?:allitemsonthe|the)consentcalendar/.test(motion.text));
    if (separate.length > 0 || calendar.length !== 1 || !calendar[0].vote) return null;
    // An exception with no vote of its own has no result here.
    if (names(calendar[0].text)) return null;
    return { number: own.number, result: `Approved on the Consent Calendar, passed ${recorded(calendar[0].vote)}`, block };
  }

  if (motions.length !== 1 || !motions[0].vote || MOTION_LEAVES_ITEM_OPEN.test(motions[0].text) ||
       !motions[0].text.match(MOTION_PURPOSE)?.[1]) return null;
  const amended = /friendlyamendment|asamended/.test(motions[0].text) ? " as amended" : "";
  return { number: own.number, result: `Motion passed${amended} ${recorded(motions[0].vote)}`, block };
}
