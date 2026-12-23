import type { SupabaseClient } from "@supabase/supabase-js";
import type { JurisdictionConfig } from "@/lib/config/jurisdictions";
import { readAllPages } from "@/lib/db/readAllPages";
import { agendaItemInputHash, withAgendaItemInputHash } from "@/lib/llm/agendaItemReuse";
import { loadStoredMeetingsWithDocuments, storeAttachedDocuments } from "@/lib/db/storedMeetingDocuments";
import { extractPdfTextForMeetings } from "@/lib/scraper/pdfText";
import {
  applySfgovMinutesActions,
  minutesMatchMeetingDay,
  pairSanFranciscoMeetings,
  recessedSessionDateText,
  SFGOV_MEETING_ID_PREFIX,
  type StoredMeetingSlot
} from "@/lib/sources/sfgov";
import type { LlmReadyMeeting, SavedMeetingMinutes } from "@/lib/types";
import { SFGOV_ITEM_ID_PREFIX } from "@/lib/utils/sourceItemIdentity";

type StoredMeeting = StoredMeetingSlot & { id: string };
const MINUTES_TYPES = ["Minutes", "Accessible Minutes"];
// sf.gov is read one month back; this only has to reach further than that.
const SAVED_MINUTES_LOOKBACK_DAYS = 75;

type StoredCard = {
  id: string;
  meeting_id: string;
  source_item_id: string;
  model_input_text?: string | null;
  raw_llm_json?: unknown;
};

function comparableTitle(title: string | null) {
  return (title || "").slice(0, 400).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export async function loadStoredSanFranciscoMeetings(
  supabase: SupabaseClient,
  jurisdiction: JurisdictionConfig
): Promise<StoredMeeting[]> {
  const rows = await readAllPages<{
    id: string;
    external_id: string | null;
    meeting_type: string | null;
    date_text: string | null;
    time_text: string | null;
  }>((from, to) =>
    supabase
      .from("meetings")
      .select("id,external_id,meeting_type,date_text,time_text")
      .eq("jurisdiction_slug", jurisdiction.slug)
      .order("id")
      .range(from, to)
  );
  const minutes = await readAllPages<{ meeting_id: string; label: string | null }>((from, to) =>
    supabase
      .from("documents")
      .select("id,meeting_id,label")
      .eq("jurisdiction_slug", jurisdiction.slug)
      .in("type", MINUTES_TYPES)
      .gt("extraction_character_count", 0)
      .order("id")
      .range(from, to)
  );
  // A recessed session's minutes do not stand in for the meeting's own, or the reverse.
  const isRecessed = (label: string | null) => Boolean(recessedSessionDateText({ label: label || "" }));
  const withMinutes = new Set(
    minutes.filter((document) => !isRecessed(document.label)).map((document) => document.meeting_id)
  );
  return rows.map((row) => ({
    id: row.id,
    hasMinutes: withMinutes.has(row.id),
    recessedMinutesLabels: minutes.flatMap((document) =>
      document.meeting_id === row.id && isRecessed(document.label) ? [document.label!] : []
    ),
    externalId: row.external_id,
    meetingType: row.meeting_type || "",
    dateText: row.date_text,
    timeText: row.time_text
  }));
}

/**
 * Hands a meeting saved from sf.gov over to Legistar once Legistar lists it.
 * The saved meeting takes Legistar's id and its cards take Legistar's item ids
 * (matched by file number), so the upsert that follows updates those rows
 * instead of adding a second meeting with a second set of cards.
 */
export async function adoptLegistarIdentities(
  supabase: SupabaseClient,
  jurisdiction: JurisdictionConfig,
  scraped: LlmReadyMeeting[],
  options: { log?: (message: string) => void } = {}
) {
  const fromLegistar = scraped.filter(
    (meeting) => meeting.externalId && !meeting.externalId.startsWith(SFGOV_MEETING_ID_PREFIX)
  );
  if (fromLegistar.length === 0) return { meetings: 0, cards: 0 };

  const stored = await loadStoredSanFranciscoMeetings(supabase, jurisdiction);
  const scrapedIds = new Set(scraped.map((meeting) => meeting.externalId));
  const storedIds = new Set(stored.map((meeting) => meeting.externalId));
  const pairs = pairSanFranciscoMeetings(
    stored.filter((meeting) =>
      meeting.externalId?.startsWith(SFGOV_MEETING_ID_PREFIX) && !scrapedIds.has(meeting.externalId)
    ),
    fromLegistar.filter((meeting) => !storedIds.has(meeting.externalId))
  );
  for (const [meeting, legistarMeeting] of pairs) {
    const { error } = await supabase
      .from("meetings")
      .update({ external_id: legistarMeeting.externalId })
      .eq("id", meeting.id);
    if (error) throw new Error(`Failed to hand an sf.gov meeting over to Legistar: ${error.message}`);
    meeting.externalId = legistarMeeting.externalId;
  }

  // Separate from the step above: Legistar can list a meeting before its items.
  const cards = await readAllPages<StoredCard>((from, to) =>
    supabase
      .from("summary_cards")
      .select("id,meeting_id,source_item_id,model_input_text,raw_llm_json")
      .eq("jurisdiction_slug", jurisdiction.slug)
      .like("source_item_id", `${SFGOV_ITEM_ID_PREFIX}%`)
      .order("id")
      .range(from, to)
  );
  const storedById = new Map(stored.map((meeting) => [meeting.id, meeting]));
  const legistarByExternalId = new Map(fromLegistar.map((meeting) => [meeting.externalId, meeting]));
  let updatedCards = 0;
  for (const card of cards) {
    const meeting = legistarByExternalId.get(storedById.get(card.meeting_id)?.externalId);
    const fileNumber = card.source_item_id.match(/-(\d{6})$/)?.[1];
    const items = (meeting?.items || []).filter(
      (item) => item.fileNumber === fileNumber && !item.externalId.startsWith(SFGOV_ITEM_ID_PREFIX)
    );
    if (!fileNumber || items.length !== 1) continue;
    // The item's id is part of what decides whether a card is up to date. Without
    // this, every card handed over would be summarized again for the same item.
    const savedTitle = card.model_input_text?.match(/^Official title: (.*)$/m)?.[1];
    const sameItem = Boolean(
      meeting && savedTitle && comparableTitle(savedTitle) === comparableTitle(items[0].title)
    );
    const { error } = await supabase
      .from("summary_cards")
      .update({
        source_item_id: items[0].externalId,
        ...(meeting && sameItem
          ? { raw_llm_json: withAgendaItemInputHash(card.raw_llm_json, agendaItemInputHash(meeting, items[0])) }
          : {})
      })
      .eq("id", card.id);
    if (error) throw new Error(`Failed to hand an sf.gov card over to Legistar: ${error.message}`);
    updatedCards += 1;
  }
  if (pairs.size > 0 || updatedCards > 0) {
    options.log?.(`Legistar now lists ${pairs.size} meeting(s) first saved from sf.gov; kept their records and ${updatedCards} card(s).`);
  }
  return { meetings: pairs.size, cards: updatedCards };
}

/**
 * Adds sf.gov minutes to saved meetings that Legistar no longer returns. The
 * meeting's own record is left as it is: rebuilding it from what is stored could
 * regenerate its cards. Returns the meetings that gained minutes, their items
 * carrying the recorded actions, ready for outcome reconciliation.
 */
export async function attachSfgovMinutesToSavedMeetings(
  supabase: SupabaseClient,
  jurisdiction: JurisdictionConfig,
  found: SavedMeetingMinutes[],
  log: (message: string) => void = () => undefined
) {
  if (found.length === 0) return [];
  for (const note of await extractPdfTextForMeetings(found.map(({ meeting }) => meeting))) log(note);
  const saved = await loadStoredMeetingsWithDocuments(supabase, jurisdiction, {
    lookbackDays: SAVED_MINUTES_LOOKBACK_DAYS,
    documentTypes: MINUTES_TYPES
  });
  const gained: LlmReadyMeeting[] = [];
  for (const { meetingId, meeting } of found) {
    const target = saved.find((candidate) => candidate.id === meetingId);
    const minutes = meeting.documents.filter((document) =>
      document.extractedText?.trim() && minutesMatchMeetingDay(document, target?.dateText)
    );
    if (!target || minutes.length === 0) {
      log(`sf.gov minutes for ${meeting.rowText} were not saved: ${target ? "no readable text for that day" : "saved meeting not found"}.`);
      continue;
    }
    const updated: LlmReadyMeeting = {
      ...target,
      status: "Past",
      items: target.items?.map((item) => ({ ...item })),
      documents: [...target.documents, ...minutes]
    };
    const actions = applySfgovMinutesActions(updated, log);
    await storeAttachedDocuments(supabase, jurisdiction, updated, minutes);
    log(`Saved sf.gov minutes for ${meeting.rowText}; ${actions} item(s) have a recorded action.`);
    gained.push(updated);
  }
  return gained;
}
