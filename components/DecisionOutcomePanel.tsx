"use client";

import {
  Ban,
  Check,
  ChevronDown,
  CircleDot,
  ClipboardCheck,
  ExternalLink,
  Pause,
  Users
} from "lucide-react";
import { useState } from "react";
import type { DecisionOutcome, DecisionOutcomeKind } from "@/lib/types";
import { cn } from "@/lib/utils/cn";
import { safeHttpUrl } from "@/lib/utils/safeUrl";

function decidedAtLabel(value: string, locale: "en" | "es") {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(locale === "es" ? "es-US" : "en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "America/Los_Angeles"
  }).format(parsed);
}

const outcomeStyles: Record<
  DecisionOutcomeKind,
  { container: string; icon: string; label: string; Icon: typeof Check }
> = {
  approved: {
    container: "border-[#9fc6b2] dark:border-[#3c574f] bg-[#f1fbf4] dark:bg-[#1e352f]",
    icon: "bg-[#237a49] text-white",
    label: "text-[#17683b] dark:text-[#9be9bd]",
    Icon: Check
  },
  rejected: {
    container: "border-[#e2b4b0] dark:border-[#5f3839] bg-[#fff4f2] dark:bg-[#332427]",
    icon: "bg-[#a83a31] text-white",
    label: "text-[#8f2e26] dark:text-[#e5a49e]",
    Icon: Ban
  },
  continued: {
    container: "border-[#e7c879] dark:border-[#6a5a2e] bg-[#fff9ea] dark:bg-[#333127]",
    icon: "bg-[#a56308] text-white",
    label: "text-[#86500b] dark:text-[#f0c794]",
    Icon: Pause
  },
  amended: {
    container: "border-[#a9c2e7] dark:border-[#2d466b] bg-[#f1f6fd] dark:bg-[#1c2a3e]",
    icon: "bg-civic text-on-civic",
    label: "text-civic",
    Icon: ClipboardCheck
  },
  other: {
    container: "border-[#bcc8d1] dark:border-[#3f4c59] bg-[#f5f8fa] dark:bg-[#222d38]",
    icon: "bg-[#42677f] text-white",
    label: "text-[#31546c] dark:text-[#abc6d9]",
    Icon: CircleDot
  }
};

export function isLongDecisionOutcomeSummary(summary: string) {
  return summary.trim().length > 240;
}

export function advisoryOutcomeHeadline(headline: string, locale: "en" | "es") {
  const value = headline.trim();
  // Spanish readers get translated headlines, so match the Spanish wording too.
  if (/\b(?:approv(?:ed|al)|adopted|passed)\b|aprob(?:ó|ado|ada|ación)|adopt(?:ó|ado|ada)/i.test(value)) {
    return locale === "es" ? "Recomendó la aprobación" : "Recommended approval";
  }
  if (/\b(?:reject(?:ed|ion)|denied|failed|defeated)\b|rechaz(?:ó|ado|ada|o)|deneg(?:ó|ado|ada|ación)/i.test(value)) {
    return locale === "es" ? "Recomendó la denegación" : "Recommended denial";
  }
  if (/\bamended\b|enmend(?:ó|ado|ada)|modific(?:ó|ado|ada)/i.test(value)) {
    return locale === "es" ? "Recomendación modificada" : "Recommendation amended";
  }
  return value;
}

export function DecisionOutcomePanel({
  outcome,
  locale = "en",
  defaultExpanded = false,
  advisory = false
}: {
  outcome: DecisionOutcome;
  locale?: "en" | "es";
  defaultExpanded?: boolean;
  advisory?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const style = outcomeStyles[outcome.kind];
  const OutcomeIcon = style.Icon;
  const hasLongSummary = isLongDecisionOutcomeSummary(outcome.summary);
  const hasDetails = Boolean(outcome.vote || outcome.next_step || outcome.source_url);
  const updateLabel = advisory
    ? locale === "es" ? "Recomendación de la Comisión" : "Planning Commission recommendation"
    : locale === "es" ? "Actualización de la decisión" : "Decision update";
  const displayedHeadline = advisory
    ? advisoryOutcomeHeadline(outcome.headline, locale)
    : outcome.headline;
  const detailLabel = expanded
    ? locale === "es"
      ? "Ocultar detalles"
      : "Hide update details"
    : locale === "es"
      ? "Ver detalles"
      : "View update details";

  return (
    <section
      aria-label={updateLabel}
      className={cn("relative border-t px-4 py-3.5 sm:px-5 sm:py-4", style.container)}
    >
      <div
        aria-hidden
        className="absolute bottom-0 left-6 top-0 hidden w-px bg-current opacity-20 sm:block"
      />
      <div className="relative sm:pl-12">
        <span
          aria-hidden
          className={cn(
            "mb-2 flex h-8 w-8 items-center justify-center rounded-full shadow-sm sm:absolute sm:left-0 sm:top-0 sm:mb-0",
            style.icon
          )}
        >
          <OutcomeIcon className="h-4 w-4" strokeWidth={2.5} />
        </span>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div className="max-w-3xl">
            <p className={cn("text-xs font-black uppercase tracking-[0.08em]", style.label)}>
              {updateLabel}
            </p>
            <h4 className={cn("mt-0.5 text-lg font-black leading-tight sm:text-xl", style.label)}>
              {displayedHeadline}
            </h4>
            {advisory ? (
              <p className="mt-1 text-xs font-bold leading-5 text-black/60">
                {locale === "es"
                  ? "Esta recomendación es asesora; no es una decisión final del condado."
                  : "This is an advisory recommendation, not a final county decision."}
              </p>
            ) : null}
            <p
              className={cn(
                "mt-1 max-w-3xl text-sm font-semibold leading-6 text-black/70",
                hasLongSummary && !summaryExpanded && "line-clamp-3"
              )}
            >
              {outcome.summary}
            </p>
            {hasLongSummary ? (
              <button
                type="button"
                className={cn(
                  "mt-1 text-sm font-bold underline decoration-current/30 underline-offset-4 hover:decoration-current",
                  style.label
                )}
                onClick={() => setSummaryExpanded((value) => !value)}
                aria-expanded={summaryExpanded}
              >
                {summaryExpanded
                  ? locale === "es" ? "Mostrar menos" : "Show less"
                  : locale === "es" ? "Mostrar resultado completo" : "Show full result"}
              </button>
            ) : null}
          </div>
          {outcome.decided_at ? (
            <p className="shrink-0 text-xs font-bold text-black/50 sm:pt-0.5">
              {advisory
                ? locale === "es" ? "Recomendado" : "Recommended"
                : locale === "es" ? "Decidido" : "Decided"}{" "}
              {decidedAtLabel(outcome.decided_at, locale)}
              <span className="sr-only">.</span>
            </p>
          ) : null}
        </div>

        {hasDetails ? (
          <>
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              className={cn("mt-2 -ml-2 action-link text-sm", style.label)}
              aria-expanded={expanded}
            >
              {detailLabel}
              <ChevronDown
                aria-hidden
                className={cn("h-4 w-4 transition-transform", expanded && "rotate-180")}
              />
            </button>

            {expanded ? (
              <div className="mt-2">
                {outcome.vote || outcome.next_step ? (
                  <dl className="grid overflow-hidden rounded-md border border-black/15 bg-surface/75 sm:grid-cols-[0.8fr_1.6fr]">
                    {outcome.vote ? (
                      <div className="flex gap-2.5 px-3 py-2.5 sm:border-r sm:border-black/15">
                        <Users aria-hidden className={cn("mt-0.5 h-4 w-4 shrink-0", style.label)} />
                        <div>
                          <dt className="text-xs font-bold uppercase tracking-[0.06em] text-black/45">
                            {locale === "es" ? "Votación" : "Vote"}
                          </dt>
                          <dd className="mt-0.5 text-sm font-black text-ink">{outcome.vote}</dd>
                        </div>
                      </div>
                    ) : null}
                    {outcome.next_step ? (
                      <div className="flex gap-2.5 border-t border-black/15 px-3 py-2.5 sm:border-t-0">
                        <ClipboardCheck
                          aria-hidden
                          className={cn("mt-0.5 h-4 w-4 shrink-0", style.label)}
                        />
                        <div>
                          <dt className="text-xs font-bold uppercase tracking-[0.06em] text-black/45">
                            {locale === "es" ? "Lo que sigue" : "What happens next"}
                          </dt>
                          <dd className="mt-0.5 text-sm font-semibold leading-5 text-ink">
                            {outcome.next_step}
                          </dd>
                        </div>
                      </div>
                    ) : null}
                  </dl>
                ) : null}

                {safeHttpUrl(outcome.source_url) ? (
                  <a
                    href={safeHttpUrl(outcome.source_url)!}
                    target="_blank"
                    rel="noreferrer"
                    className={cn("mt-2 action-link text-sm", style.label)}
                  >
                    {advisory
                      ? locale === "es" ? "Ver acta de la recomendación" : "View recommendation record"
                      : locale === "es" ? "Ver resultado de la reunión" : "View meeting result"}
                    <ExternalLink aria-hidden className="h-4 w-4" />
                  </a>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
