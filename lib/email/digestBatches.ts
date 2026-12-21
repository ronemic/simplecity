import type { EmailSubscriptionRow } from "@/lib/email/subscriptions";

/**
 * Loads each area's cards on its own. One area failing (a missing regional
 * database, a bad key) must not stop the subscriber's other areas: those are sent,
 * and the failed area keeps its digest date so its cards go out next time.
 */
export async function loadDigestBatches<TCard>(
  subscriptions: EmailSubscriptionRow[],
  loadCards: (subscription: EmailSubscriptionRow) => Promise<TCard[]>
) {
  const settled = await Promise.allSettled(
    subscriptions.map(async (subscription) => ({
      subscription,
      cards: await loadCards(subscription)
    }))
  );
  const failures = settled.filter(
    (result): result is PromiseRejectedResult => result.status === "rejected"
  );
  if (failures.length > 0 && failures.length === settled.length) throw failures[0].reason;
  if (failures.length > 0) {
    const failedAreas = settled
      .map((result, index) => (result.status === "rejected" ? subscriptions[index].jurisdiction_slug : null))
      .filter(Boolean);
    console.error(
      `Skipped area(s) that failed to load for a subscriber: ${failedAreas.join(", ")}. Sending their other area(s).`
    );
    process.exitCode = 1;
  }

  return settled
    .filter(
      (result): result is PromiseFulfilledResult<{ subscription: EmailSubscriptionRow; cards: TCard[] }> =>
        result.status === "fulfilled"
    )
    .map((result) => result.value);
}
