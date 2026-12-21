import type { Metadata } from "next";
import Link from "@/components/SiteNavigation";
import { notFound } from "next/navigation";
import { isCardUuid } from "@/lib/follows/followedCards";
import { ChevronLeft, ChevronRight, ExternalLink, FileText } from "lucide-react";
import { AddToGoogleCalendarLink } from "@/components/AddToGoogleCalendarLink";
import { MeetingVideoEmbed } from "@/components/MeetingVideoEmbed";
import { SummaryCard } from "@/components/SummaryCard";
import { StatusPill } from "@/components/StatusPill";
import {
  getAdjacentMeetingsForMeeting,
  getMeetingRawVideoDocuments,
  resolveMeetingDetail
} from "@/lib/db/queries";
import {
  JURISDICTION_PREFERENCE_COOKIE,
  getJurisdictionDisplayLabel,
  normalizeJurisdictionSelection,
  toPublicJurisdictionSlug,
  type JurisdictionSelection
} from "@/lib/config/jurisdictions";
import { cookies } from "next/headers";
import { displayMeetingTitle, displayMeetingType } from "@/lib/utils/meetingDisplay";
import { displayDocumentLabel, displayDocumentType } from "@/lib/utils/documentDisplay";
import { formatDisplayDate } from "@/lib/utils/date";
import { getEmbeddableVideoDocuments, getVideoLinkUrl } from "@/lib/utils/videoEmbed";
import { t } from "@/lib/i18n";
import { getPageLocale, getRequestLocale } from "@/lib/i18n/server";
import { getConfiguredAppUrl } from "@/lib/appUrl";
import { localizedSeoUrls, seoLocale, serializeJsonLd } from "@/lib/seo";
import type { DecisionOutcome, SummaryCardRow } from "@/lib/types";
import { isSantaBarbaraPlanningMeeting } from "@/lib/utils/santaBarbaraBody";

export const revalidate = 300;

const MENLO_PARK_MAY_12_MINUTES_URL =
  "https://www.menlopark.gov/files/sharedassets/public/v/1/agendas-and-minutes/city-council/2026-meetings/minutes/20260512-city-council-regular-minutes-approved.pdf";
const MENLO_PARK_MAY_12_DECIDED_AT = "2026-05-12T18:00:00-07:00";

const MENLO_PARK_MAY_12_OUTCOME_PREVIEW = {
  queryValue: "menlo-park-may-12-2026",
  meetingId: "f14bb7d0-b975-490d-9d97-44591819e383",
  outcomesByOriginalCardId: {
    "d1a3ee43-85f4-41f1-a2c4-ef1d1dcf6125": {
      kind: "approved",
      headline: "Passed unanimously",
      summary: "The City Council approved this item as part of the consent calendar.",
      vote: "Unanimous"
    },
    "e0546e83-becf-431b-9235-76d9ea6a155c": {
      kind: "approved",
      headline: "Passed unanimously",
      summary: "The City Council approved this item as part of the consent calendar.",
      vote: "Unanimous"
    },
    "8e619b41-c520-47e1-a788-1261f64a2e37": {
      kind: "approved",
      headline: "Passed unanimously",
      summary: "The City Council approved this item as part of the consent calendar.",
      vote: "Unanimous"
    },
    "1cdbecbc-a4e4-4f87-afe8-f3d1ed7c2ce2": {
      kind: "approved",
      headline: "Passed unanimously",
      summary: "The City Council approved this item as part of the consent calendar.",
      vote: "Unanimous"
    },
    "7a6e4a3b-8f47-4f6b-9910-71dc859c00e5": {
      kind: "other",
      headline: "Direction provided",
      summary:
        "The City Council directed staff to assess staffing and deployment, strengthen recruitment and field training, continue data-driven crime prevention, and make targeted technology and accountability improvements.",
      next_step: "Staff will use the direction to shape the fiscal year 2026-27 public safety priority."
    },
    "d5b7b717-1245-4b30-9e27-15b42f4b61bc": {
      kind: "other",
      headline: "Direction provided",
      summary:
        "The City Council directed staff on capital-plan funding, project delays and cancellation, budget reductions, quiet-zone funding, and adding the Sharon Park Pond Pump Station replacement.",
      next_step: "Staff will incorporate the direction into the five-year capital improvement plan."
    },
    "43cddd16-b096-407d-b9d2-72aceef86e54": {
      kind: "continued",
      headline: "Continued to June 9",
      summary:
        "The City Council continued the solid-waste rate public hearing by acclamation to June 9, 2026, at 6 p.m. No final rate decision was made at this meeting.",
      vote: "By acclamation",
      next_step: "The public hearing resumes June 9, 2026, at 6 p.m."
    },
    "b311b88a-123f-40b1-bc31-3023f703ad35": {
      kind: "continued",
      headline: "Continued to June 9",
      summary:
        "The City Council continued the municipal-water rate public hearing by acclamation to June 9, 2026, at 6 p.m. No final rate decision was made at this meeting.",
      vote: "By acclamation",
      next_step: "The public hearing resumes June 9, 2026, at 6 p.m."
    },
    "3b29c0d9-2796-4996-b4e7-e1356082220b": {
      kind: "other",
      headline: "No action taken",
      summary:
        "The City Council took no action on the temporary Senate Bill 79 zoning-map exclusion and directed staff to keep the council advised of applications submitted under SB 79.",
      next_step: "Staff will keep the City Council advised of SB 79 applications."
    }
  } satisfies Record<string, Omit<DecisionOutcome, "decided_at" | "source_url">>
} as const;

function outcomeForLocalPreview(
  card: SummaryCardRow,
  meetingId: string,
  requestedPreview: string | undefined
) {
  if (card.outcome) return card.outcome;
  if (
    process.env.NODE_ENV !== "development" ||
    requestedPreview !== MENLO_PARK_MAY_12_OUTCOME_PREVIEW.queryValue ||
    meetingId !== MENLO_PARK_MAY_12_OUTCOME_PREVIEW.meetingId
  ) {
    return null;
  }

  const outcome =
    MENLO_PARK_MAY_12_OUTCOME_PREVIEW.outcomesByOriginalCardId[
      card.id as keyof typeof MENLO_PARK_MAY_12_OUTCOME_PREVIEW.outcomesByOriginalCardId
    ];
  if (!outcome) return null;

  return {
    ...outcome,
    decided_at: MENLO_PARK_MAY_12_DECIDED_AT,
    source_url: MENLO_PARK_MAY_12_MINUTES_URL
  } satisfies DecisionOutcome;
}

export async function generateMetadata({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ jurisdiction?: string; previewOutcome?: string; lang?: string }>;
}): Promise<Metadata> {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const locale = await getPageLocale(query.lang);
  const requestedJurisdiction = normalizeJurisdictionSelection(query.jurisdiction);
  const { meeting } = isCardUuid(id)
    ? await resolveMeetingDetail(id, requestedJurisdiction, locale)
    : { meeting: null };
  if (!meeting) {
    return {
      title: locale === "es" ? "Reunión no encontrada | SimpleCity" : "Meeting not found | SimpleCity",
      robots: { index: false }
    };
  }

  const jurisdictionSlug = canonicalMeetingJurisdiction(meeting.jurisdiction_slug, requestedJurisdiction);
  const jurisdictionLabel = getJurisdictionDisplayLabel(
    meeting.jurisdiction_slug || meeting.jurisdiction_name,
    locale
  );
  const meetingTitle = displayMeetingTitle(
    meeting,
    locale === "es" ? "Reunión pública" : "Public meeting",
    locale
  );
  const date = formatDisplayDate(meeting.date_text, meeting.meeting_datetime, meeting.time_text, locale);
  const title = `${meetingTitle} - ${jurisdictionLabel} | SimpleCity`;
  const description =
    locale === "es"
      ? `${meetingTitle} el ${date}. Consulta la agenda, los documentos oficiales y los resúmenes de decisiones de ${jurisdictionLabel}.`
      : `${meetingTitle} on ${date}. View the agenda, official documents, and decision briefings from ${jurisdictionLabel}.`;
  const canonicalUrl = new URL(`/meetings/${encodeURIComponent(id)}`, getConfiguredAppUrl());
  canonicalUrl.searchParams.set("jurisdiction", jurisdictionSlug);
  const urls = localizedSeoUrls(canonicalUrl, seoLocale(query.lang));

  return {
    title,
    description,
    alternates: { canonical: urls.canonical, languages: urls.languages },
    openGraph: {
      title,
      description,
      type: "article",
      url: urls.canonical,
      siteName: "SimpleCity"
    },
    twitter: { card: "summary", title, description }
  };
}

/**
 * The canonical URL names the meeting's own jurisdiction, so every way of
 * reaching a meeting (no parameter, a different saved place, "All") points
 * search engines at one address.
 */
function canonicalMeetingJurisdiction(
  meetingJurisdiction: string | null | undefined,
  fallback: JurisdictionSelection
) {
  return toPublicJurisdictionSlug(
    meetingJurisdiction ? normalizeJurisdictionSelection(meetingJurisdiction) : fallback
  );
}

function meetingHref(meetingId: string, jurisdiction: string) {
  return `/meetings/${meetingId}?jurisdiction=${encodeURIComponent(jurisdiction)}`;
}

function sourceHost(sourceUrl: string | null) {
  if (!sourceUrl) return null;
  try {
    return new URL(sourceUrl).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

export default async function MeetingDetailPage({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ jurisdiction?: string; previewOutcome?: string; lang?: string }>;
}) {
  const [{ id }, query, locale, cookieStore] = await Promise.all([
    params,
    searchParams,
    getRequestLocale(),
    cookies()
  ]);
  const requestedJurisdiction = normalizeJurisdictionSelection(
    query.jurisdiction || cookieStore.get(JURISDICTION_PREFERENCE_COOKIE)?.value
  );
  // Meeting ids are UUIDs; anything else would query every regional database.
  if (!isCardUuid(id)) notFound();
  const {
    meeting,
    cards,
    documents,
    selection: jurisdiction
  } = await resolveMeetingDetail(id, requestedJurisdiction, locale);

  if (!meeting) notFound();
  const publicJurisdiction = toPublicJurisdictionSlug(jurisdiction);
  const [rawVideoDocuments, { newerMeeting, olderMeeting }] = await Promise.all([
    getEmbeddableVideoDocuments(documents).length > 0
      ? Promise.resolve([])
      : getMeetingRawVideoDocuments(id, jurisdiction),
    getAdjacentMeetingsForMeeting(meeting, jurisdiction, locale)
  ]);
  const videoDocuments = rawVideoDocuments.length > 0 ? [...documents, ...rawVideoDocuments] : documents;
  const jurisdictionLabel = getJurisdictionDisplayLabel(
    meeting.jurisdiction_slug || meeting.jurisdiction_name,
    locale
  );
  const isAdvisoryPlanningMeeting = isSantaBarbaraPlanningMeeting(meeting);
  const isCancelled = Boolean(meeting.status?.toLowerCase().includes("cancel"));
  const officialSourceHost = sourceHost(meeting.source_url);
  const meetingTitleFallback = locale === "es" ? "Reunión no indicada" : "Meeting not listed";
  const canonicalUrl = new URL(`/meetings/${encodeURIComponent(id)}`, getConfiguredAppUrl());
  canonicalUrl.searchParams.set(
    "jurisdiction",
    canonicalMeetingJurisdiction(meeting.jurisdiction_slug, jurisdiction)
  );
  const eventJsonLd = meeting.meeting_datetime
    ? {
        "@context": "https://schema.org",
        "@type": "Event",
        name: displayMeetingTitle(meeting, meetingTitleFallback, locale),
        startDate: meeting.meeting_datetime,
        eventStatus:
          isCancelled
            ? "https://schema.org/EventCancelled"
            : "https://schema.org/EventScheduled",
        eventAttendanceMode: "https://schema.org/MixedEventAttendanceMode",
        location: meeting.location
          ? { "@type": "Place", name: meeting.location }
          : undefined,
        organizer: { "@type": "GovernmentOrganization", name: jurisdictionLabel },
        url: canonicalUrl.toString(),
        sameAs: meeting.source_url || undefined
      }
    : null;
  const renderMeetingNavigation = (className: string) => (
    <nav
      aria-label={locale === "es" ? "Navegación entre reuniones" : "Meeting navigation"}
      className={className}
    >
      {olderMeeting ? (
        <Link
          href={meetingHref(olderMeeting.id, publicJurisdiction)}
          aria-label={`${locale === "es" ? "Reunión anterior" : "Previous Meeting"}: ${displayMeetingTitle(olderMeeting, meetingTitleFallback, locale)}`}
          title={displayMeetingTitle(olderMeeting, meetingTitleFallback, locale)}
          className="action-secondary-sm group"
        >
          <ChevronLeft aria-hidden className="h-4 w-4 shrink-0 text-ink" />
          <span>{locale === "es" ? "Anterior" : "Previous"}</span>
        </Link>
      ) : (
        <div aria-disabled="true" className="action-disabled-sm">
          <ChevronLeft aria-hidden className="h-4 w-4 shrink-0 text-black/25" />
          <span>{locale === "es" ? "Anterior" : "Previous"}</span>
        </div>
      )}

      {newerMeeting ? (
        <Link
          href={meetingHref(newerMeeting.id, publicJurisdiction)}
          aria-label={`${locale === "es" ? "Siguiente reunión" : "Next Meeting"}: ${displayMeetingTitle(newerMeeting, meetingTitleFallback, locale)}`}
          title={displayMeetingTitle(newerMeeting, meetingTitleFallback, locale)}
          className="action-secondary-sm group"
        >
          <span>{locale === "es" ? "Siguiente" : "Next"}</span>
          <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-ink" />
        </Link>
      ) : (
        <div aria-disabled="true" className="action-disabled-sm">
          <span>{locale === "es" ? "Siguiente" : "Next"}</span>
          <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-black/25" />
        </div>
      )}
    </nav>
  );

  return (
    <div className="section-shell py-10">
      {eventJsonLd ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(eventJsonLd) }}
        />
      ) : null}
      <div className="mb-8 grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="max-w-4xl">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={meeting.status} locale={locale} />
            <span className="chip chip-selected">
              {jurisdictionLabel}
            </span>
            <span className="text-sm font-semibold text-black/70">
              {formatDisplayDate(meeting.date_text, meeting.meeting_datetime, meeting.time_text, locale)}
            </span>
          </div>
          <h1 className="page-title mt-3">{displayMeetingTitle(meeting, meetingTitleFallback, locale)}</h1>
          <p className="page-copy mt-3 text-base">{displayMeetingType(meeting, t(locale, "meetingTypeNotListed"), locale)}</p>
          {isAdvisoryPlanningMeeting ? (
            <div className="mt-4 max-w-3xl rounded-lg border border-[#d6bd7d] bg-[#fff8e7] px-4 py-3 text-sm font-semibold leading-6 text-[#684b13]">
              <strong>{locale === "es" ? "Órgano asesor:" : "Advisory body:"}</strong>{" "}
              {locale === "es"
                ? "las recomendaciones de la Comisión de Planificación no son decisiones finales del condado."
                : "Planning Commission recommendations are not final county decisions."}
            </div>
          ) : null}
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <AddToGoogleCalendarLink meeting={meeting} locale={locale} />
            {renderMeetingNavigation("flex flex-wrap items-center gap-2 lg:hidden")}
          </div>
        </div>

        {renderMeetingNavigation("hidden items-center gap-2 lg:sticky lg:top-24 lg:flex")}
      </div>

      <div className="grid gap-8 lg:grid-cols-[1fr_340px]">
        <section className="space-y-4">
          <MeetingVideoEmbed documents={videoDocuments} locale={locale} />

          <div className="rd-rule-panel pt-3">
            <p className="label-eyebrow text-civic">{t(locale, "summaryCards")}</p>
            <h2 className="section-title mt-1">
              {locale === "es" ? "Puntos de agenda en lenguaje claro" : "Easy-to-understand decision summaries"}
            </h2>
          </div>
          {cards.length > 0 ? (
            <div className="grid gap-4">
              {cards.map((card) => {
                const previewOutcome = outcomeForLocalPreview(card, id, query.previewOutcome);
                return (
                  <SummaryCard
                    key={card.id}
                    card={card}
                    outcome={previewOutcome}
                    locale={locale}
                  />
                );
              })}
            </div>
          ) : isCancelled ? (
            <div className="quiet-card p-8">
              <h3 className="text-xl font-bold text-ink">
                {locale === "es" ? "Esta reunión fue cancelada" : "This meeting was cancelled"}
              </h3>
              <p className="mt-2 text-sm leading-6 text-black/70">
                {locale === "es"
                  ? "No hay decisiones que resumir porque la reunión no se llevó a cabo. Consulta la fuente oficial para conocer la próxima fecha de reunión."
                  : "There are no decisions to summarize because the meeting did not take place. Check the official source for the next meeting date."}
              </p>
            </div>
          ) : (
            <div className="quiet-card p-8">
              <h3 className="text-xl font-bold text-ink">
                {locale === "es"
                  ? "Aún no hay tarjetas publicadas para esta reunión"
                  : "No published cards for this meeting yet"}
              </h3>
              <p className="mt-2 text-sm leading-6 text-black/70">
                {locale === "es"
                  ? "Los administradores pueden regenerar resúmenes después de extraer el texto de la agenda."
                  : "Admins can regenerate summaries after agenda text has been extracted."}
              </p>
            </div>
          )}
        </section>

        <aside className="rd-detail-sources space-y-4">
          <section className="rd-rule-panel quiet-card p-5 sm:p-6">
            <h2 className="text-xl font-bold text-ink">{t(locale, "officialDocuments")}</h2>
            <div className="mt-4 space-y-2">
              {documents.length > 0 ? (
                documents.map((doc) => (
                  <a
                    key={doc.id}
                    href={getVideoLinkUrl(doc.source_url)}
                    target="_blank"
                    rel="noreferrer"
                    className="quiet-card interactive-card flex items-start gap-3 p-4 text-sm focus-visible:focus-ring"
                  >
                    <FileText aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-civic" />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-ink">{displayDocumentType(doc, locale)}</span>
                      <span className="block break-words text-black/70">
                        {displayDocumentLabel(doc, locale, t(locale, "officialSource"))}
                      </span>
                    </span>
                    <ExternalLink aria-hidden className="h-4 w-4 shrink-0 text-black/40" />
                  </a>
                ))
              ) : isCancelled && meeting.source_url && officialSourceHost ? (
                <>
                  <a
                    href={meeting.source_url}
                    target="_blank"
                    rel="noreferrer"
                    className="quiet-card interactive-card flex items-start gap-3 p-4 text-sm focus-visible:focus-ring"
                  >
                    <FileText aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-civic" />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-ink">{t(locale, "officialSource")}</span>
                      <span className="block break-words text-black/70">{officialSourceHost}</span>
                    </span>
                    <ExternalLink aria-hidden className="h-4 w-4 shrink-0 text-black/40" />
                  </a>
                  <p className="text-sm leading-6 text-black/70">
                    {locale === "es"
                      ? `${jurisdictionLabel} no publicó una agenda ni otros documentos para esta reunión cancelada.`
                      : `${jurisdictionLabel} did not post an agenda or other documents for this cancelled meeting.`}
                  </p>
                </>
              ) : (
                <p className="text-sm leading-6 text-black/70">{t(locale, "noSourceDocuments")}</p>
              )}
            </div>
          </section>

          <section className="rd-rule-panel quiet-card p-5 sm:p-6">
            <h2 className="text-xl font-bold text-ink">{t(locale, "sourceNote")}</h2>
            <p className="mt-2 text-sm leading-6 text-black/75">
              {locale === "es"
                ? "SimpleCity resume documentos oficiales de reuniones públicas. Siempre revisa la fuente original antes de tomar decisiones formales."
                : "SimpleCity summarizes official public meeting documents. Always check the original source before making formal decisions."}
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
