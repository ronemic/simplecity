"use client";

import { ChevronLeft, ChevronRight, List, Loader2, Map as MapIcon, Search, SlidersHorizontal } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { DecisionFilters } from "@/components/DecisionFilters";
import { DecisionSearchForm } from "@/components/DecisionSearchForm";
import { EmptyState } from "@/components/EmptyState";
import { PaginationJumpForm } from "@/components/PaginationJumpForm";
import { SummaryCard } from "@/components/SummaryCard";
import { type Locale, t } from "@/lib/i18n";
import type { SummaryCardRow } from "@/lib/types";
import { type CategoryName } from "@/lib/constants";
import { cn } from "@/lib/utils/cn";
import { DECISION_SORTS, type DecisionSort } from "@/lib/utils/decisionFilters";
import type { DecisionResultFilter as ResultFilter } from "@/lib/utils/decisionResultFilter";
import {
  SantaBarbaraInterestHub,
  type SantaBarbaraDecisionView
} from "@/components/SantaBarbaraInterestHub";
import { DecisionMapPanel } from "@/components/DecisionMapPanel";
import type { ShortWordRule } from "@/lib/utils/searchWords";

function resultSummary(locale: Locale, start: number, end: number, total: number) {
  if (total === 0) return locale === "es" ? "0 decisiones" : "0 decisions";

  return locale === "es"
    ? `Mostrando ${start}-${end} de ${total} ${total === 1 ? "decisión" : "decisiones"}`
    : `Showing ${start}-${end} of ${total} ${total === 1 ? "decision" : "decisions"}`;
}

export function DecisionBrowser({
  cards,
  initialSearch,
  currentPage,
  pageCount,
  pageSize,
  totalCount,
  shortWords,
  selectedCategory,
  topicCategories,
  selectedResult,
  locale,
  emptyDescription,
  resultFilter,
  resultsCoverageInline,
  showTopicFilters = true,
  showSantaBarbaraInterestPilot = false,
  mapJurisdiction,
  sort = "newest",
  listSidebar
}: {
  cards: SummaryCardRow[];
  initialSearch: string;
  currentPage: number;
  pageCount: number;
  pageSize: number;
  totalCount: number;
  shortWords?: ShortWordRule;
  selectedCategory?: CategoryName;
  topicCategories?: readonly CategoryName[];
  selectedResult?: ResultFilter;
  locale: Locale;
  emptyDescription: string;
  resultFilter?: ReactNode;
  resultsCoverageInline?: ReactNode;
  showTopicFilters?: boolean;
  showSantaBarbaraInterestPilot?: boolean;
  mapJurisdiction: string;
  sort?: DecisionSort;
  /** Shown beside the list view only, so the map keeps the full width. */
  listSidebar?: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [search, setSearch] = useState(initialSearch);
  const submittedSearch = useRef(initialSearch);
  const [pendingPage, setPendingPage] = useState<number | null>(null);
  const [santaBarbaraView, setSantaBarbaraView] = useState<SantaBarbaraDecisionView>("all");
  const [showSearch, setShowSearch] = useState(Boolean(initialSearch));
  // Only a click on Search moves focus into the box; a page that loads with
  // ?q= already open leaves focus where the browser put it.
  const [searchOpenedByReader, setSearchOpenedByReader] = useState(false);
  const [showFilters, setShowFilters] = useState(Boolean(selectedCategory || selectedResult));
  const [mapPointCount, setMapPointCount] = useState<{ key: string; count: number } | null>(null);
  const [isPending, startTransition] = useTransition();
  const decisionView = searchParams.get("view") === "map" ? "map" : "list";
  const resultStart = totalCount === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const resultEnd = totalCount === 0 ? 0 : resultStart + cards.length - 1;
  const highlight = initialSearch.trim();
  const mapParams = new URLSearchParams(searchParams.toString());
  mapParams.set("jurisdiction", mapJurisdiction);
  mapParams.delete("page");
  mapParams.delete("view");
  const mapQuery = mapParams.toString();
  const mapPointCountKey = `${locale}:${mapQuery}`;
  const visibleMapPointCount = mapPointCount?.key === mapPointCountKey
    ? mapPointCount.count
    : null;
  const updateMapPointCount = useCallback((count: number) => {
    setMapPointCount({ key: mapPointCountKey, count });
  }, [mapPointCountKey]);

  useEffect(() => {
    // The URL changed from outside this input (back/forward, a filter link):
    // adopt it instead of pushing the stale local value back.
    if (initialSearch !== submittedSearch.current) {
      submittedSearch.current = initialSearch;
      setSearch(initialSearch);
    }
  }, [initialSearch]);

  useEffect(() => {
    const query = search.trim();
    if (query === initialSearch) return;

    const timer = window.setTimeout(() => {
      const params = new URLSearchParams(searchParams.toString());
      if (query) params.set("q", query);
      else params.delete("q");
      params.delete("page");
      const nextUrl = `${pathname}${params.size > 0 ? `?${params.toString()}` : ""}`;

      submittedSearch.current = query;
      startTransition(() => {
        router.replace(nextUrl, { scroll: false });
      });
    }, 350);

    return () => window.clearTimeout(timer);
  }, [initialSearch, pathname, router, search, searchParams]);

  function pageUrl(page: number) {
    const params = new URLSearchParams(searchParams.toString());
    if (page > 1) params.set("page", String(page));
    else params.delete("page");
    return `${pathname}${params.size > 0 ? `?${params.toString()}` : ""}`;
  }

  function changePage(page: number) {
    setPendingPage(page);
    startTransition(() => {
      router.push(pageUrl(page));
    });
  }

  const withSidebar = decisionView === "list" && Boolean(listSidebar);

  function changeSort(nextSort: DecisionSort) {
    const params = new URLSearchParams(searchParams.toString());
    if (nextSort === "newest") params.delete("sort");
    else params.set("sort", nextSort);
    params.delete("page");
    const nextUrl = `${pathname}${params.size > 0 ? `?${params.toString()}` : ""}`;

    startTransition(() => {
      router.replace(nextUrl, { scroll: false });
    });
  }

  function changeDecisionView(view: "list" | "map") {
    const params = new URLSearchParams(searchParams.toString());
    if (view === "map") params.set("view", "map");
    else params.delete("view");
    params.delete("page");
    const nextUrl = `${pathname}${params.size > 0 ? `?${params.toString()}` : ""}`;

    startTransition(() => {
      router.replace(nextUrl, { scroll: false });
    });
  }

  // Shared with the expanded map, which covers the page these normally sit on.
  // Same markup in both places, so the controls behave identically.
  const searchToggle = (
    <button
      type="button"
      aria-expanded={showSearch}
      onClick={() => {
        setSearchOpenedByReader(!showSearch);
        setShowSearch(!showSearch);
      }}
      className="action-link !min-h-8 !px-1 !text-xs sm:!min-h-10 sm:!px-2 sm:!text-sm"
    >
      <Search aria-hidden className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
      {locale === "es" ? "Buscar" : "Search"}
    </button>
  );

  const filterToggle = (
    <button
      type="button"
      aria-expanded={showFilters}
      onClick={() => setShowFilters((value) => !value)}
      className="action-link !min-h-8 !px-1 !text-xs sm:!min-h-10 sm:!px-2 sm:!text-sm"
    >
      <SlidersHorizontal aria-hidden className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
      {locale === "es" ? "Filtros" : "Filters"}
      {selectedCategory || selectedResult ? (
        <span className="tabular-nums text-black/45">
          {[selectedCategory, selectedResult].filter(Boolean).length}
        </span>
      ) : null}
    </button>
  );

  const searchPanel = showSearch ? (
    <div className="max-w-3xl border-b border-black/10 py-3" aria-busy={isPending}>
      <DecisionSearchForm
        search={search}
        onSearchChange={setSearch}
        locale={locale}
        autoFocus={searchOpenedByReader}
      />
    </div>
  ) : null;

  const filterPanel = showFilters ? (
    <div className="border-b border-black/10 py-3">
      {resultFilter ? <div className="max-w-xs">{resultFilter}</div> : null}
      {showTopicFilters ? (
        <div className={resultFilter ? "mt-3" : ""}>
          <DecisionFilters
            selectedCategory={selectedCategory}
            categories={topicCategories}
            locale={locale}
          />
        </div>
      ) : null}
    </div>
  ) : null;

  return (
    <>
      {showSantaBarbaraInterestPilot && santaBarbaraView === "interests" ? (
        <SantaBarbaraInterestHub
          activeView={santaBarbaraView}
          locale={locale}
          onViewChange={setSantaBarbaraView}
        />
      ) : null}

      {santaBarbaraView === "all" ? (
        <div
          className={cn(
            withSidebar && "grid gap-x-10 lg:grid-cols-[minmax(0,2.1fr)_minmax(0,1fr)]"
          )}
        >
            {/* With the sidebar, row 1 holds this toolbar and the sidebar's
                heading (bottom-aligned so their divider lines meet) and row 2
                starts the list and the meeting calendar together. */}
            <div
              className={cn(
                "flex min-w-0 flex-wrap items-end justify-between gap-x-5 gap-y-2 border-b border-black/10 py-2.5 sm:py-3",
                withSidebar && "lg:col-start-1 lg:row-start-1 lg:self-end"
              )}
            >
              <div>
                <h2 className="text-base font-black text-ink sm:text-lg">
                  {locale === "es" ? "Decisiones recientes" : "Latest decisions"}
                </h2>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold text-black/50">
                  <p aria-live="polite" className="inline-flex items-center gap-2">
                    {isPending || (decisionView === "map" && visibleMapPointCount === null) ? (
                      <>
                        <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
                        {decisionView === "map"
                          ? locale === "es" ? "Actualizando el mapa" : "Updating map"
                          : locale === "es" ? "Actualizando resultados" : "Updating results"}
                      </>
                    ) : decisionView === "map" ? (
                      locale === "es"
                        ? `${visibleMapPointCount} decisiones en el mapa`
                        : `${visibleMapPointCount} mapped decisions`
                    ) : resultSummary(locale, resultStart, resultEnd, totalCount)}
                  </p>
                  {resultsCoverageInline ? (
                    <>
                      <span aria-hidden className="text-black/25">·</span>
                      <div>{resultsCoverageInline}</div>
                    </>
                  ) : null}
                </div>
              </div>
              <div className="flex w-full flex-wrap items-center gap-x-5 gap-y-2 sm:w-auto sm:gap-x-4">
                <div
                  className="segmented-control w-full sm:w-auto"
                  aria-label={locale === "es" ? "Vista de decisiones" : "Decision view"}
                >
                  <button
                    type="button"
                    aria-current={decisionView === "list" ? "page" : undefined}
                    onClick={() => changeDecisionView("list")}
                    className={cn(
                      "segmented-button",
                      "flex-1 justify-center sm:flex-none",
                      decisionView === "list" && "segmented-button-selected"
                    )}
                  >
                    <List aria-hidden className="h-4 w-4" />
                    {locale === "es" ? "Lista" : "List"}
                  </button>
                  <button
                    type="button"
                    aria-current={decisionView === "map" ? "page" : undefined}
                    onClick={() => changeDecisionView("map")}
                    className={cn(
                      "segmented-button",
                      "flex-1 justify-center sm:flex-none",
                      decisionView === "map" && "segmented-button-selected"
                    )}
                  >
                    <MapIcon aria-hidden className="h-4 w-4" />
                    {locale === "es" ? "Mapa" : "Map"}
                  </button>
                </div>
                {searchToggle}
                {filterToggle}
                {showSantaBarbaraInterestPilot ? (
                  <SantaBarbaraInterestHub
                    activeView="all"
                    locale={locale}
                    onViewChange={setSantaBarbaraView}
                    inline
                  />
                ) : null}
              </div>
            {decisionView === "list" ? (
              <div
                role="group"
                aria-label={locale === "es" ? "Ordenar decisiones" : "Sort decisions"}
                className="flex w-full flex-wrap items-center gap-2.5 pb-1 pt-1"
              >
                <span className="text-sm font-bold text-ink">{locale === "es" ? "Ordenar:" : "Sort:"}</span>
                {DECISION_SORTS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={sort === option}
                    onClick={() => changeSort(option)}
                    className={cn("chip chip-action", sort === option && "chip-selected")}
                  >
                    {option === "newest"
                      ? locale === "es" ? "Más recientes primero" : "Newest first"
                      : locale === "es" ? "Próximas primero" : "Upcoming first"}
                  </button>
                ))}
              </div>
            ) : null}
            </div>

        <div className={cn("min-w-0", withSidebar && "lg:col-start-1 lg:row-start-2")}>
          <div className="mb-5">
            {searchPanel}
            {filterPanel}

          </div>

          {decisionView === "map" ? (
            <DecisionMapPanel
              query={mapQuery}
              locale={locale}
              onPointCountChange={updateMapPointCount}
              controlToggles={
                <>
                  {searchToggle}
                  {filterToggle}
                </>
              }
              controlPanels={
                <>
                  {searchPanel}
                  {filterPanel}
                </>
              }
            />
          ) : (
            <div className="grid gap-3" aria-live="polite">
              {cards.map((card) => (
                <SummaryCard key={card.id} card={card} highlight={highlight} shortWords={shortWords} locale={locale} />
              ))}
              {cards.length === 0 ? (
                <EmptyState
                  title={
                    initialSearch || selectedCategory || selectedResult
                      ? t(locale, "noMatchingDecisions")
                      : t(locale, "noDecisionsYet")
                  }
                  description={
                    initialSearch || selectedCategory || selectedResult
                      ? t(locale, "tryChangingFilters")
                      : emptyDescription
                  }
                />
              ) : null}
            </div>
          )}

          {decisionView === "list" && pageCount > 1 ? (
            <nav
              aria-label={locale === "es" ? "Paginación de decisiones" : "Decision pagination"}
              className="mt-6 flex items-center justify-between gap-3 border-t border-black/10 pt-5"
            >
              <button
                type="button"
                onClick={() => changePage(Math.max(1, currentPage - 1))}
                disabled={currentPage <= 1}
                aria-busy={isPending && pendingPage === currentPage - 1}
                className={`pl-2 ${currentPage <= 1 ? "action-disabled-sm" : "action-secondary-sm"}`}
              >
                {isPending && pendingPage === currentPage - 1 ? (
                  <>
                    <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
                    <span className="sr-only">
                      {locale === "es" ? "Cargando página anterior" : "Loading previous page"}
                    </span>
                  </>
                ) : (
                  <>
                    <ChevronLeft aria-hidden className="h-4 w-4" />
                    <span className="hidden sm:inline">{locale === "es" ? "Anterior" : "Previous"}</span>
                    <span className="sr-only sm:hidden">{locale === "es" ? "Página anterior" : "Previous page"}</span>
                  </>
                )}
              </button>
              <PaginationJumpForm
                key={currentPage}
                page={currentPage}
                pageCount={pageCount}
                locale={locale}
                onPageChange={changePage}
              />
              <button
                type="button"
                onClick={() => changePage(Math.min(pageCount, currentPage + 1))}
                disabled={currentPage >= pageCount}
                aria-busy={isPending && pendingPage === currentPage + 1}
                className={`pr-2 ${currentPage >= pageCount ? "action-disabled-sm" : "action-secondary-sm"}`}
              >
                {isPending && pendingPage === currentPage + 1 ? (
                  <>
                    <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
                    <span className="sr-only">
                      {locale === "es" ? "Cargando página siguiente" : "Loading next page"}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="hidden sm:inline">{locale === "es" ? "Siguiente" : "Next"}</span>
                    <span className="sr-only sm:hidden">{locale === "es" ? "Página siguiente" : "Next page"}</span>
                    <ChevronRight aria-hidden className="h-4 w-4" />
                  </>
                )}
              </button>
            </nav>
          ) : null}
        </div>
        {withSidebar ? listSidebar : null}
        </div>
      ) : null}
    </>
  );
}
