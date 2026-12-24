import type { SupabaseClient } from "@supabase/supabase-js";
import type { JurisdictionConfig } from "@/lib/config/jurisdictions";
import { reconcileDecisionOutcomesForMeeting } from "@/lib/db/upsertDecisionOutcomes";
import type { LlmReadyMeeting } from "@/lib/types";

const WRITES = new Set(["insert", "update", "upsert", "delete"]);

/** The same client, refusing anything that could change the database. */
export function readOnlyClient(supabase: SupabaseClient): SupabaseClient {
  return {
    from(table: string) {
      return new Proxy(supabase.from(table), {
        get(builder, property) {
          if (WRITES.has(String(property))) {
            throw new Error(`This check is read-only and refused to ${String(property)} ${table}.`);
          }
          const value = Reflect.get(builder, property, builder);
          return typeof value === "function" ? value.bind(builder) : value;
        }
      });
    }
  } as unknown as SupabaseClient;
}

type OutcomeFacts = {
  kind: string;
  headline: string;
  vote: string | null;
  decided_at: string | null;
  source_text: string | null;
};
type StoredOutcome = OutcomeFacts & {
  summary_card_id: string;
  match_method: string | null;
  match_score: number | null;
};

export type StoredOutcomeDifference = {
  /**
   * result: the site shows another decision than the record, such as approved
   *   for a continued item.
   * details: the same decision with another headline, vote or date.
   * missing: the record has a result and the site shows none.
   * unsupported: the site shows a result the record no longer yields. Some of
   *   these are correct, so each needs reading before it is removed.
   */
  type: "result" | "details" | "missing" | "unsupported";
  jurisdiction: string;
  meetingId: string;
  meeting: string;
  date: string | null;
  cardId: string;
  card: string;
  stored: OutcomeFacts | null;
  official: (OutcomeFacts & { matchMethod: string; matchScore: number }) | null;
};

const text = (value: unknown) => String(value ?? "").trim();
const instant = (value: unknown) => (value ? Date.parse(String(value)) : null);

function facts(row: OutcomeFacts): OutcomeFacts {
  return {
    kind: row.kind,
    headline: row.headline,
    vote: row.vote,
    decided_at: row.decided_at,
    source_text: row.source_text
  };
}

/**
 * Compares the results published for one meeting with what the pipeline would
 * save today. Explanations and translations are worded by a model and can
 * differ without being wrong, so only the recorded facts are compared.
 */
export async function findStoredOutcomeDifferences(
  supabase: SupabaseClient,
  meeting: LlmReadyMeeting,
  jurisdiction: JurisdictionConfig
): Promise<StoredOutcomeDifference[]> {
  const db = readOnlyClient(supabase);
  const meetingId = meeting.id as string;
  let official: Array<StoredOutcome> = [];
  await reconcileDecisionOutcomesForMeeting(db, meetingId, meeting, jurisdiction, {
    persist: false,
    onRows: (rows) => { official = rows as unknown as StoredOutcome[]; }
  });

  const cards = await db
    .from("summary_cards")
    .select("id,agenda_item")
    .eq("meeting_id", meetingId)
    .eq("is_published", true);
  if (cards.error) throw new Error(`Failed to load cards of ${meetingId}: ${cards.error.message}`);
  const stored = await db
    .from("decision_outcomes")
    .select("summary_card_id,kind,headline,vote,decided_at,source_text,match_method,match_score")
    .eq("meeting_id", meetingId);
  if (stored.error) throw new Error(`Failed to load results of ${meetingId}: ${stored.error.message}`);

  const officialByCard = new Map(official.map((row) => [row.summary_card_id, row]));
  const storedByCard = new Map(
    ((stored.data || []) as unknown as StoredOutcome[]).map((row) => [row.summary_card_id, row])
  );

  return ((cards.data || []) as Array<{ id: string; agenda_item: string | null }>).flatMap((card) => {
    const now = storedByCard.get(card.id) || null;
    const next = officialByCard.get(card.id) || null;
    const type = differenceType(now, next);
    if (!type) return [];
    return [{
      type,
      jurisdiction: jurisdiction.slug,
      meetingId,
      meeting: meeting.title,
      date: meeting.dateText || null,
      cardId: card.id,
      card: text(card.agenda_item).replace(/\s+/g, " "),
      stored: now && facts(now),
      official: next && {
        ...facts(next),
        matchMethod: text(next.match_method),
        matchScore: Number(next.match_score)
      }
    }];
  });
}

function differenceType(
  stored: StoredOutcome | null,
  official: StoredOutcome | null
): StoredOutcomeDifference["type"] | null {
  if (!stored) return official ? "missing" : null;
  if (!official) return "unsupported";
  if (stored.kind !== official.kind) return "result";
  return text(stored.headline) !== text(official.headline) ||
    text(stored.vote) !== text(official.vote) ||
    instant(stored.decided_at) !== instant(official.decided_at)
    ? "details"
    : null;
}
