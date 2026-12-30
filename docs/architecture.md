# Architecture

SimpleCity has two halves that meet at the database. The **pipeline** reads government websites and writes cards. The **website** reads those cards.

## The pipeline

`scripts/run-pipeline.ts` starts a run, and `runSimpleCityPipeline` in `lib/pipeline.ts` carries it out for one place at a time.

1. **Scrape.** The place's `platform` in `lib/config/jurisdictions.ts` picks a reader from `lib/sources/` (PrimeGov is in `lib/scraper/primegov.ts`). It returns meetings, documents and, where the site offers them, agenda items. Requests to the same site are spaced two seconds apart by `lib/scraper/siteDelay.ts`.
2. **Read documents.** `lib/scraper/pdfText.ts` extracts text from PDFs. `lib/scraper/ocr.ts` reads scanned minutes, plus scanned agenda attachments where that is turned on. Some places have an extra step here to split the agenda into items.
3. **Prepare model input.** `lib/scraper/prepareLlmInput.ts` builds the exact text each summary will be based on.
4. **Save meetings.** `lib/db/upsertMeetings.ts` saves meetings and documents. `lib/db/reconcileMeetings.ts` fixes outdated statuses and removes empty duplicates.
5. **Skip unchanged work.** `lib/db/meetingSourceHash.ts` fingerprints the official text. A meeting whose fingerprint has not changed is not summarized again.
6. **Summarize.** `lib/llm/groq.ts` sends items in small batches, upcoming meetings first. Despite its name, it uses both Groq and OpenRouter. The prompt is in `lib/llm/prompts.ts`.
7. **Check.** `lib/llm/validateSummary.ts` compares each card with the official text. Rejected cards are sent back for correction. An item that still has no good summary gets a fallback card showing only its official title, and later runs try again a limited number of times.
8. **Record results.** `lib/outcomes/` finds decisions and votes in the minutes. `lib/db/upsertDecisionOutcomes.ts` attaches them to cards.

### Limits on each run

- **Model budget:** `getPipelineLlmBudgetLimits` caps OpenRouter requests and tokens. Groq requests do not count toward it.
- **Time:** `--max-runtime-minutes` stops work early enough to save what is done. The next run picks up the rest.
- **Coverage:** with `--require-results-coverage`, a run fails if documents could not be read, results could not be matched, or summaries failed. A red job can still have saved useful data, so read its log.

### Which model is used

Short prompts go to one of up to five Groq keys, then to one more Groq key, then to OpenRouter. Longer prompts go straight to OpenRouter. The rules are in `getLlmProvidersForInput` in `lib/llm/provider.ts`.

### Corrections made by hand

A proven correction is logged in the `admin_audit_log` table with the action `accuracy_correction`. `lib/db/accuracyCorrections.ts` then keeps later runs from overwriting it until the official text changes. A database edit without that log entry can be undone by the next run.

## Databases

Five Supabase projects share one table layout:

| Database | Places |
| --- | --- |
| North San Mateo | Foster City, San Mateo, San Mateo County |
| South San Mateo | Menlo Park, East Palo Alto, Redwood City |
| Santa Clara | Mountain View, Santa Clara County, Los Altos, Los Altos Hills, Los Altos School District, MVLA High School District |
| San Francisco | San Francisco |
| Santa Barbara | Santa Barbara County, Santa Barbara, Santa Maria, Lompoc, Goleta, Carpinteria, Guadalupe, Solvang |

Email subscriptions for every place are in the database that holds San Mateo, the default place. Settings such as `NEXT_PUBLIC_FOSTER_CITY_SUPABASE_URL` are older per-city names, still used as a fallback.

The main tables:

| Table | Contents |
| --- | --- |
| `meetings`, `documents` | What was scraped, including extracted text |
| `summary_cards` | The published cards |
| `decision_outcomes` | Official results for those cards |
| `*_translations` | Spanish text for meetings, cards and results |
| `card_events` | The timeline shown on a card |
| `scraper_runs` | A log of each pipeline run |
| `admin_audit_log` | Corrections and repairs |
| `email_*` | Subscribers and sent digests |

Supabase returns at most 1,000 rows per request. Use `readAllPages` in `lib/db/readAllPages.ts` when a query may return more, or rows will be missing without an error.

### Database changes

1. Add a new file to `supabase/migrations/`. Do not edit old ones.
2. Make the same change in `supabase/bootstrap_full.sql`, which sets up a new main database, and `supabase/bootstrap_county.sql`, which sets up a regional one. Rows in the `jurisdictions` table only go in the first.
3. For a new function or trigger, add a check in `supabase/checks/` and list it in `scripts/check-database.sh`.
4. Open a pull request. CI builds a database from the migrations and from each setup file.
5. Apply the migration to every live database that needs it. No workflow in this repo does that for you.

## Schedules

All jobs are GitHub Actions in `.github/workflows/`. Times are UTC, and GitHub often starts them hours late.

| Time | Job | Workflow |
| --- | --- | --- |
| 10:00 | San Mateo | `nightly-scrapers.yml` |
| 10:30 | Foster City | `nightly-scrapers.yml` |
| 11:00 | Santa Clara County | `nightly-scrapers.yml` |
| 11:30 | San Mateo County | `nightly-scrapers.yml` |
| 12:20 | Mountain View | `nightly-scrapers.yml` |
| 12:40 | San Francisco | `nightly-scrapers.yml` |
| 13:10 | Menlo Park | `menlo-park-pipeline.yml` |
| 13:30 | Los Altos | `nightly-scrapers.yml` |
| 14:00 | Redwood City | `nightly-scrapers.yml` |
| 14:30 | East Palo Alto | `nightly-scrapers.yml` |
| 15:00 | Los Altos Hills | `nightly-scrapers.yml` |
| 15:30 | Santa Barbara County | `santa-barbara-county-pipeline.yml` |
| 16:15 | The seven Santa Barbara cities | `santa-barbara-cities-pipeline.yml` |
| 16:30 | Los Altos School District | `los-altos-school-district-pipeline.yml` |
| 18:30 | Missing or outdated Spanish translations | `spanish-translations.yml` |
| Mondays 17:00 | Weekly emails | `weekly-email-digests.yml` |

Scheduled scrapers look back one month, or three months on Mondays. `scripts/scheduled-weekday.mjs` works out which day a late run belongs to.

MVLA High School District has no schedule because its site refuses GitHub's servers. See [its guide](mvla-school-district.md).

`app/api/scrape` and `supabase/functions/nightly-scraper` are another way to start a run. The API is off unless `SCRAPE_API_ENABLED` is `true`, and none of these schedules use it.

## The website

- **Pages** are in `app/`, and most of their data comes from `lib/db/queries.ts`. Public data is cached for about five minutes. Totals are cached for six hours.
- **Languages:** interface text is in `lib/i18n.ts`. The choice is stored in a cookie and can be set with `?lang=es`.
- **`proxy.ts`** handles language links and older addresses. It also returns "not found" for `/admin`, because the admin pages were removed in July 2026.
- **Search:** `lib/utils/searchWords.ts` holds the matching rule, and `lib/db/decisionSearchQuery.ts` turns it into database filters.
- **Following** decisions needs no account.
- **Security headers** are in `next.config.mjs`. A new outside script, image host or API may need to be allowed there.
