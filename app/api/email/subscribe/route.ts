import {
  createOrRefreshSubscription,
  EmailSubscriptionInputError,
  EmailSubscriptionRateLimitError,
  normalizeSubscriberEmail,
  requestEmailUnsubscribe
} from "@/lib/email/subscriptions";
import { getPublicAppUrlForRequest } from "@/lib/email/config";
import { consumeRateLimit, getRequestIp, rateLimitedResponse } from "@/lib/security/rateLimit";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    email?: unknown;
    jurisdictions?: unknown;
    company?: unknown;
  };

  if (String(body.company || "").trim()) {
    return Response.json({ ok: true });
  }

  try {
    const email = String(body.email || "");
    const ipLimit = await consumeRateLimit({
      scope: "email-subscribe-ip",
      identifier: getRequestIp(request),
      limit: 10,
      windowSeconds: 60 * 60,
      blockSeconds: 60 * 60
    });
    if (!ipLimit.allowed) return rateLimitedResponse(ipLimit.retryAfterSeconds);

    // Every accepted request emails this address, so cap them per day. The
    // short wait between emails is enforced with the subscriber record.
    const emailLimit = await consumeRateLimit({
      scope: "email-subscribe-address-daily",
      identifier: normalizeSubscriberEmail(email),
      limit: 5,
      windowSeconds: 24 * 60 * 60,
      blockSeconds: 60 * 60
    });
    if (!emailLimit.allowed) {
      return rateLimitedResponse(
        emailLimit.retryAfterSeconds,
        "This email address has reached today's limit of confirmation emails. Please try again later.",
        "daily-limit"
      );
    }

    const jurisdictions = Array.isArray(body.jurisdictions)
      ? body.jurisdictions.map(String)
      : [];

    if (jurisdictions.length === 0) {
      await requestEmailUnsubscribe({
        email,
        baseUrl: getPublicAppUrlForRequest(request)
      });

      return Response.json({
        ok: true,
        action: "unsubscribe",
        message:
          "If that email is subscribed, check its inbox to confirm that all SimpleCity email updates should stop."
      });
    }

    await createOrRefreshSubscription({
      email,
      jurisdictions,
      baseUrl: getPublicAppUrlForRequest(request)
    });

    return Response.json({
      ok: true,
      action: "subscribe",
      message:
        "Check your inbox to confirm your SimpleCity email updates. If you were already subscribed, your preferences will update after you confirm."
    });
  } catch (error) {
    if (error instanceof EmailSubscriptionInputError) {
      return Response.json({ error: error.message }, { status: 400 });
    }

    if (error instanceof EmailSubscriptionRateLimitError) {
      return rateLimitedResponse(error.retryAfterSeconds, error.message, "confirmation-recent");
    }

    console.error("[SimpleCity] Email subscription failed:", error);
    return Response.json(
      { error: "We could not start that subscription. Please try again in a moment." },
      { status: 500 }
    );
  }
}
