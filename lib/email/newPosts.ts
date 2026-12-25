import {
  getJurisdictionDisplayLabel,
  type JurisdictionSelection
} from "@/lib/config/jurisdictions";
import { normalizeAppUrl } from "@/lib/appUrl";
import {
  EMAIL_THEME as T,
  emailDivider,
  emailEyebrow,
  escapeHtml,
  renderEmailLayout
} from "@/lib/email/layout";
import { sendEmail, type SendEmailResult } from "@/lib/email/resend";
import type { DecisionOutcome, SummaryCardRow } from "@/lib/types";
import { cardSharePath } from "@/lib/utils/cardShare";
import { publicAgendaTitle } from "@/lib/utils/civicPriority";
import { formatDisplayDate } from "@/lib/utils/date";
import { displayMeetingType } from "@/lib/utils/meetingDisplay";
import { categoryLabel, type Locale } from "@/lib/i18n";
import { summaryPointsText, type SummaryPointsValue } from "@/lib/utils/summaryPoints";

type NewPostsDigestEmailInput = {
  cards: LocalizedDigestCard[];
  appUrl: string;
  selectionLabel?: string;
  /** Spanish label for the selected areas; falls back to selectionLabel. */
  spanishSelectionLabel?: string;
  unsubscribeUrl?: string | null;
};

type SendNewPostsDigestInput = NewPostsDigestEmailInput & {
  to: string | string[];
  idempotencyKey?: string;
  idempotencyKeyPrefix?: string;
};

export type LocalizedDigestCard = SummaryCardRow & {
  translations?: {
    es?: SummaryCardRow;
  };
};

const COPY: Record<
  Locale,
  {
    agendaFallback: string;
    meetingTypeFallback: string;
    summaryFallback: string;
    readCard: string;
    sectionLabel: string;
    intro: string;
    disclaimer: string;
    unsubscribe: string;
    decisionResult: string;
    decided: string;
    vote: string;
    nextStep: string;
    officialResult: string;
  }
> = {
  en: {
    agendaFallback: "Agenda item not listed",
    meetingTypeFallback: "Meeting type not listed",
    summaryFallback: "Summary not listed.",
    readCard: "Read the SimpleCity card",
    sectionLabel: "",
    intro:
      "New local decisions and verified results were published since your last digest.",
    disclaimer:
      "SimpleCity summarizes official public meeting documents. Always check the original source before making formal decisions.",
    unsubscribe: "Unsubscribe",
    decisionResult: "Verified decision result",
    decided: "Decided",
    vote: "Vote",
    nextStep: "What happens next",
    officialResult: "View official result"
  },
  es: {
    agendaFallback: "Punto de agenda no indicado",
    meetingTypeFallback: "Tipo de reunión no indicado",
    summaryFallback: "Resumen no indicado.",
    readCard: "Leer la tarjeta de SimpleCity",
    sectionLabel: "En español",
    intro:
      "Se publicaron nuevas decisiones locales y resultados verificados desde tu último resumen.",
    disclaimer:
      "SimpleCity resume documentos oficiales de reuniones públicas. Siempre revisa la fuente original antes de tomar decisiones formales.",
    unsubscribe: "Cancelar suscripción",
    decisionResult: "Resultado verificado de la decisión",
    decided: "Decidido",
    vote: "Votación",
    nextStep: "Lo que sigue",
    officialResult: "Ver resultado oficial"
  }
};

function cardUrl(card: SummaryCardRow, appUrl: string, locale: Locale) {
  const url = new URL(cardSharePath(card.id), normalizeAppUrl(appUrl));
  url.searchParams.set("lang", locale);
  return url.toString();
}

function cardJurisdictionLabel(card: SummaryCardRow, locale: Locale = "en") {
  return getJurisdictionDisplayLabel(
    card.jurisdiction_slug || card.meetings?.jurisdiction_slug || card.jurisdiction_name,
    locale
  );
}

function compactText(value: string | null | undefined, fallback: string) {
  return String(value || fallback)
    .replace(/\s+/g, " ")
    .trim();
}

function compactSummary(value: SummaryPointsValue, fallback: string) {
  return summaryPointsText(value) || fallback;
}

function emailTagValue(value: string | null | undefined) {
  const normalized = String(value || "unknown")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

  return normalized || "unknown";
}

function titleForCard(card: SummaryCardRow, locale: Locale) {
  if (locale === "es") {
    return compactText(card.agenda_item, COPY.es.agendaFallback);
  }

  return publicAgendaTitle(card);
}

function cardMetadataParts(card: SummaryCardRow, locale: Locale) {
  const meeting = card.meetings;
  const jurisdiction = cardJurisdictionLabel(card, locale);
  const meetingType = meeting
    ? displayMeetingType(meeting, COPY[locale].meetingTypeFallback, locale)
    : COPY[locale].meetingTypeFallback;
  const meetingDate = formatDisplayDate(
    meeting?.date_text,
    meeting?.meeting_datetime,
    meeting?.time_text,
    locale
  );

  return [jurisdiction, meetingType, meetingDate];
}

function textLinesForCard(card: SummaryCardRow, appUrl: string, locale: Locale = "en") {
  const title = titleForCard(card, locale);
  const summary = compactSummary(card.what_is_happening, COPY[locale].summaryFallback);
  const url = cardUrl(card, appUrl, locale);

  return [
    title,
    cardMetadataParts(card, locale).join(" - "),
    summary,
    url
  ];
}

function decidedAtLabel(value: string, locale: Locale) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(locale === "es" ? "es-US" : "en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "America/Los_Angeles"
  }).format(parsed);
}

function textLinesForOutcome(outcome: DecisionOutcome | null | undefined, locale: Locale) {
  if (!outcome) return [];
  return [
    `${COPY[locale].decisionResult}: ${compactText(outcome.headline, COPY[locale].decisionResult)}`,
    compactText(outcome.summary, ""),
    outcome.decided_at ? `${COPY[locale].decided}: ${decidedAtLabel(outcome.decided_at, locale)}` : "",
    outcome.vote ? `${COPY[locale].vote}: ${compactText(outcome.vote, "")}` : "",
    outcome.next_step ? `${COPY[locale].nextStep}: ${compactText(outcome.next_step, "")}` : "",
    outcome.source_url ? `${COPY[locale].officialResult}: ${outcome.source_url}` : ""
  ].filter(Boolean);
}

function htmlForOutcome(outcome: DecisionOutcome | null | undefined, locale: Locale) {
  if (!outcome) return "";
  const details = [
    outcome.decided_at
      ? `<strong style="color: ${T.ink};">${escapeHtml(COPY[locale].decided)}:</strong> ${escapeHtml(decidedAtLabel(outcome.decided_at, locale))}`
      : "",
    outcome.vote
      ? `<strong style="color: ${T.ink};">${escapeHtml(COPY[locale].vote)}:</strong> ${escapeHtml(outcome.vote)}`
      : "",
    outcome.next_step
      ? `<strong style="color: ${T.ink};">${escapeHtml(COPY[locale].nextStep)}:</strong> ${escapeHtml(outcome.next_step)}`
      : ""
  ].filter(Boolean);

  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin: 16px 0 0;">
    <tr>
      <td style="padding: 14px 16px; border: 1px solid ${T.outcomeBorder}; border-radius: 8px; background: ${T.outcomeBackground};">
        ${emailEyebrow(COPY[locale].decisionResult, T.outcomeText)}
        <div style="margin-top: 4px; font-size: 16px; font-weight: 800; line-height: 1.35; color: ${T.ink};">
          ${escapeHtml(outcome.headline)}
        </div>
        <p style="margin: 6px 0 0; font-size: 14px; line-height: 1.6; color: ${T.body};">
          ${escapeHtml(outcome.summary)}
        </p>
        ${details.length > 0 ? `<p style="margin: 10px 0 0; font-size: 13px; line-height: 1.6; color: ${T.muted};">${details.join("<br>")}</p>` : ""}
        ${outcome.source_url ? `<a href="${escapeHtml(outcome.source_url)}" style="display: inline-block; margin-top: 10px; font-size: 13px; font-weight: 700; color: ${T.outcomeText}; text-decoration: none;">${escapeHtml(COPY[locale].officialResult)} &rarr;</a>` : ""}
      </td>
    </tr>
  </table>`;
}

function htmlForCardSection(card: SummaryCardRow, appUrl: string, locale: Locale) {
  const [title, , summary, url] = textLinesForCard(card, appUrl, locale);
  const metadata = cardMetadataParts(card, locale)
    .map((part) => escapeHtml(part))
    .join(`<span style="color: ${T.border};">&nbsp;&nbsp;&bull;&nbsp;&nbsp;</span>`);
  const rawCategory = card.category_tags?.[0] || (locale === "es" ? "Actualización cívica" : "Civic update");
  const category = categoryLabel(locale, rawCategory) || rawCategory;

  return `
        <div style="font-size: 13px; font-weight: 600; line-height: 1.5; color: ${T.muted};">
          ${metadata}
        </div>
        <h2 style="margin: 6px 0 0; font-size: 19px; font-weight: 800; line-height: 1.3; color: ${T.ink};">
          ${escapeHtml(title)}
        </h2>
        <div style="margin: 10px 0 0;">
          <span style="display: inline-block; padding: 3px 10px; border: 1px solid ${T.border}; border-radius: 999px; background: ${T.surface}; font-size: 12px; font-weight: 700; line-height: 1.5; color: ${T.muted};">
            ${escapeHtml(category)}
          </span>
        </div>
        <p style="margin: 12px 0 0; font-size: 15px; line-height: 1.65; color: ${T.body};">
          ${escapeHtml(summary)}
        </p>
        ${htmlForOutcome(card.outcome, locale)}
        <a href="${escapeHtml(url)}" style="display: inline-block; margin-top: 14px; font-size: 14px; font-weight: 700; color: ${T.civic}; text-decoration: none;">
          ${escapeHtml(COPY[locale].readCard)} &rarr;
        </a>`;
}

function textForCard(card: SummaryCardRow, appUrl: string, locale: Locale) {
  const [title, metadata, summary, url] = textLinesForCard(card, appUrl, locale);
  return [title, metadata, summary, ...textLinesForOutcome(card.outcome, locale), url, ""];
}

function htmlForCard(card: SummaryCardRow, appUrl: string, locale: Locale) {
  return `
    <tr>
      <td style="padding: 0 0 14px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
          <tr>
            <td style="padding: 20px; border: 1px solid ${T.border}; border-radius: 8px; background: ${T.surface};">
              ${htmlForCardSection(card, appUrl, locale)}
            </td>
          </tr>
        </table>
      </td>
    </tr>`;
}

export function buildNewPostsDigestEmail({
  cards,
  appUrl,
  selectionLabel = "your area",
  spanishSelectionLabel,
  unsubscribeUrl
}: NewPostsDigestEmailInput) {
  const spanishLabel = spanishSelectionLabel || (selectionLabel === "your area" ? "tu área" : selectionLabel);
  const count = cards.length;
  const englishSubject =
    count === 1
      ? `Weekly SimpleCity digest: 1 civic update for ${selectionLabel}`
      : `Weekly SimpleCity digest: ${count} civic updates for ${selectionLabel}`;
  const spanishSubject =
    count === 1
      ? `Resumen semanal de SimpleCity: 1 actualización cívica para ${spanishLabel}`
      : `Resumen semanal de SimpleCity: ${count} actualizaciones cívicas para ${spanishLabel}`;
  const subject = `${englishSubject} / ${spanishSubject}`;
  const safeAppUrl = normalizeAppUrl(appUrl);
  const spanishCards = cards
    .map((card) => card.translations?.es)
    .filter((card): card is SummaryCardRow => Boolean(card));
  const preheader = spanishCards.length > 0
    ? "Your weekly civic updates are ready in English and Spanish. / Tus actualizaciones cívicas semanales están listas en inglés y español."
    : "Your weekly civic updates are ready. / Tus actualizaciones cívicas semanales están listas.";
  const englishCardRows = cards
    .map((card) => htmlForCard(card, safeAppUrl, "en"))
    .join("");
  const spanishCardRows = spanishCards
    .map((card) => htmlForCard(card, safeAppUrl, "es"))
    .join("");
  const updateCountLabel = count === 1 ? "1 new civic update" : `${count} new civic updates`;
  const spanishCountLabel = count === 1
    ? "1 nueva actualización cívica"
    : `${count} nuevas actualizaciones cívicas`;
  const spanishSection = spanishCards.length > 0
    ? `${emailDivider(32)}
        ${emailEyebrow(COPY.es.sectionLabel)}
        <h2 style="margin: 8px 0 0; font-size: 22px; font-weight: 900; line-height: 1.2; color: ${T.ink};">
          ${escapeHtml(spanishCountLabel)}
        </h2>
        <p style="margin: 10px 0 24px; font-size: 15px; line-height: 1.65; color: ${T.muted};">
          ${escapeHtml(COPY.es.intro)}
        </p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
          ${spanishCardRows}
        </table>`
    : "";
  const footer = `<p style="margin: 0; font-size: 12px; line-height: 1.6; color: ${T.faint};">
      ${escapeHtml(COPY.en.disclaimer)}
    </p>
    ${spanishCards.length > 0
      ? `<p style="margin: 8px 0 0; font-size: 12px; line-height: 1.6; color: ${T.faint};">
      ${escapeHtml(COPY.es.disclaimer)}
    </p>`
      : ""}
    ${unsubscribeUrl
      ? `<p style="margin: 10px 0 0; font-size: 12px; line-height: 1.6; color: ${T.faint};">
      <a href="${escapeHtml(unsubscribeUrl)}" style="color: ${T.muted}; font-weight: 600; text-decoration: underline;">${COPY.en.unsubscribe} / ${COPY.es.unsubscribe}</a>
    </p>`
      : ""}`;

  const html = renderEmailLayout({
    appUrl: safeAppUrl,
    preheader,
    footer,
    body: `${emailEyebrow("Weekly digest")}
                <h1 style="margin: 8px 0 0; font-size: 28px; font-weight: 900; line-height: 1.15; color: ${T.ink};">
                  ${escapeHtml(updateCountLabel)} for ${escapeHtml(selectionLabel)}
                </h1>
                <p style="margin: 10px 0 24px; font-size: 15px; line-height: 1.65; color: ${T.muted};">
                  ${escapeHtml(COPY.en.intro)}
                </p>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                  ${englishCardRows}
                </table>
                ${spanishSection}`
  });

  const text = [
    subject,
    "",
    COPY.en.intro,
    "",
    ...cards.flatMap((card) => textForCard(card, safeAppUrl, "en")),
    COPY.en.disclaimer,
    ...(spanishCards.length > 0
      ? [
          "",
          COPY.es.sectionLabel,
          COPY.es.intro,
          "",
          ...spanishCards.flatMap((card) => textForCard(card, safeAppUrl, "es")),
          COPY.es.disclaimer
        ]
      : []),
    unsubscribeUrl ? `${COPY.en.unsubscribe} / ${COPY.es.unsubscribe}: ${unsubscribeUrl}` : ""
  ]
    .filter((line, index, lines) => line || lines[index - 1])
    .join("\n");

  return { subject, html, text };
}

export async function sendNewPostsDigestEmail({
  to,
  cards,
  appUrl,
  selectionLabel,
  spanishSelectionLabel,
  unsubscribeUrl,
  idempotencyKey,
  idempotencyKeyPrefix
}: SendNewPostsDigestInput): Promise<SendEmailResult> {
  const email = buildNewPostsDigestEmail({
    cards,
    appUrl,
    selectionLabel,
    spanishSelectionLabel,
    unsubscribeUrl
  });

  return sendEmail({
    to,
    subject: email.subject,
    html: email.html,
    text: email.text,
    idempotencyKey,
    idempotencyKeyPrefix,
    // RFC 8058 one-click unsubscribe: mail clients POST to this URL.
    headers: unsubscribeUrl
      ? {
          "List-Unsubscribe": `<${unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
        }
      : undefined,
    tags: [
      { name: "kind", value: "new_posts_digest" },
      { name: "jurisdiction", value: emailTagValue(selectionLabel) }
    ]
  });
}

export function labelForEmailSelection(selection: JurisdictionSelection, locale: Locale = "en") {
  if (selection === "all") {
    return locale === "es" ? "todas las ciudades de SimpleCity" : "all SimpleCity cities";
  }
  return getJurisdictionDisplayLabel(selection, locale);
}

export function labelForEmailSelections(selections: JurisdictionSelection[], locale: Locale = "en") {
  if (selections.length === 1) {
    return labelForEmailSelection(selections[0], locale);
  }

  return locale === "es" ? `${selections.length} áreas de SimpleCity` : `${selections.length} SimpleCity areas`;
}
