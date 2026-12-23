import "@/lib/env/bootstrap";
import type { LlmReadyMeeting, PrimeGovDocument } from "@/lib/types";
import {
  getJurisdictionBySlug,
  getServiceSupabaseClientForJurisdiction,
  type JurisdictionConfig
} from "@/lib/config/jurisdictions";
import { reconcileDecisionOutcomesForMeeting } from "@/lib/db/upsertDecisionOutcomes";
import {
  DECISION_OUTCOME_JURISDICTIONS,
  extractDecisionOutcome,
  extractMeetingOutcomeItems
} from "@/lib/outcomes/extractDecisionOutcome";
import { applySfgovMinutesActions } from "@/lib/sources/sfgov";

const PAGE_SIZE = 100;

type StoredMeeting = {
  id: string;
  jurisdiction_name: string | null;
  jurisdiction_slug: string | null;
  platform: string | null;
  date_text: string | null;
  time_text: string | null;
  meeting_datetime: string | null;
  status: string | null;
  source_url: string | null;
  raw: unknown;
};

type StoredDocument = {
  meeting_id: string | null;
  type: PrimeGovDocument["type"];
  label: string | null;
  source_url: string;
  extracted_text: string | null;
  download_error: string | null;
};

function argument(name: string) {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length) || null;
}

function requestedJurisdictions() {
  const requested = argument("jurisdiction");
  const slugs = requested && requested !== "all"
    ? [requested]
    : Array.from(DECISION_OUTCOME_JURISDICTIONS);

  return slugs.map((slug) => {
    const jurisdiction = getJurisdictionBySlug(slug);
    if (!jurisdiction || !DECISION_OUTCOME_JURISDICTIONS.has(jurisdiction.slug)) {
      throw new Error(`Unsupported decision-outcome jurisdiction: ${slug}`);
    }
    return jurisdiction;
  });
}

function mergeDocuments(meeting: StoredMeeting, documents: StoredDocument[]) {
  const raw = meeting.raw && typeof meeting.raw === "object"
    ? (meeting.raw as Partial<LlmReadyMeeting>)
    : {};
  const byUrl = new Map(
    (raw.documents || []).map((document) => [document.url, document])
  );

  for (const document of documents) {
    const existing = byUrl.get(document.source_url);
    byUrl.set(document.source_url, {
      ...existing,
      type: document.type,
      label: document.label || existing?.label || document.type,
      url: document.source_url,
      extractedText: document.extracted_text || existing?.extractedText || null,
      downloadError: document.download_error
    });
  }

  return Array.from(byUrl.values());
}

function toLlmReadyMeeting(
  meeting: StoredMeeting,
  documents: StoredDocument[],
  jurisdiction: JurisdictionConfig
): LlmReadyMeeting | null {
  if (!meeting.raw || typeof meeting.raw !== "object") return null;
  const raw = meeting.raw as LlmReadyMeeting;

  return {
    ...raw,
    id: meeting.id,
    jurisdictionName: meeting.jurisdiction_name || jurisdiction.name,
    jurisdictionSlug: meeting.jurisdiction_slug || jurisdiction.slug,
    platform: meeting.platform || jurisdiction.platform,
    dateText: meeting.date_text || raw.dateText,
    timeText: meeting.time_text || raw.timeText,
    status: "Past",
    sourceUrl: meeting.source_url || raw.sourceUrl,
    documents: mergeDocuments(meeting, documents)
  };
}

async function loadPastMeetings(
  jurisdiction: JurisdictionConfig,
  meetingId: string | null,
  since: string | null
) {
  const supabase = getServiceSupabaseClientForJurisdiction(jurisdiction.slug);
  const meetings: StoredMeeting[] = [];

  for (let from = 0; ; from += PAGE_SIZE) {
    let query = supabase
      .from("meetings")
      .select("id,jurisdiction_name,jurisdiction_slug,platform,date_text,time_text,meeting_datetime,status,source_url,raw")
      .eq("jurisdiction_slug", jurisdiction.slug)
      .eq("status", "Past");
    if (meetingId) query = query.eq("id", meetingId);
    if (since) query = query.gte("meeting_datetime", since);
    const { data, error } = await query
      .order("meeting_datetime", { ascending: false, nullsFirst: false })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Failed to load ${jurisdiction.name} meetings: ${error.message}`);

    meetings.push(...((data || []) as unknown as StoredMeeting[]));
    if ((data || []).length < PAGE_SIZE) break;
  }

  return { supabase, meetings };
}

async function backfillJurisdiction(
  jurisdiction: JurisdictionConfig,
  execute: boolean,
  options: {
    meetingId: string | null;
    since: string | null;
    explainWithLlm: boolean;
    translateWithLlm: boolean;
  }
) {
  const { supabase, meetings } = await loadPastMeetings(
    jurisdiction,
    options.meetingId,
    options.since
  );
  let found = 0;
  let upserted = 0;
  let rejectedAmbiguous = 0;
  let resultItemsFound = 0;
  let resultItemsMatched = 0;
  let resultItemsUnmatched = 0;
  let resultCardsFound = 0;
  let resultCardsMatched = 0;
  let resultCardsUnmatched = 0;
  let duplicateCardsDetected = 0;
  let duplicateCardsResolved = 0;

  for (let index = 0; index < meetings.length; index += PAGE_SIZE) {
    const batch = meetings.slice(index, index + PAGE_SIZE);
    const meetingIds = batch.map((meeting) => meeting.id);
    const { data: documents, error } = await supabase
      .from("documents")
      .select("meeting_id,type,label,source_url,extracted_text,download_error")
      .in("meeting_id", meetingIds)
      .in("type", ["Minutes", "Accessible Minutes"]);
    if (error) throw new Error(`Failed to load ${jurisdiction.name} minutes: ${error.message}`);

    const documentsByMeeting = new Map<string, StoredDocument[]>();
    for (const document of (documents || []) as unknown as StoredDocument[]) {
      if (!document.meeting_id) continue;
      documentsByMeeting.set(document.meeting_id, [
        ...(documentsByMeeting.get(document.meeting_id) || []),
        document
      ]);
    }

    for (const stored of batch) {
      const meeting = toLlmReadyMeeting(
        stored,
        documentsByMeeting.get(stored.id) || [],
        jurisdiction
      );
      if (!meeting) continue;
      if (jurisdiction.slug === "san-francisco") applySfgovMinutesActions(meeting, console.log);

      const result = await reconcileDecisionOutcomesForMeeting(
        supabase,
        stored.id,
        meeting,
        jurisdiction,
        {
          explainWithLlm: execute && options.explainWithLlm,
          translateWithLlm: execute && options.translateWithLlm,
          persist: execute,
          log: console.log
        }
      );
      found += result.outcomesFound;
      upserted += result.outcomesUpserted;
      rejectedAmbiguous += result.outcomesRejectedAmbiguous;
      resultItemsFound += result.resultItemsFound;
      resultItemsMatched += result.resultItemsMatched;
      resultItemsUnmatched += result.resultItemsUnmatched;
      resultCardsFound += result.resultCardsFound;
      resultCardsMatched += result.resultCardsMatched;
      resultCardsUnmatched += result.resultCardsUnmatched;
      duplicateCardsDetected += result.duplicateCardsDetected;
      duplicateCardsResolved += result.duplicateCardsResolved;
      if (!result.complete && result.resultItemsFound > 0) {
        console.log(
          `${jurisdiction.name} coverage gap — ${meeting.title}: matched ${result.resultCardsMatched} of ${result.resultCardsFound} result-bearing decision card(s); official inventory matched ${result.resultItemsMatched} of ${result.resultItemsFound}; withheld ${result.outcomesRejectedAmbiguous} ambiguous assignment(s). Meeting ID: ${stored.id}`
        );
        if (process.argv.includes("--verbose")) {
          const { data: cards, error: cardError } = await supabase
            .from("summary_cards")
            .select("id,source_item_id,agenda_item,source_url,created_at")
            .eq("meeting_id", stored.id);
          if (cardError) throw new Error(`Failed to inspect coverage gap: ${cardError.message}`);
          const proposals = (cards || []).flatMap((card) => {
            const outcome = extractDecisionOutcome(card, meeting);
            return outcome
              ? [{
                  cardId: card.id,
                  cardTitle: card.agenda_item,
                  sourceItemId: card.source_item_id,
                  agendaNumber: outcome.matchedAgendaNumber,
                  method: outcome.matchMethod,
                  score: outcome.matchScore,
                  matchedItemKey: outcome.matchedItemKey
                }]
              : [];
          });
          const proposalSourceIds = new Set(
            proposals.map((proposal) => proposal.sourceItemId).filter(Boolean)
          );
          const unmatchedResultItems = extractMeetingOutcomeItems(meeting).items
            .filter((item) => !proposalSourceIds.has(item.externalId))
            .map((item) => ({
              sourceItemId: item.externalId,
              agendaNumber: item.agendaNumber,
              title: item.title,
              action: item.action,
              result: item.result
            }));
          const proposalCounts = new Map<string, number>();
          for (const proposal of proposals) {
            const key = proposal.matchedItemKey;
            proposalCounts.set(key, (proposalCounts.get(key) || 0) + 1);
          }
          console.log(JSON.stringify({
            unmatchedResultItems,
            duplicateProposals: proposals.filter((proposal) =>
              (proposalCounts.get(proposal.matchedItemKey) || 0) > 1
            )
          }, null, 2));
        }
      }
    }
  }

  console.log(
    `${jurisdiction.name}: checked ${meetings.length} past meeting(s)${options.since ? ` since ${options.since}` : ""}, found ${found} card outcome proposal(s), matched ${resultCardsMatched} of ${resultCardsFound} decision card(s) with official results${resultCardsFound > 0 ? ` (${Math.round((resultCardsMatched / resultCardsFound) * 1000) / 10}%)` : ""}; official inventory coverage was ${resultItemsMatched} of ${resultItemsFound}, ${
      execute ? `upserted ${upserted}` : "would write after review"
    }, left ${resultCardsUnmatched} result-bearing card(s) unmatched and ${resultItemsUnmatched} inventory item(s) without cards, withheld ${rejectedAmbiguous} ambiguous assignment(s), and resolved ${duplicateCardsResolved} of ${duplicateCardsDetected} duplicate card(s).`
  );
}

async function main() {
  const execute = process.argv.includes("--execute");
  const since = argument("since");
  if (since && Number.isNaN(Date.parse(since))) {
    throw new Error(`Invalid --since date: ${since}`);
  }
  const options = {
    meetingId: argument("meeting-id"),
    since,
    explainWithLlm: !process.argv.includes("--no-explain"),
    translateWithLlm: process.argv.includes("--translate")
  };
  if (!execute) {
    console.log("Dry run only. Pass --execute after applying the decision_outcomes migration.");
  }

  for (const jurisdiction of requestedJurisdictions()) {
    await backfillJurisdiction(jurisdiction, execute, options);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
