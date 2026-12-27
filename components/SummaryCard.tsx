"use client";

import {
  CalendarDays,
  ChevronDown,
  Clock,
  ExternalLink,
  FileText,
  Hourglass,
  Info,
  MessageSquare
} from "lucide-react";
import { useState } from "react";
import { CardShareActions } from "@/components/CardShareActions";
import { DateStack, type DateStackTone } from "@/components/DateStack";
import { DecisionOutcomePanel } from "@/components/DecisionOutcomePanel";
import { FollowButton } from "@/components/FollowButton";
import { PendingLink } from "@/components/PendingLink";
import { HighlightedText } from "@/components/HighlightedText";
import { CATEGORY_DEFINITIONS, type CategoryName } from "@/lib/constants";
import type { DecisionOutcome, SummaryCardRow } from "@/lib/types";
import { getJurisdictionDisplayLabel } from "@/lib/config/jurisdictions";
import { getCommentDeadlineInfo, hasCommentOptionInfo, type CommentDeadlineInfo } from "@/lib/utils/commentDeadline";
import { publicAgendaTitle } from "@/lib/utils/civicPriority";
import type { ShortWordRule } from "@/lib/utils/searchWords";
import { officialSourceFallbackReason } from "@/lib/utils/summaryFallback";
import { displayMeetingType } from "@/lib/utils/meetingDisplay";
import {
  formatCompactDisplayDate,
  formatDisplayDate,
  formatPacificTimestamp,
  isUpcomingMeetingDate,
  meetingDateParts
} from "@/lib/utils/date";
import { dateKeyFromDate } from "@/lib/utils/calendarGrid";
import { cn } from "@/lib/utils/cn";
import { categoryLabel, type Locale, statusLabel, t } from "@/lib/i18n";
import { isMissingSourceValue } from "@/lib/utils/cardContent";
import { cardPreviewText, cardSummaryPoints } from "@/lib/utils/cardShare";
import { outcomeLabel } from "@/lib/cardEvents";
import { isAwaitingDecisionResult } from "@/lib/utils/decisionResultFilter";
import { PENDING_CARD_STATUSES } from "@/lib/utils/officialItemStatus";
import { SantaBarbaraInterestButton } from "@/components/SantaBarbaraInterestButton";
import { latestIsoTimestamp, SANTA_BARBARA_INTEREST_JURISDICTION } from "@/lib/interests/santaBarbara";
import { isSantaBarbaraPlanningCard } from "@/lib/utils/santaBarbaraBody";
import { safeHttpUrl } from "@/lib/utils/safeUrl";

function compactList(items: string[] | null | undefined, locale: Locale) {
  if (!items || items.length === 0) return t(locale, "notListed");
  return items.slice(0, 3).join(", ");
}

/** Some cards hold the "not listed" placeholder in the other language. */
function textOrNotListed(value: string | null | undefined, locale: Locale) {
  return value && !isMissingSourceValue(value) ? value : t(locale, "notListedInSource");
}

export function officialSourceFallbackInfo(
  card: Pick<SummaryCardRow, "why_it_matters">,
  locale: Locale
) {
  const reason = officialSourceFallbackReason(card.why_it_matters);
  if (!reason) return null;

  if (locale === "es") {
    if (reason === "validation_failed") {
      return {
        reason,
        label: "No se pudo verificar el resumen"
      };
    }
    if (reason === "generation_failed") {
      return {
        reason,
        label: "No se generó el resumen"
      };
    }
    if (reason === "summary_omitted") {
      return {
        reason,
        label: "Punto omitido del resumen"
      };
    }
    if (reason === "source_conflict") {
      return {
        reason,
        label: "Las fuentes oficiales no coinciden"
      };
    }
    return {
      reason,
      label: "Resumen no disponible"
    };
  }

  if (reason === "validation_failed") {
    return {
      reason,
      label: "Summary couldn’t be verified"
    };
  }
  if (reason === "generation_failed") {
    return {
      reason,
      label: "Summary wasn’t generated"
    };
  }
  if (reason === "summary_omitted") {
    return {
      reason,
      label: "Item omitted from summary"
    };
  }
  if (reason === "source_conflict") {
    return {
      reason,
      label: "Official sources disagree"
    };
  }
  return {
    reason,
    label: "Summary unavailable"
  };
}

export function isOfficialSourceFallbackCard(card: Pick<SummaryCardRow, "why_it_matters">) {
  return Boolean(officialSourceFallbackInfo(card, "en"));
}

function getCardCommentDeadlineInfo(card: SummaryCardRow) {
  return getCommentDeadlineInfo({
    closes: card.comment_window_closes,
    actionTexts: [
      card.how_to_act_submit_comment,
      card.how_to_act_email
    ]
  });
}

function hasCardCommentOptionInfo(card: SummaryCardRow) {
  return hasCommentOptionInfo({
    closes: card.comment_window_closes,
    actionTexts: [
      card.how_to_act_submit_comment,
      card.how_to_act_email
    ]
  });
}

function getPrimaryCategory(card: SummaryCardRow) {
  const category = (card.category_tags || []).find((item) => item in CATEGORY_DEFINITIONS);
  return category as CategoryName | undefined;
}

/**
 * The badge for a card whose stored status hides or contradicts its recorded
 * result. Returns null when the stored status can stand.
 */
function recordedResultLabel(
  status: string,
  outcome: DecisionOutcome,
  locale: Locale,
  advisory: boolean
) {
  const pending = PENDING_CARD_STATUSES.has(status) || status === "Upcoming";
  if (!pending && status !== "Passed") return null;
  if (advisory) return locale === "es" ? "Recomendación registrada" : "Recommendation recorded";
  switch (outcome.kind) {
    case "approved":
      return statusLabel(locale, "Passed");
    case "amended":
    case "rejected":
      return outcomeLabel(locale, outcome.kind);
    case "continued":
      return /^referred\b/i.test(outcome.source_headline || outcome.headline)
        ? outcomeLabel(locale, "other")
        : statusLabel(locale, "Tabled");
    default:
      return locale === "es" ? "Resultado registrado" : "Result recorded";
  }
}

export function statusSummary(
  card: SummaryCardRow,
  locale: Locale,
  outcome: DecisionOutcome | null = card.outcome || null
) {
  const status = card.status || card.meetings?.status || "Info only";
  const advisory = isSantaBarbaraPlanningCard(card);
  const compactMeetingDate = formatCompactDisplayDate(
    card.meetings?.date_text,
    card.meetings?.meeting_datetime,
    locale
  );

  if (status === "Cancelled" || status === "Canceled" || card.meetings?.status === "Cancelled") {
    return {
      label: t(locale, "meetingCanceled"),
      className: "border-[#e5b6b3] dark:border-[#603638] bg-[#fff1f0] dark:bg-[#332227] text-[#9f2a20] dark:text-[#eaa099]",
      icon: null
    };
  }

  if (isAwaitingDecisionResult(card, outcome)) {
    return {
      label: advisory
        ? locale === "es" ? "Esperando recomendación oficial" : "Awaiting official recommendation"
        : locale === "es" ? "Esperando resultado oficial" : "Awaiting official result",
      className: "border-[#aabce6] dark:border-[#2e416a] bg-[#eef2ff] dark:bg-[#1c263e] text-[#354f9b] dark:text-[#a4b3e0]",
      icon: Hourglass
    };
  }

  // A recorded result outranks the status written when the item was still open.
  const resultLabel =
    outcome && card.meetings?.status === "Past"
      ? recordedResultLabel(status, outcome, locale, advisory)
      : null;
  if (resultLabel) {
    return {
      label: resultLabel,
      className: "border-black/15 bg-black/[0.035] text-black/[0.65]",
      icon: null
    };
  }

  if (status === "Upcoming vote" || status === "Upcoming") {
    return {
      label:
        compactMeetingDate === t(locale, "dateNotListed")
          ? t(locale, "voteUpcoming")
          : status === "Upcoming vote"
            ? advisory
              ? locale === "es"
                ? `Recomendación programada ${compactMeetingDate}`
                : `Recommendation scheduled ${compactMeetingDate}`
              : locale === "es"
                ? `Votación programada ${compactMeetingDate}`
                : `Vote scheduled ${compactMeetingDate}`
            : locale === "es"
              ? `Reunión ${compactMeetingDate}`
              : `Meeting ${compactMeetingDate}`,
      className: "border-[#f0c75e] dark:border-[#6a5a2e] bg-[#fff9e9] dark:bg-[#333127] text-[#a54f00] dark:text-[#f0c094]",
      icon: null
    };
  }

  if (status === "Information only") {
    return {
      label: statusLabel(locale, "Info only"),
      className: "border-[#92dfaa] dark:border-[#2e6546] bg-[#effbf3] dark:bg-[#1e352f] text-[#16743b] dark:text-[#98ebb9]",
      icon: null
    };
  }

  if (status === "Routine approval") {
    return {
      label: statusLabel(locale, status),
      className: "border-[#c6cbd8] dark:border-[#3f4759] bg-[#f4f5f8] dark:bg-[#242a36] text-[#4b5367] dark:text-[#b8becb]",
      icon: null
    };
  }

  return {
    label: statusLabel(locale, status),
    className: "border-black/15 bg-black/[0.035] text-black/[0.65]",
    icon: null
  };
}

export function commentSummary(
  commentDeadline: CommentDeadlineInfo | null,
  hasCommentOption: boolean,
  locale: Locale,
  isUpcoming = true
) {
  if (!hasCommentOption && !commentDeadline) return null;

  if (!isUpcoming) {
    return {
      label: locale === "es" ? "El plazo de comentarios ya pasó" : "Comment period has passed",
      className: "border-black/15 bg-black/[0.035] text-black/[0.65]",
      icon: MessageSquare
    };
  }

  if (commentDeadline) {
    return {
      label: `${t(locale, "commentDeadline")} ${formatCompactDisplayDate(commentDeadline.value, undefined, locale)}`,
      className: "border-[#e7ba6a] dark:border-[#6a552e] bg-[#fff7e8] dark:bg-[#332f27] text-[#7a4808] dark:text-[#f0c794]",
      icon: Clock
    };
  }
  if (hasCommentOption) {
    return {
      label: locale === "es" ? "Abierto a comentarios" : "Open for comment",
      className: "border-[#9fc6b2] dark:border-[#3c574f] bg-[#f1fbf4] dark:bg-[#1e352f] text-[#24613c] dark:text-[#a6debc]",
      icon: MessageSquare
    };
  }
  return null;
}

function jurisdictionLabel(card: SummaryCardRow, locale: Locale) {
  return getJurisdictionDisplayLabel(
    card.jurisdiction_slug || card.meetings?.jurisdiction_slug || card.jurisdiction_name,
    locale
  );
}

function meetingHref(card: SummaryCardRow) {
  const meeting = card.meetings;
  if (!meeting?.id) return null;

  const jurisdiction =
    meeting.jurisdiction_slug === "san-mateo-city"
      ? "san-mateo"
      : meeting.jurisdiction_slug || card.jurisdiction_slug;

  return `/meetings/${meeting.id}${jurisdiction ? `?jurisdiction=${jurisdiction}` : ""}`;
}

function confidenceLabel(card: SummaryCardRow, locale: Locale) {
  const confidence = String(card.confidence || "").trim().toLowerCase();
  if (!["high", "medium", "low"].includes(confidence)) return null;
  const localizedConfidence =
    locale === "es"
      ? confidence === "high"
        ? "alta"
        : confidence === "medium"
          ? "media"
          : "baja"
      : confidence;
  return `${t(locale, "summaryConfidence")}: ${localizedConfidence}`;
}

export function SummaryCard({
  card,
  highlight,
  shortWords,
  locale = "en",
  presentation = "list",
  outcome = card.outcome,
  defaultOutcomeExpanded = false,
  expandOnOutcome = true
}: {
  card: SummaryCardRow;
  highlight?: string;
  shortWords?: ShortWordRule;
  locale?: Locale;
  presentation?: "list" | "share";
  outcome?: DecisionOutcome | null;
  defaultOutcomeExpanded?: boolean;
  expandOnOutcome?: boolean;
}) {
  const [open, setOpen] = useState(expandOnOutcome && Boolean(outcome));
  const isSharePresentation = presentation === "share";
  const showDetails = open || isSharePresentation;
  const TitleTag = isSharePresentation ? "h1" : "h3";
  const meeting = card.meetings;
  const agendaTitle = publicAgendaTitle(card, locale);
  const points = cardSummaryPoints(card, locale);
  const fallbackInfo = officialSourceFallbackInfo(card, locale);
  const officialSourceFallback = Boolean(fallbackInfo);
  const titlePreview = cardPreviewText(card, locale, highlight, shortWords);
  const meetingDate = formatDisplayDate(meeting?.date_text, meeting?.meeting_datetime, meeting?.time_text, locale);
  const compactMeetingDate = formatCompactDisplayDate(meeting?.date_text, meeting?.meeting_datetime, locale);
  const affectedResidents = compactList(card.who_it_affects, locale);
  const affectedTags = (card.who_it_affects || []).filter(Boolean).slice(0, 4);
  const categoryTags = (card.category_tags || []).filter(Boolean).slice(0, 3);
  const topicLabel = categoryTags[0] ? categoryLabel(locale, categoryTags[0]) : t(locale, "topicNotListed");
  const primaryCategory = getPrimaryCategory(card);
  const categoryDefinition = primaryCategory ? CATEGORY_DEFINITIONS[primaryCategory] : null;
  const TopicIcon = categoryDefinition?.icon || FileText;
  const commentDeadline = getCardCommentDeadlineInfo(card);
  const hasCommentOption = hasCardCommentOptionInfo(card);
  const status = statusSummary(card, locale, outcome);
  const isAdvisoryPlanningCard = isSantaBarbaraPlanningCard(card);
  const isUpcoming = isUpcomingMeetingDate(
    meeting?.date_text,
    meeting?.meeting_datetime,
    meeting?.time_text
  );
  const comment = officialSourceFallback
    ? null
    : commentSummary(commentDeadline, hasCommentOption, locale, isUpcoming);
  const summaryConfidence = officialSourceFallback ? null : confidenceLabel(card, locale);
  const createdTimestamp = formatPacificTimestamp(card.created_at, locale);
  const updatedTimestamp = formatPacificTimestamp(card.updated_at, locale);
  const CommentIcon = comment?.icon;
  const StatusIcon = status.icon;
  const cardJurisdictionLabel = jurisdictionLabel(card, locale);
  const meetingPageHref = meetingHref(card);
  const noCommentLabel = t(locale, "noCommentOptionListed");
  const showSantaBarbaraInterest =
    (card.jurisdiction_slug || meeting?.jurisdiction_slug) ===
    SANTA_BARBARA_INTEREST_JURISDICTION;
  const interestActivityAt = latestIsoTimestamp(
    card.updated_at,
    outcome?.updated_at
  );

  const dateParts = meetingDateParts(meeting?.date_text, meeting?.meeting_datetime, locale);
  const dateTone: DateStackTone =
    dateParts?.dayKey === dateKeyFromDate(new Date()) ? "today" : "default";
  const visiblePreview = titlePreview && !officialSourceFallback ? titlePreview : null;

  return (
    <article
      // No overflow-hidden: it clipped the "I'm interested" popover, which opens
      // below the action bar at the card's bottom edge. The last section is
      // rounded instead, so its background still follows the card's corners.
      className={cn(
        "quiet-card [&>*:last-child]:rounded-b-lg",
        isSharePresentation && "rounded-xl shadow-[0_24px_70px_rgba(23,23,23,0.08)] [&>*:last-child]:rounded-b-xl"
      )}
      data-card-id={card.id}
    >
      <div className={cn("flex gap-4 p-4 sm:gap-5 sm:p-5", isSharePresentation && "p-6 sm:gap-7 sm:p-8")}>
        {dateParts ? (
          <DateStack
            month={dateParts.month}
            day={dateParts.day}
            weekday={dateParts.weekday}
            tone={dateTone}
            size={isSharePresentation ? "lg" : "md"}
            dateTime={dateParts.iso}
            title={meetingDate}
            className="hidden pt-0.5 sm:flex"
          />
        ) : null}

        <div className="min-w-0 flex-1">
          <span className="hidden">{topicLabel}</span>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold leading-5 text-black/[0.58]">
            <span>
              <HighlightedText
                text={meeting ? displayMeetingType(meeting, t(locale, "meetingTypeNotListed"), locale) : t(locale, "meetingTypeNotListed")}
                query={highlight}
                shortWords={shortWords}
              />
            </span>
            <span aria-hidden className="h-1 w-1 rounded-full bg-black/25" />
            <span><HighlightedText text={cardJurisdictionLabel} query={highlight} shortWords={shortWords} /></span>
            {isAdvisoryPlanningCard ? (
              <span className="rounded-full border border-[#b8a06a] dark:border-[#59523f] bg-[#fff8e7] dark:bg-[#333027] px-2 py-0.5 text-[0.68rem] font-black uppercase tracking-[0.06em] text-[#765514] dark:text-[#edd096]">
                {locale === "es" ? "Órgano asesor" : "Advisory body"}
              </span>
            ) : null}
          </div>
          <TitleTag
            className={cn(
              "mt-1 line-clamp-3 text-balance text-xl font-black leading-snug text-ink sm:line-clamp-2",
              isSharePresentation &&
                (officialSourceFallback
                  ? "line-clamp-3 text-3xl sm:line-clamp-3 sm:text-4xl"
                  : "line-clamp-none text-3xl sm:line-clamp-none sm:text-4xl")
            )}
          >
            <HighlightedText text={agendaTitle} query={highlight} shortWords={shortWords} />
          </TitleTag>
          {visiblePreview ? (
            <p
              className={cn(
                "mt-1.5 line-clamp-3 max-w-4xl text-sm font-semibold leading-6 text-black/[0.62] sm:line-clamp-2",
                isSharePresentation && "line-clamp-none max-w-4xl text-lg leading-8 sm:line-clamp-none"
              )}
            >
              <HighlightedText text={visiblePreview} query={highlight} shortWords={shortWords} />
            </p>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm font-semibold text-black/[0.62]">
            {fallbackInfo ? (
              <span className="status-chip border-[#d9a34b] dark:border-[#685330] bg-[#fff7e8] dark:bg-[#332f27] text-[#794707] dark:text-[#f0c794]">
                <Info aria-hidden className="h-3.5 w-3.5" />
                {fallbackInfo.label}
              </span>
            ) : null}
            <span className={cn("status-chip", status.className)}>
              {StatusIcon ? <StatusIcon aria-hidden className="h-3.5 w-3.5" /> : null}
              <HighlightedText text={status.label} query={highlight} shortWords={shortWords} />
            </span>
            {comment ? (
              <span className={cn("status-chip", comment.className)}>
                {CommentIcon ? <CommentIcon aria-hidden className="h-3.5 w-3.5" /> : null}
                <HighlightedText text={comment.label} query={highlight} shortWords={shortWords} />
              </span>
            ) : null}
            {/* Phones drop the date tile for width, so the date rides here. */}
            <span className={cn("inline-flex items-center gap-1.5", dateParts && "sm:hidden")}>
                <CalendarDays aria-hidden className="h-4 w-4 text-[#42677f] dark:text-[#aec6d5]" />
                <HighlightedText text={compactMeetingDate} query={highlight} shortWords={shortWords} />
              </span>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="icon-badge">
                <TopicIcon className="h-3.5 w-3.5" />
              </span>
              <HighlightedText text={topicLabel} query={highlight} shortWords={shortWords} />
            </span>
            {!officialSourceFallback && !hasCommentOption ? (
              <span className="inline-flex items-center gap-1.5 text-black/[0.56]">
                <MessageSquare aria-hidden className="h-4 w-4" />
                {noCommentLabel}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div
        className={cn(
          "flex flex-wrap items-center gap-2 border-t border-black/[0.07] bg-[#fbfcfd] dark:bg-[#222c38] px-4 py-2.5 sm:px-5",
          isSharePresentation && "px-6 sm:px-8",
        )}
      >
        <div className={cn("flex flex-wrap items-center gap-2", isSharePresentation && "ml-auto")}>
          {showSantaBarbaraInterest ? (
            <SantaBarbaraInterestButton
              activityAt={interestActivityAt}
              cardId={card.id}
              locale={locale}
              meetingDate={meetingDate}
              meetingStatus={meeting?.status || null}
              title={agendaTitle}
            />
          ) : null}
          <FollowButton cardId={card.id} title={agendaTitle} locale={locale} />
          <CardShareActions cardId={card.id} compact locale={locale} />
        </div>
        {!isSharePresentation ? (
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            className="action-primary-sm decision-card-action ml-auto font-black"
            aria-expanded={open}
          >
            {officialSourceFallback
              ? open
                ? locale === "es" ? "Ocultar texto oficial" : "Hide official text"
                : locale === "es" ? "Mostrar texto oficial" : "Show official text"
              : open
                ? t(locale, "hideSummary")
                : t(locale, "readSummary")}
            <ChevronDown aria-hidden className={cn("h-4 w-4 transition", open && "rotate-180")} />
          </button>
        ) : null}
      </div>

      {showDetails ? (
        <div
          className={cn(
            "border-t border-black/10 bg-surface-muted px-5 py-5 [container-type:inline-size] sm:px-6",
            isSharePresentation && "px-6 py-7 sm:px-8 sm:py-8"
          )}
        >
          {officialSourceFallback ? (
            <section className={cn("max-w-4xl text-sm leading-6 text-black/75", isSharePresentation && "text-base leading-7")}>
              <p className="text-xs font-black uppercase tracking-wide text-civic">
                {locale === "es" ? "Texto de la agenda oficial" : "Official agenda text"}
              </p>
              <div className="mt-2 space-y-2">
                {points.map((point) => (
                  <p key={point}>
                    <HighlightedText text={point} query={highlight} shortWords={shortWords} />
                  </p>
                ))}
              </div>
              <p className="mt-3 text-xs font-medium text-black/50">
                {locale === "es"
                  ? "Basado en la agenda oficial. SimpleCity no ha resumido ni interpretado este texto."
                  : "Based on the official agenda. SimpleCity has not summarized or interpreted this text."}
              </p>
            </section>
          ) : (
            <div
              className={cn(
                // Columns follow the card's width, not the screen's: the same card
                // sits full-width on the decisions tab and in a narrower column
                // on the homepage.
                "summary-detail-grid grid gap-6 text-sm leading-6 text-black/75",
                isSharePresentation && "text-base leading-7 lg:gap-10"
              )}
            >
              <section>
                <p className="text-xs font-black uppercase text-civic">{t(locale, "whatIsHappening")}</p>
                <ul className="mt-2 space-y-2">
                  {points.map((point) => (
                    <li key={point} className="flex gap-2">
                      <span aria-hidden className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-civic" />
                      <span><HighlightedText text={point} query={highlight} shortWords={shortWords} /></span>
                    </li>
                  ))}
                </ul>
              </section>

              <section>
                <p className="text-xs font-black uppercase text-black/[0.55]">{t(locale, "whyItMatters")}</p>
                <p className="mt-2">
                  <HighlightedText
                    text={textOrNotListed(card.why_it_matters, locale)}
                    query={highlight}
                    shortWords={shortWords}
                  />
                </p>
                <p className="mt-4 text-xs font-black uppercase text-black/[0.55]">{t(locale, "whoIsAffected")}</p>
                {affectedTags.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {affectedTags.map((resident) => (
                      <span key={resident} className="meta-chip">
                        <HighlightedText text={resident} query={highlight} shortWords={shortWords} />
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="mt-2"><HighlightedText text={affectedResidents} query={highlight} shortWords={shortWords} /></p>
                )}
              </section>

              <section>
                <p className="text-xs font-black uppercase text-[#8e452e] dark:text-[#e1b2a3]">{t(locale, "howToAct")}</p>
                <div className="mt-2 grid gap-3">
                  <p>
                    <span className="font-bold text-ink">{locale === "es" ? "Asistir: " : "Attend: "}</span>
                    <HighlightedText
                      text={textOrNotListed(card.how_to_act_attend, locale)}
                      query={highlight}
                      shortWords={shortWords}
                    />
                  </p>
                  <p>
                    <span className="font-bold text-ink">{locale === "es" ? "Correo electrónico: " : "Email: "}</span>
                    <HighlightedText
                      text={textOrNotListed(card.how_to_act_email, locale)}
                      query={highlight}
                      shortWords={shortWords}
                    />
                  </p>
                  <p>
                    <span className="font-bold text-ink">{t(locale, "submitComment")}: </span>
                    <HighlightedText
                      text={textOrNotListed(card.how_to_act_submit_comment, locale)}
                      query={highlight}
                      shortWords={shortWords}
                    />
                  </p>
                </div>
              </section>
            </div>
          )}

          <div className="mt-5 flex flex-col gap-3 border-t border-black/10 pt-4 text-sm font-semibold text-black/[0.68] sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-3">
              <span><HighlightedText text={meetingDate} query={highlight} shortWords={shortWords} /></span>
              {meetingPageHref ? (
                <PendingLink
                  href={meetingPageHref}
                  className="action-link"
                  pendingLabel={t(locale, "openingMeeting")}
                >
                  {t(locale, "meetingPage")}
                </PendingLink>
              ) : null}
              {safeHttpUrl(card.source_url) ? (
                <a
                  href={safeHttpUrl(card.source_url)!}
                  target="_blank"
                  rel="noreferrer"
                  className="action-link"
                >
                  {officialSourceFallback
                    ? locale === "es" ? "Ver fuente oficial" : "View official source"
                    : t(locale, "source")}
                  <ExternalLink aria-hidden className="h-4 w-4" />
                </a>
              ) : null}
              {summaryConfidence ? (
                <span className="meta-chip uppercase tracking-normal text-black/50">
                  {summaryConfidence}
                </span>
              ) : null}
            </div>
            {createdTimestamp ? (
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs font-medium text-black/45 sm:justify-end sm:text-right">
                <span>
                  {locale === "es" ? "Publicado" : "Posted"}{" "}
                  <HighlightedText text={createdTimestamp} query={highlight} shortWords={shortWords} />
                </span>
                {updatedTimestamp && updatedTimestamp !== createdTimestamp ? (
                  <span>
                    {locale === "es" ? "Actualizado" : "Updated"}{" "}
                    <HighlightedText text={updatedTimestamp} query={highlight} shortWords={shortWords} />
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {outcome ? (
        <DecisionOutcomePanel
          outcome={outcome}
          locale={locale}
          advisory={isAdvisoryPlanningCard}
          defaultExpanded={defaultOutcomeExpanded || isSharePresentation}
        />
      ) : null}
    </article>
  );
}
