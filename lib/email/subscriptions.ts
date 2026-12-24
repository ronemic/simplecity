import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  getDefaultJurisdiction,
  getJurisdictionDisplayLabel,
  getPublicJurisdictionOptions,
  getServiceSupabaseClientForJurisdiction,
  requireValidJurisdictionSlug,
  type JurisdictionSlug
} from "@/lib/config/jurisdictions";
import { normalizeAppUrl } from "@/lib/appUrl";
import { getEmailConfig } from "@/lib/email/config";
import {
  EMAIL_THEME as T,
  emailDivider,
  emailEyebrow,
  emailPrimaryButton,
  escapeHtml,
  renderEmailLayout
} from "@/lib/email/layout";
import { sendEmail } from "@/lib/email/resend";

export type EmailSubscriberStatus = "pending" | "active" | "unsubscribed";
export type EmailFrequency = "daily" | "weekly";

export type EmailSubscriberRow = {
  id: string;
  email: string;
  email_normalized: string;
  status: EmailSubscriberStatus;
  pending_jurisdiction_slugs: string[] | null;
  confirmation_token_hash: string | null;
  unsubscribe_token: string;
  confirmation_sent_at: string | null;
  confirmed_at: string | null;
  unsubscribed_at: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type EmailSubscriptionRow = {
  id: string;
  subscriber_id: string;
  jurisdiction_slug: JurisdictionSlug;
  frequency: EmailFrequency;
  last_digest_sent_at: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type EmailSubscriberWithSubscriptions = EmailSubscriberRow & {
  email_subscriptions?: EmailSubscriptionRow[];
};

type SubscribeInput = {
  email: string;
  jurisdictions: string[];
  baseUrl?: string;
};

type UnsubscribeRequestInput = {
  email: string;
  baseUrl?: string;
};

type SubscriptionClient = Pick<SupabaseClient, "from">;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN_BYTES = 32;
// Long enough to stop rapid repeat emails to someone else's inbox; the
// per-address daily cap in the subscribe route limits slower repeats.
export const CONFIRMATION_RESEND_COOLDOWN_MS = 2 * 60 * 1000;
const DEFAULT_EMAIL_FREQUENCY: EmailFrequency = "weekly";
const DAILY_DIGEST_INTERVAL_MS = 24 * 60 * 60 * 1000;

function startOfUtcWeek(date: Date) {
  const start = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
  const daysSinceMonday = (start.getUTCDay() + 6) % 7;
  start.setUTCDate(start.getUTCDate() - daysSinceMonday);
  return start.getTime();
}

export class EmailSubscriptionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailSubscriptionInputError";
  }
}

export class EmailSubscriptionRateLimitError extends Error {
  retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super("We just sent a confirmation email. Please wait before requesting another.");
    this.name = "EmailSubscriptionRateLimitError";
    this.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
  }
}

function subscriptionSupabase() {
  // Subscriber identity and delivery history are centralized in the default
  // database. Jurisdiction databases store civic content only.
  return getServiceSupabaseClientForJurisdiction(getDefaultJurisdiction().slug);
}

function appUrl() {
  return getEmailConfig().appUrl;
}

function confirmationUrl(token: string, baseUrl = appUrl()) {
  const url = new URL("/api/email/confirm", normalizeAppUrl(baseUrl));
  url.searchParams.set("token", token);
  return url.toString();
}

export function unsubscribeUrl(token: string, baseUrl = appUrl()) {
  const url = new URL("/api/email/unsubscribe", normalizeAppUrl(baseUrl));
  url.searchParams.set("token", token);
  return url.toString();
}

export function normalizeSubscriberEmail(email: string) {
  return email.trim().toLowerCase();
}

export function isValidSubscriberEmail(email: string) {
  const normalized = normalizeSubscriberEmail(email);
  return normalized.length <= 254 && EMAIL_PATTERN.test(normalized);
}

export function hashEmailToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function createEmailToken() {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

export function publicEmailJurisdictionOptions(locale: "en" | "es" = "en") {
  return getPublicJurisdictionOptions()
    .filter((jurisdiction) => jurisdiction.slug !== "all")
    .map((jurisdiction) => ({
      value: requireValidJurisdictionSlug(jurisdiction.slug) as JurisdictionSlug,
      label: getJurisdictionDisplayLabel(jurisdiction.slug, locale),
      parentCountyValue: jurisdiction.parentCountySlug
        ? (requireValidJurisdictionSlug(jurisdiction.parentCountySlug) as JurisdictionSlug)
        : undefined,
      kind: jurisdiction.kind
    }));
}

export function normalizeSubscriptionJurisdictions(values: string[]) {
  const seen = new Set<JurisdictionSlug>();

  for (const value of values) {
    const jurisdiction = requireValidJurisdictionSlug(value);
    if (jurisdiction === "all") continue;
    seen.add(jurisdiction);
  }

  return [...seen];
}

function subscriptionLabels(jurisdictions: JurisdictionSlug[], locale: "en" | "es" = "en") {
  return jurisdictions.map((jurisdiction) =>
    getJurisdictionDisplayLabel(jurisdiction, locale)
  );
}

export function buildConfirmationEmail({
  email,
  jurisdictions,
  token,
  baseUrl = appUrl()
}: {
  email: string;
  jurisdictions: JurisdictionSlug[];
  token: string;
  baseUrl?: string;
}) {
  const link = confirmationUrl(token, baseUrl);
  const labels = subscriptionLabels(jurisdictions);
  const labelText = labels.length === 1 ? labels[0] : labels.join(", ");
  const spanishLabels = subscriptionLabels(jurisdictions, "es");
  const spanishLabelText =
    spanishLabels.length === 1 ? spanishLabels[0] : spanishLabels.join(", ");
  const subject =
    "Confirm your SimpleCity email updates / Confirma tus actualizaciones por correo electrónico de SimpleCity";
  const html = renderEmailLayout({
    appUrl: baseUrl,
    preheader: "Confirm your weekly SimpleCity digest. / Confirma tu resumen semanal de SimpleCity.",
    body: `${emailEyebrow("Email updates")}
                <h1 style="margin: 8px 0 0; font-size: 26px; font-weight: 900; line-height: 1.2; color: ${T.ink};">Confirm your email updates</h1>
                <p style="margin: 12px 0 0; font-size: 15px; line-height: 1.65; color: ${T.body};">
                  Confirm that <strong>${escapeHtml(email)}</strong> should start or update weekly SimpleCity digests for <strong>${escapeHtml(labelText)}</strong>.
                </p>
                ${emailPrimaryButton(link, "Confirm email updates")}
                <p style="margin: 16px 0 0; font-size: 13px; line-height: 1.6; color: ${T.muted};">
                  If you did not request this, you can ignore this email.
                </p>
                ${emailDivider(32)}
                ${emailEyebrow("En español")}
                <h2 style="margin: 8px 0 0; font-size: 20px; font-weight: 900; line-height: 1.25; color: ${T.ink};">Confirma tus actualizaciones por correo electrónico</h2>
                <p style="margin: 12px 0 0; font-size: 15px; line-height: 1.65; color: ${T.body};">
                  Confirma que <strong>${escapeHtml(email)}</strong> debe comenzar a recibir o actualizar los resúmenes semanales de SimpleCity para <strong>${escapeHtml(spanishLabelText)}</strong>.
                </p>
                ${emailPrimaryButton(link, "Confirmar actualizaciones por correo")}
                <p style="margin: 16px 0 0; font-size: 13px; line-height: 1.6; color: ${T.muted};">
                  Si no solicitaste esto, puedes ignorar este correo.
                </p>`
  });
  const text = [
    "Confirm your SimpleCity email updates",
    "",
    `Confirm that ${email} should start or update weekly SimpleCity digests for ${labelText}.`,
    "",
    link,
    "",
    "If you did not request this, you can ignore this email.",
    "",
    "En español",
    "",
    "Confirma tus actualizaciones por correo electrónico de SimpleCity",
    "",
    `Confirma que ${email} debe comenzar a recibir o actualizar los resúmenes semanales de SimpleCity para ${spanishLabelText}.`,
    "",
    link,
    "",
    "Si no solicitaste esto, puedes ignorar este correo."
  ].join("\n");

  return { subject, html, text };
}

export function buildUnsubscribeConfirmationEmail({
  email,
  token,
  baseUrl = appUrl()
}: {
  email: string;
  token: string;
  baseUrl?: string;
}) {
  const link = unsubscribeUrl(token, baseUrl);
  const subject =
    "Confirm that you want to unsubscribe from SimpleCity / Confirma que quieres cancelar tu suscripción a SimpleCity";
  const html = renderEmailLayout({
    appUrl: baseUrl,
    preheader: "Confirm that you want to stop SimpleCity emails. / Confirma que quieres dejar de recibir correos de SimpleCity.",
    body: `${emailEyebrow("Unsubscribe")}
                <h1 style="margin: 8px 0 0; font-size: 26px; font-weight: 900; line-height: 1.2; color: ${T.ink};">Stop all SimpleCity email updates</h1>
                <p style="margin: 12px 0 0; font-size: 15px; line-height: 1.65; color: ${T.body};">
                  Confirm that <strong>${escapeHtml(email)}</strong> should be removed from all SimpleCity email digests.
                </p>
                ${emailPrimaryButton(link, "Confirm unsubscribe")}
                <p style="margin: 16px 0 0; font-size: 13px; line-height: 1.6; color: ${T.muted};">
                  If you did not request this, ignore this email and your subscription will not change.
                </p>
                ${emailDivider(32)}
                ${emailEyebrow("En español")}
                <h2 style="margin: 8px 0 0; font-size: 20px; font-weight: 900; line-height: 1.25; color: ${T.ink};">Cancelar todas las actualizaciones por correo electrónico</h2>
                <p style="margin: 12px 0 0; font-size: 15px; line-height: 1.65; color: ${T.body};">
                  Confirma que <strong>${escapeHtml(email)}</strong> debe eliminarse de todos los resúmenes de SimpleCity.
                </p>
                ${emailPrimaryButton(link, "Confirmar cancelación")}
                <p style="margin: 16px 0 0; font-size: 13px; line-height: 1.6; color: ${T.muted};">
                  Si no solicitaste esto, ignora este correo y tu suscripción no cambiará.
                </p>`
  });
  const text = [
    "Stop all SimpleCity email updates",
    "",
    `Confirm that ${email} should be removed from all SimpleCity email digests:`,
    link,
    "",
    "If you did not request this, ignore this email and your subscription will not change.",
    "",
    "Cancelar todas las actualizaciones por correo electrónico",
    "",
    `Confirma que ${email} debe eliminarse de todos los resúmenes de SimpleCity:`,
    link,
    "",
    "Si no solicitaste esto, ignora este correo y tu suscripción no cambiará."
  ].join("\n");

  return { subject, html, text };
}

/**
 * How long until another confirmation email may go to this subscriber. Only an
 * unused confirmation email holds a wait: once its link has been confirmed,
 * the inbox owner has acted and can change their areas again right away.
 */
export function confirmationResendWaitMs(
  subscriber: Pick<EmailSubscriberRow, "confirmation_sent_at" | "confirmed_at">,
  now = Date.now()
) {
  const sentAt = subscriber.confirmation_sent_at
    ? Date.parse(subscriber.confirmation_sent_at)
    : Number.NaN;
  if (!Number.isFinite(sentAt)) return 0;

  const confirmedAt = subscriber.confirmed_at ? Date.parse(subscriber.confirmed_at) : Number.NaN;
  if (Number.isFinite(confirmedAt) && confirmedAt >= sentAt) return 0;

  return Math.max(0, sentAt + CONFIRMATION_RESEND_COOLDOWN_MS - now);
}

async function getSubscriberByEmail(supabase: SubscriptionClient, emailNormalized: string) {
  const { data, error } = await supabase
    .from("email_subscribers")
    .select("*")
    .eq("email_normalized", emailNormalized)
    .maybeSingle();

  if (error) throw new Error(`Failed to load subscriber: ${error.message}`);
  return (data || null) as EmailSubscriberRow | null;
}

export async function createOrRefreshSubscription(
  input: SubscribeInput,
  supabase: SubscriptionClient = subscriptionSupabase()
) {
  const emailNormalized = normalizeSubscriberEmail(input.email);
  if (!isValidSubscriberEmail(emailNormalized)) {
    throw new EmailSubscriptionInputError("Enter a valid email address.");
  }

  let jurisdictions: JurisdictionSlug[];
  try {
    jurisdictions = normalizeSubscriptionJurisdictions(input.jurisdictions);
  } catch {
    throw new EmailSubscriptionInputError("Choose at least one valid city or county.");
  }

  if (jurisdictions.length === 0) {
    throw new EmailSubscriptionInputError("Choose at least one city or county.");
  }

  const confirmationToken = createEmailToken();
  const confirmationTokenHash = hashEmailToken(confirmationToken);
  const now = new Date().toISOString();
  const existing = await getSubscriberByEmail(supabase, emailNormalized);
  let subscriber: EmailSubscriberRow;

  if (existing) {
    const waitMs = confirmationResendWaitMs(existing);
    if (waitMs > 0) throw new EmailSubscriptionRateLimitError(waitMs / 1000);

    const { data, error } = await supabase
      .from("email_subscribers")
      .update({
        email: input.email.trim(),
        status: existing.status === "active" ? "active" : "pending",
        pending_jurisdiction_slugs: jurisdictions,
        confirmation_token_hash: confirmationTokenHash,
        confirmation_sent_at: now,
        unsubscribed_at: null
      })
      .eq("id", existing.id)
      .select("*")
      .single();

    if (error) throw new Error(`Failed to update subscriber: ${error.message}`);
    subscriber = data as EmailSubscriberRow;
  } else {
    const { data, error } = await supabase
      .from("email_subscribers")
      .insert({
        email: input.email.trim(),
        email_normalized: emailNormalized,
        status: "pending",
        pending_jurisdiction_slugs: jurisdictions,
        confirmation_token_hash: confirmationTokenHash,
        unsubscribe_token: createEmailToken(),
        confirmation_sent_at: now
      })
      .select("*")
      .single();

    if (error) throw new Error(`Failed to create subscriber: ${error.message}`);
    subscriber = data as EmailSubscriberRow;
  }

  const email = buildConfirmationEmail({
    email: subscriber.email,
    jurisdictions,
    token: confirmationToken,
    baseUrl: input.baseUrl
  });

  try {
    await sendEmail({
      to: subscriber.email,
      subject: email.subject,
      html: email.html,
      text: email.text,
      tags: [
        { name: "kind", value: "subscription_confirmation" },
        { name: "subscriber_status", value: subscriber.status }
      ]
    });
  } catch (error) {
    // Nothing was sent, so a retry must not be told to check the inbox. The token
    // filter leaves a newer request's wait alone; the daily cap still applies.
    const { error: resetError } = await supabase
      .from("email_subscribers")
      .update({ confirmation_sent_at: existing?.confirmation_sent_at ?? null })
      .eq("id", subscriber.id)
      .eq("confirmation_token_hash", confirmationTokenHash);
    if (resetError) console.error("[SimpleCity] Could not clear the confirmation wait after a failed send.");
    throw error;
  }

  return {
    subscriber,
    jurisdictions,
    confirmationToken
  };
}

export async function requestEmailUnsubscribe(
  input: UnsubscribeRequestInput,
  supabase: SubscriptionClient = subscriptionSupabase(),
  emailSender: typeof sendEmail = sendEmail
) {
  const emailNormalized = normalizeSubscriberEmail(input.email);
  if (!isValidSubscriberEmail(emailNormalized)) {
    throw new EmailSubscriptionInputError("Enter a valid email address.");
  }

  const subscriber = await getSubscriberByEmail(supabase, emailNormalized);
  if (!subscriber || subscriber.status === "unsubscribed") {
    // Do not reveal whether an address is subscribed.
    return { requested: false };
  }

  const email = buildUnsubscribeConfirmationEmail({
    email: subscriber.email,
    token: subscriber.unsubscribe_token,
    baseUrl: input.baseUrl
  });

  await emailSender({
    to: subscriber.email,
    subject: email.subject,
    html: email.html,
    text: email.text,
    tags: [{ name: "kind", value: "unsubscribe_confirmation" }]
  });

  return { requested: true };
}

export async function confirmEmailSubscription(
  token: string,
  supabase: SubscriptionClient = subscriptionSupabase()
) {
  const tokenHash = hashEmailToken(token.trim());
  const { data, error } = await supabase
    .from("email_subscribers")
    .select("*")
    .eq("confirmation_token_hash", tokenHash)
    .maybeSingle();

  if (error) throw new Error(`Failed to confirm subscription: ${error.message}`);
  const subscriber = data as EmailSubscriberRow | null;
  if (!subscriber) return null;

  const jurisdictions = normalizeSubscriptionJurisdictions(
    subscriber.pending_jurisdiction_slugs || []
  );
  if (jurisdictions.length === 0) {
    return subscriber.status === "active" ? subscriber : null;
  }

  const now = new Date().toISOString();
  const { data: existingRows, error: existingError } = await supabase
    .from("email_subscriptions")
    .select("id,jurisdiction_slug")
    .eq("subscriber_id", subscriber.id);

  if (existingError) {
    throw new Error(`Failed to load subscriptions: ${existingError.message}`);
  }

  // An active subscriber keeps each area they already had, with its digest date,
  // so changing areas does not skip that area's cards since the last digest.
  // Anyone else starts fresh: an unsubscribed reader's old dates may be months old.
  const existing = (existingRows || []) as Array<{ id: string; jurisdiction_slug: string }>;
  const kept = subscriber.status === "active"
    ? existing.filter((row) => jurisdictions.includes(row.jurisdiction_slug as JurisdictionSlug))
    : [];
  const keptSlugs = new Set(kept.map((row) => row.jurisdiction_slug));
  const added = jurisdictions.filter((jurisdiction) => !keptSlugs.has(jurisdiction));
  const removedIds = existing
    .filter((row) => !kept.some((keptRow) => keptRow.id === row.id))
    .map((row) => row.id);

  // Remove first only the rows being replaced by the same area (a fresh start);
  // add new areas before dropping old ones, so a failure never leaves an active
  // subscriber with no areas.
  const restarted = removedIds.filter((id) =>
    existing.some((row) => row.id === id && added.includes(row.jurisdiction_slug as JurisdictionSlug))
  );
  if (restarted.length > 0) {
    const { error } = await supabase.from("email_subscriptions").delete().in("id", restarted);
    if (error) throw new Error(`Failed to refresh subscriptions: ${error.message}`);
  }

  if (added.length > 0) {
    const { error: insertError } = await supabase.from("email_subscriptions").insert(
      added.map((jurisdiction) => ({
        subscriber_id: subscriber.id,
        jurisdiction_slug: jurisdiction,
        frequency: DEFAULT_EMAIL_FREQUENCY,
        last_digest_sent_at: now
      }))
    );
    if (insertError) throw new Error(`Failed to save subscriptions: ${insertError.message}`);
  }

  const dropped = removedIds.filter((id) => !restarted.includes(id));
  if (dropped.length > 0) {
    const { error } = await supabase.from("email_subscriptions").delete().in("id", dropped);
    if (error) throw new Error(`Failed to remove subscriptions: ${error.message}`);
  }

  const { data: updated, error: updateError } = await supabase
    .from("email_subscribers")
    .update({
      status: "active",
      pending_jurisdiction_slugs: [],
      confirmed_at: now,
      unsubscribed_at: null
    })
    .eq("id", subscriber.id)
    .select("*")
    .single();

  if (updateError) throw new Error(`Failed to activate subscription: ${updateError.message}`);
  return updated as EmailSubscriberRow;
}

export async function unsubscribeEmailSubscriber(
  token: string,
  supabase: SubscriptionClient = subscriptionSupabase()
) {
  const { data, error } = await supabase
    .from("email_subscribers")
    .select("*")
    .eq("unsubscribe_token", token.trim())
    .maybeSingle();

  if (error) throw new Error(`Failed to load unsubscribe token: ${error.message}`);
  const subscriber = data as EmailSubscriberRow | null;
  if (!subscriber) return null;

  const { data: updated, error: updateError } = await supabase
    .from("email_subscribers")
    .update({
      status: "unsubscribed",
      unsubscribed_at: new Date().toISOString()
    })
    .eq("id", subscriber.id)
    .select("*")
    .single();

  if (updateError) throw new Error(`Failed to unsubscribe: ${updateError.message}`);
  return updated as EmailSubscriberRow;
}

export async function getActiveSubscribersForDigest(
  frequency: EmailFrequency = DEFAULT_EMAIL_FREQUENCY,
  supabase: SubscriptionClient = subscriptionSupabase()
) {
  // PostgREST caps a select at 1000 rows, so page through every active subscriber.
  const pageSize = 1000;
  const rows: EmailSubscriberWithSubscriptions[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from("email_subscribers")
      .select("*,email_subscriptions(*)")
      .eq("status", "active")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) throw new Error(`Failed to load digest subscribers: ${error.message}`);
    const page = (data || []) as EmailSubscriberWithSubscriptions[];
    rows.push(...page);
    if (page.length < pageSize) break;
  }

  return rows
    .map((subscriber) => ({
      ...subscriber,
      email_subscriptions: (subscriber.email_subscriptions || []).filter(
        (subscription) => subscription.frequency === frequency
      )
    }))
    .filter((subscriber) => (subscriber.email_subscriptions || []).length > 0);
}

export function isSubscriptionDueForDigest(
  subscription: EmailSubscriptionRow,
  now: Date = new Date()
) {
  const baseline = subscription.last_digest_sent_at || subscription.created_at;
  if (!baseline) return true;

  const baselineTime = Date.parse(baseline);
  if (Number.isNaN(baselineTime)) return true;

  if (subscription.frequency === "weekly") {
    // Weekly digests run on Monday. Compare calendar weeks instead of requiring
    // an exact 168 hours, which can skip an entire run when a prior send or a
    // delayed workflow completed later in the day.
    return baselineTime < startOfUtcWeek(now);
  }

  return now.getTime() - baselineTime >= DAILY_DIGEST_INTERVAL_MS;
}

export function filterSubscribersDueForDigest(
  subscribers: EmailSubscriberWithSubscriptions[],
  now: Date = new Date()
) {
  return subscribers
    .map((subscriber) => ({
      ...subscriber,
      email_subscriptions: (subscriber.email_subscriptions || []).filter((subscription) =>
        isSubscriptionDueForDigest(subscription, now)
      )
    }))
    .filter((subscriber) => (subscriber.email_subscriptions || []).length > 0);
}

export async function updateSubscriptionDigestTimestamp(
  subscriptionIds: string[],
  sentAt: string,
  supabase: SubscriptionClient = subscriptionSupabase()
) {
  if (subscriptionIds.length === 0) return;

  const { error } = await supabase
    .from("email_subscriptions")
    .update({ last_digest_sent_at: sentAt })
    .in("id", subscriptionIds);

  if (error) throw new Error(`Failed to update digest timestamps: ${error.message}`);
}

export async function recordDigestDelivery(
  input: {
    subscriberId: string;
    jurisdictionSlugs: JurisdictionSlug[];
    cardIds: string[];
    status: "sent" | "failed" | "skipped";
    providerMessageId?: string | null;
    error?: string | null;
    sentAt?: string | null;
  },
  supabase: SubscriptionClient = subscriptionSupabase()
) {
  const { error } = await supabase.from("email_digest_deliveries").insert({
    subscriber_id: input.subscriberId,
    jurisdiction_slugs: input.jurisdictionSlugs,
    card_ids: input.cardIds,
    status: input.status,
    provider_message_id: input.providerMessageId || null,
    error: input.error || null,
    sent_at: input.sentAt || null
  });

  if (error) throw new Error(`Failed to record digest delivery: ${error.message}`);
}
