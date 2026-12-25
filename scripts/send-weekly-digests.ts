import "@/lib/env/bootstrap";
import {
  getJurisdictionBySlug,
  getServiceSupabaseClientForJurisdiction,
  type JurisdictionConfig,
  type JurisdictionSlug
} from "@/lib/config/jurisdictions";
import { getEmailConfig } from "@/lib/email/config";
import { loadDigestBatches } from "@/lib/email/digestBatches";
import {
  labelForEmailSelections,
  sendNewPostsDigestEmail,
  type LocalizedDigestCard
} from "@/lib/email/newPosts";
import {
  filterSubscribersDueForDigest,
  getActiveSubscribersForDigest,
  recordDigestDelivery,
  unsubscribeUrl,
  updateSubscriptionDigestTimestamp,
  type EmailSubscriberWithSubscriptions,
  type EmailSubscriptionRow
} from "@/lib/email/subscriptions";
import {
  meetingTranslationFingerprint,
  summaryCardTranslationFingerprint
} from "@/lib/db/translationFingerprint";
import { applyDecisionOutcomeTranslation } from "@/lib/i18n/decisionOutcome";
import {
  digestMeetingCutoff,
  isMeetingFreshForDigest,
  selectDigestCards
} from "@/lib/utils/civicPriority";
import type {
  DecisionOutcome,
  DecisionOutcomeTranslationRow,
  MeetingRow,
  MeetingTranslationRow,
  SummaryCardRow,
  SummaryCardTranslationRow
} from "@/lib/types";

type DigestOptions = {
  dryRun: boolean;
  limitSubscribers: number | null;
  runStartedAt: string;
};

const DIGEST_CARD_MEETING_COLUMNS =
  "id,jurisdiction_name,jurisdiction_slug,platform,title,meeting_type,date_text,time_text,meeting_datetime,status";
const DIGEST_SUMMARY_CARD_COLUMNS = [
  "id",
  "meeting_id",
  "jurisdiction_name",
  "jurisdiction_slug",
  "platform",
  "agenda_item",
  "what_is_happening",
  "why_it_matters",
  "who_it_affects",
  "category_tags",
  "status",
  "comment_window_opens",
  "comment_window_closes",
  "how_to_act_attend",
  "how_to_act_email",
  "how_to_act_submit_comment",
  "source_url",
  "confidence",
  "is_published",
  "is_featured",
  "admin_notes",
  "created_at",
  "updated_at"
].join(",");
const DIGEST_SUMMARY_CARD_SELECT = `${DIGEST_SUMMARY_CARD_COLUMNS},meetings!inner(${DIGEST_CARD_MEETING_COLUMNS})`;
const DIGEST_CARD_TRANSLATION_COLUMNS = [
  "summary_card_id",
  "locale",
  "agenda_item",
  "what_is_happening",
  "why_it_matters",
  "who_it_affects",
  "status",
  "comment_window_opens",
  "comment_window_closes",
  "how_to_act_attend",
  "how_to_act_email",
  "how_to_act_submit_comment",
  "source_fingerprint",
  "translation_status"
].join(",");
const DIGEST_MEETING_TRANSLATION_COLUMNS =
  "meeting_id,locale,title,meeting_type,source_fingerprint,translation_status";
const DIGEST_DECISION_OUTCOME_COLUMNS =
  "id,summary_card_id,meeting_id,jurisdiction_name,jurisdiction_slug,platform,kind,headline,summary,decided_at,vote,next_step,source_url,created_at,updated_at";
const DIGEST_DECISION_OUTCOME_TRANSLATION_COLUMNS =
  "decision_outcome_id,locale,headline,summary,vote,next_step,source_fingerprint,translation_status";
const DIGEST_CANDIDATE_CARD_LIMIT = 80;
const DIGEST_CARD_LIMIT = 20;

function getArgValue(name: string) {
  const prefix = `--${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

function hasFlag(name: string) {
  return process.argv.includes(`--${name}`);
}

function getOptions(): DigestOptions {
  const rawLimit = getArgValue("limit-subscribers");
  const limitSubscribers = rawLimit ? Number(rawLimit) : null;

  if (limitSubscribers !== null && (!Number.isInteger(limitSubscribers) || limitSubscribers <= 0)) {
    throw new Error("--limit-subscribers must be a positive integer.");
  }

  return {
    dryRun: hasFlag("dry-run"),
    limitSubscribers,
    runStartedAt: new Date().toISOString()
  };
}

function mostRecentSentAt(subscription: EmailSubscriptionRow) {
  return subscription.last_digest_sent_at || subscription.created_at || new Date(0).toISOString();
}

function withJurisdictionFallback(card: SummaryCardRow, jurisdiction: JurisdictionConfig) {
  return {
    ...card,
    jurisdiction_name: card.jurisdiction_name || jurisdiction.name,
    jurisdiction_slug: card.jurisdiction_slug || jurisdiction.slug,
    platform: card.platform || jurisdiction.platform,
    meetings: card.meetings
      ? {
          ...card.meetings,
          jurisdiction_name: card.meetings.jurisdiction_name || jurisdiction.name,
          jurisdiction_slug: card.meetings.jurisdiction_slug || jurisdiction.slug,
          platform: card.meetings.platform || jurisdiction.platform
        }
      : card.meetings
  };
}

function uniqueCards(cards: SummaryCardRow[]) {
  const seen = new Set<string>();
  const result: SummaryCardRow[] = [];

  for (const card of cards) {
    if (seen.has(card.id)) continue;
    seen.add(card.id);
    result.push(card);
  }

  return result;
}

function translatedMeeting(
  meeting: MeetingRow | null | undefined,
  translations: Map<string, MeetingTranslationRow>
) {
  if (!meeting?.id) return meeting || null;

  const translation = translations.get(meeting.id);
  if (!translation) return meeting;
  if (translation.source_fingerprint !== meetingTranslationFingerprint(meeting)) return meeting;

  return {
    ...meeting,
    title: translation.title || meeting.title,
    meeting_type: translation.meeting_type || meeting.meeting_type
  };
}

function translatedCard(
  card: SummaryCardRow,
  cardTranslations: Map<string, SummaryCardTranslationRow>,
  meetingTranslations: Map<string, MeetingTranslationRow>
) {
  const translation = cardTranslations.get(card.id);
  if (!translation) return null;
  if (translation.source_fingerprint !== summaryCardTranslationFingerprint(card)) return null;

  // status stays the source English enum, matching the site (lib/db/queries.ts).
  return {
    ...card,
    agenda_item: translation.agenda_item || card.agenda_item,
    what_is_happening: translation.what_is_happening || card.what_is_happening,
    why_it_matters: translation.why_it_matters || card.why_it_matters,
    who_it_affects: translation.who_it_affects || card.who_it_affects,
    comment_window_opens: translation.comment_window_opens || card.comment_window_opens,
    comment_window_closes: translation.comment_window_closes || card.comment_window_closes,
    how_to_act_attend: translation.how_to_act_attend || card.how_to_act_attend,
    how_to_act_email: translation.how_to_act_email || card.how_to_act_email,
    how_to_act_submit_comment:
      translation.how_to_act_submit_comment || card.how_to_act_submit_comment,
    meetings: translatedMeeting(card.meetings, meetingTranslations)
  };
}

async function applySpanishTranslations(
  supabase: ReturnType<typeof getServiceSupabaseClientForJurisdiction>,
  cards: SummaryCardRow[]
) {
  if (cards.length === 0) return cards as LocalizedDigestCard[];

  const cardIds = cards.map((card) => card.id);
  const meetingIds = cards
    .map((card) => card.meetings?.id)
    .filter((id): id is string => Boolean(id));
  const outcomeIds = cards
    .map((card) => card.outcome?.id)
    .filter((id): id is string => Boolean(id));

  const [
    { data: cardTranslationRows, error: cardTranslationError },
    meetingResult,
    outcomeTranslationResult
  ] =
    await Promise.all([
      supabase
        .from("summary_card_translations")
        .select(DIGEST_CARD_TRANSLATION_COLUMNS)
        .eq("locale", "es")
        .in("translation_status", ["machine", "reviewed"])
        .in("summary_card_id", cardIds),
      meetingIds.length > 0
        ? supabase
            .from("meeting_translations")
            .select(DIGEST_MEETING_TRANSLATION_COLUMNS)
            .eq("locale", "es")
            .in("translation_status", ["machine", "reviewed"])
            .in("meeting_id", meetingIds)
        : Promise.resolve({ data: [], error: null }),
      outcomeIds.length > 0
        ? supabase
            .from("decision_outcome_translations")
            .select(DIGEST_DECISION_OUTCOME_TRANSLATION_COLUMNS)
            .eq("locale", "es")
            .in("translation_status", ["machine", "reviewed"])
            .in("decision_outcome_id", outcomeIds)
        : Promise.resolve({ data: [], error: null })
    ]);

  if (cardTranslationError) {
    throw new Error(`Failed to load Spanish digest card translations: ${cardTranslationError.message}`);
  }

  if (meetingResult.error) {
    throw new Error(`Failed to load Spanish digest meeting translations: ${meetingResult.error.message}`);
  }
  if (outcomeTranslationResult.error) {
    throw new Error(
      `Failed to load Spanish digest outcome translations: ${outcomeTranslationResult.error.message}`
    );
  }

  const cardTranslations = new Map(
    ((cardTranslationRows || []) as unknown as SummaryCardTranslationRow[]).map(
      (translation) => [translation.summary_card_id, translation]
    )
  );
  const meetingTranslations = new Map(
    ((meetingResult.data || []) as unknown as MeetingTranslationRow[]).map(
      (translation) => [translation.meeting_id, translation]
    )
  );
  const outcomeTranslations = new Map(
    ((outcomeTranslationResult.data || []) as unknown as DecisionOutcomeTranslationRow[]).map(
      (translation) => [translation.decision_outcome_id, translation]
    )
  );

  return cards.map((card) => {
    const spanish = translatedCard(card, cardTranslations, meetingTranslations);
    const spanishOutcome = card.outcome
      ? applyDecisionOutcomeTranslation(
          card.outcome,
          card.outcome.id ? outcomeTranslations.get(card.outcome.id) : null
        )
      : null;
    return spanish
      ? ({
          ...card,
          translations: { es: { ...spanish, outcome: spanishOutcome } }
        } satisfies LocalizedDigestCard)
      : (card as LocalizedDigestCard);
  });
}

async function attachDecisionOutcomes(
  supabase: ReturnType<typeof getServiceSupabaseClientForJurisdiction>,
  cards: SummaryCardRow[]
) {
  if (cards.length === 0) return cards;

  const { data, error } = await supabase
    .from("decision_outcomes")
    .select(DIGEST_DECISION_OUTCOME_COLUMNS)
    .in("summary_card_id", cards.map((card) => card.id));

  if (error) throw new Error(`Failed to load digest decision results: ${error.message}`);
  const outcomes = new Map(
    ((data || []) as unknown as DecisionOutcome[])
      .filter((outcome) => Boolean(outcome.summary_card_id))
      .map((outcome) => [outcome.summary_card_id!, outcome])
  );

  return cards.map((card) => ({ ...card, outcome: outcomes.get(card.id) || null }));
}

/**
 * Stops at the run's start, which becomes the subscription's next lower bound.
 * A card saved during the run waits for the next digest instead of being in both.
 */
async function cardsForSubscription(subscription: EmailSubscriptionRow, runStartedAt: string) {
  const jurisdiction = getJurisdictionBySlug(subscription.jurisdiction_slug);
  if (!jurisdiction) throw new Error(`Unknown jurisdiction: ${subscription.jurisdiction_slug}`);

  const supabase = getServiceSupabaseClientForJurisdiction(subscription.jurisdiction_slug);
  const meetingCutoff = digestMeetingCutoff();
  const sentAt = mostRecentSentAt(subscription);
  const [newCardResult, newOutcomeResult] = await Promise.all([
    supabase
      .from("summary_cards")
      .select(DIGEST_SUMMARY_CARD_SELECT)
      .eq("jurisdiction_slug", subscription.jurisdiction_slug)
      .eq("is_published", true)
      .gt("created_at", sentAt)
      .lte("created_at", runStartedAt)
      .gte("meetings.meeting_datetime", meetingCutoff.toISOString())
      .order("created_at", { ascending: false })
      .limit(DIGEST_CANDIDATE_CARD_LIMIT),
    supabase
      .from("decision_outcomes")
      .select(DIGEST_DECISION_OUTCOME_COLUMNS)
      .eq("jurisdiction_slug", subscription.jurisdiction_slug)
      .gt("created_at", sentAt)
      .lte("created_at", runStartedAt)
      .order("created_at", { ascending: false })
      .limit(DIGEST_CANDIDATE_CARD_LIMIT)
  ]);

  if (newCardResult.error) {
    throw new Error(
      `Failed to load ${jurisdiction.name} digest cards: ${newCardResult.error.message}`
    );
  }
  if (newOutcomeResult.error) {
    throw new Error(
      `Failed to load ${jurisdiction.name} digest results: ${newOutcomeResult.error.message}`
    );
  }

  const newCards = ((newCardResult.data || []) as unknown as SummaryCardRow[])
    .map((card) => withJurisdictionFallback(card, jurisdiction))
    .filter((card) => isMeetingFreshForDigest(card));
  const resultCardIds = Array.from(
    new Set(
      ((newOutcomeResult.data || []) as unknown as DecisionOutcome[])
        .map((outcome) => outcome.summary_card_id)
        .filter((id): id is string => Boolean(id))
    )
  );
  let resultCards: SummaryCardRow[] = [];
  if (resultCardIds.length > 0) {
    const { data, error } = await supabase
      .from("summary_cards")
      .select(DIGEST_SUMMARY_CARD_SELECT)
      .eq("jurisdiction_slug", subscription.jurisdiction_slug)
      .eq("is_published", true)
      .in("id", resultCardIds);
    if (error) {
      throw new Error(`Failed to load ${jurisdiction.name} result cards: ${error.message}`);
    }
    resultCards = ((data || []) as unknown as SummaryCardRow[]).map((card) =>
      withJurisdictionFallback(card, jurisdiction)
    );
  }

  const cards = await attachDecisionOutcomes(supabase, uniqueCards([...newCards, ...resultCards]));
  const digestCards = selectDigestCards(cards, DIGEST_CARD_LIMIT);

  return applySpanishTranslations(supabase, digestCards);
}

function subscriptionLabel(subscriptions: EmailSubscriptionRow[], locale: "en" | "es" = "en") {
  return labelForEmailSelections(
    subscriptions.map((subscription) => subscription.jurisdiction_slug),
    locale
  );
}

async function sendDigestForSubscriber(
  subscriber: EmailSubscriberWithSubscriptions,
  options: DigestOptions
) {
  const subscriptions = subscriber.email_subscriptions || [];
  const batches = await loadDigestBatches(subscriptions, (subscription) =>
    cardsForSubscription(subscription, options.runStartedAt)
  );
  const updatedBatches = batches.filter((batch) => batch.cards.length > 0);
  const cards = selectDigestCards(
    uniqueCards(updatedBatches.flatMap((batch) => batch.cards)),
    DIGEST_CARD_LIMIT
  );
  const selectedCardIds = new Set(cards.map((card) => card.id));
  const selectedBatches = updatedBatches.filter((batch) =>
    batch.cards.some((card) => selectedCardIds.has(card.id))
  );
  const updatedSubscriptions = selectedBatches.map((batch) => batch.subscription);
  const subscriptionIds = updatedSubscriptions.map((subscription) => subscription.id);
  const jurisdictionSlugs = updatedSubscriptions.map(
    (subscription) => subscription.jurisdiction_slug
  );

  if (cards.length === 0) {
    console.log("No new cards for a due subscriber.");
    return { sent: false, cardCount: 0, resultCount: 0 };
  }

  const resultCount = cards.filter((card) => Boolean(card.outcome)).length;
  if (options.dryRun) {
    console.log(
      `[dry-run] Would send ${cards.length} civic update(s), including ${resultCount} verified result(s), to a subscriber.`
    );
    return { sent: false, cardCount: cards.length, resultCount };
  }

  // The run's start time, not the send time: a card created while this run was
  // querying would otherwise fall before the new timestamp and never be mailed.
  const sentAt = options.runStartedAt;
  const result = await sendNewPostsDigestEmail({
    to: subscriber.email,
    cards,
    appUrl: getEmailConfig().appUrl,
    selectionLabel: subscriptionLabel(updatedSubscriptions),
    spanishSelectionLabel: subscriptionLabel(updatedSubscriptions, "es"),
    unsubscribeUrl: unsubscribeUrl(subscriber.unsubscribe_token),
    // Identical retries reuse a key; recovered areas or changed content get a
    // different key instead of conflicting with an earlier email that day.
    idempotencyKeyPrefix: `digest-${subscriber.id}-${sentAt.slice(0, 10)}`
  });

  // The email is out. From here on, a bookkeeping failure must not be reported
  // as a failed send, or a re-run would mail the same digest again.
  try {
    await updateSubscriptionDigestTimestamp(subscriptionIds, sentAt);
  } catch {
    await updateSubscriptionDigestTimestamp(subscriptionIds, sentAt).catch(() => {
      console.error(
        "Sent a digest but could not advance its timestamp. Details were omitted from public logs."
      );
      process.exitCode = 1;
    });
  }
  await recordDigestDelivery({
    subscriberId: subscriber.id,
    jurisdictionSlugs: jurisdictionSlugs as JurisdictionSlug[],
    cardIds: cards.map((card) => card.id),
    status: "sent",
    providerMessageId: result.id,
    sentAt
  }).catch(() => {
    console.error("Sent a digest but could not record it. Details were omitted from public logs.");
  });
  console.log(
    `Sent ${cards.length} civic update(s), including ${resultCount} verified result(s), to a subscriber.`
  );
  return { sent: true, cardCount: cards.length, resultCount };
}

async function main() {
  const options = getOptions();
  const activeSubscribers = await getActiveSubscribersForDigest();
  const subscribers = filterSubscribersDueForDigest(activeSubscribers);
  const activeSubscriptionCount = activeSubscribers.reduce(
    (count, subscriber) => count + (subscriber.email_subscriptions || []).length,
    0
  );
  const dueSubscriptionCount = subscribers.reduce(
    (count, subscriber) => count + (subscriber.email_subscriptions || []).length,
    0
  );
  const skippedSubscriptionCount = activeSubscriptionCount - dueSubscriptionCount;

  if (skippedSubscriptionCount > 0) {
    console.log(
      `Skipped ${skippedSubscriptionCount} subscription(s) still inside their digest cadence window.`
    );
  }

  const limitedSubscribers =
    options.limitSubscribers === null ? subscribers : subscribers.slice(0, options.limitSubscribers);
  let sentCount = 0;
  let cardCount = 0;
  let resultCount = 0;
  let failureCount = 0;

  for (const subscriber of limitedSubscribers) {
    try {
      const result = await sendDigestForSubscriber(subscriber, options);
      if (result.sent) sentCount += 1;
      cardCount += result.cardCount;
      resultCount += result.resultCount;
    } catch (error) {
      failureCount += 1;
      console.error("Failed to send a subscriber digest. Details were omitted from public logs.");
      if (options.dryRun) continue;
      await recordDigestDelivery({
        subscriberId: subscriber.id,
        jurisdictionSlugs: (subscriber.email_subscriptions || []).map(
          (subscription) => subscription.jurisdiction_slug
        ),
        cardIds: [],
        status: "failed",
        error: error instanceof Error ? error.message : "Unknown digest error."
      }).catch(() => {
        console.error("Failed to record a digest failure. Details were omitted from public logs.");
      });
    }
  }

  console.log(
    `Weekly digest complete. Subscribers sent: ${sentCount}. Civic updates included: ${cardCount}. Verified results included: ${resultCount}. Failures: ${failureCount}.`
  );

  if (failureCount > 0) {
    throw new Error(`Weekly digest failed for ${failureCount} subscriber(s).`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
