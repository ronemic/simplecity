# Scripts

Scripts read `.env.local`, which normally points at the **live** databases. Check the "Changes live data" column before running one.

Run a script with its `npm run` command where it has one, putting options after `--`:

```sh
npm run outcomes:check -- --jurisdiction=mountain-view --days=90
```

Run the others directly:

```sh
node --import tsx/esm scripts/attach-misfiled-minutes.ts --jurisdiction=carpinteria
```

**These change live data or send email unless you tell them not to:** `run-pipeline.ts`, `send-weekly-digests.ts`, `backfill-translations.ts`, `reconcile-meetings.ts`, `backfill-menlo-park-times.ts` and `seed.ts`.

## Daily work

| Script | Command | What it does | Changes live data |
| --- | --- | --- | --- |
| `run-pipeline.ts` | `pipeline:<place>` | Scrapes, summarizes and saves one place, or all with `pipeline:all` | **Yes**, unless `--no-persist` |
| `backfill-translations.ts` | `translations:backfill` | Fills in missing or outdated Spanish text | **Yes**, unless `--dry-run` |
| `send-weekly-digests.ts` | `email:digests` | Emails subscribers | **Sends real email**, unless `--dry-run` |
| `scheduled-weekday.mjs` | | Tells workflows which day a late run belongs to | No |

Useful pipeline options: `--limit=3`, `--months-back=1`, `--max-runtime-minutes=45`, `--no-summarize`, `--no-persist`, `--headful` (shows the browser).

## Step by step, on your computer only

These save files under `scraped-primegov/<place>/` and never touch a database. Run them in this order to look at each stage.

| Script | Command | What it does |
| --- | --- | --- |
| `scrape-primegov.ts` | `scrape`, `scrape:san-mateo-city`, `scrape:solvang` | Reads PrimeGov |
| `scrape-escribe.ts` | `scrape:foster-city` | Reads eSCRIBE |
| `scrape-iqm2.ts` | `scrape:santa-clara-county` | Reads IQM2 |
| `scrape-legistar.ts` | `scrape:mountain-view`, `scrape:san-francisco`, `scrape:goleta`, `scrape:santa-barbara-county` | Reads Legistar |
| `scrape-los-altos.ts` | `scrape:los-altos`, `scrape:los-altos-hills`, `scrape:carpinteria` | Reads CivicClerk |
| `scrape-menlo-park.ts` | `scrape:menlo-park` | Reads Menlo Park's site |
| `scrape-east-palo-alto.ts` | `scrape:east-palo-alto` | Reads East Palo Alto's sites |
| `scrape-simbli.ts` | `scrape:los-altos-school-district` | Reads Simbli |
| `prepare-llm-input.ts` | `prepare-llm:<place>` | Builds the text sent to the model |
| `generate-simplecity-cards.ts` | `summarize:<place>` | Writes summaries. Uses paid model requests |

## Checks

These only read the databases.

| Script | Command | What it does |
| --- | --- | --- |
| `check-stored-outcomes.ts` | `outcomes:check` | Lists published results that differ from the saved official records |
| `audit-decision-outcomes.ts` | `outcomes:audit` | Reports on how results were matched to cards |
| `audit-minutes-coverage.ts` | `minutes:audit` | Reports which past meetings have readable minutes |
| `audit-card-accuracy.ts` | `cards:audit` | Looks for inaccurate cards. Uses paid model requests unless `--no-judge` |
| `report-santa-barbara-interests.ts` | `interests:santa-barbara` | Totals the interest shown in Santa Barbara County decisions |
| `check-database.sh` | `db:check` | Tests the SQL. Only point it at a throwaway Postgres server |

## Repairs you can reuse

| Script | Command | What it does | Changes live data |
| --- | --- | --- | --- |
| `backfill-decision-outcomes.ts` | `outcomes:backfill` | Reads results again from saved minutes | Only with `--execute` |
| `backfill-decision-locations.ts` | `locations:backfill`, `locations:recheck` | Finds or rechecks map locations | Only with `--execute` |
| `backfill-meeting-datetimes.ts` | | Works out meeting times again from the saved text | Only with `--apply` |
| `attach-misfiled-minutes.ts` | | Attaches minutes filed under a later meeting to the meeting they record | Only with `--execute` |
| `repair-duplicate-summary-cards.ts` | `repair:duplicate-cards` | Merges duplicate cards | Only with `--execute` |
| `repair-card-statuses-from-outcomes.ts` | | Fixes statuses that contradict a recorded result. Needs `--plan=<file>` | Only with `--execute` |
| `reconcile-meetings.ts` | `reconcile:meetings` | Fixes old meeting statuses and removes empty duplicates | **Yes**, unless `--dry-run` |
| `migrate-jurisdiction-to-region.ts` | `migrate:jurisdiction` | Copies a place from its old database to its regional one | Only with `--execute` |

Before a repair, do the dry run, read what it would change, and compare a few rows with the official source.

## One-time repairs

Each of these was written for specific records. They are kept as a record of what was changed. **Do not run them again** without reading them first.

| Script | Records |
| --- | --- |
| `repair-101-gough-card-text.ts` | One San Francisco loan card |
| `repair-approved-and-referred-outcomes.ts` | Six Santa Barbara County results |
| `repair-audited-summary-outcomes.ts` | Two results from the October 2026 audit |
| `repair-continued-cards-marked-passed.ts` | 51 continued items shown as passed |
| `repair-duplicate-meetings.ts` | Listed Mountain View and Santa Clara County meetings |
| `repair-menlo-park-meeting-collision.ts` | Menlo Park meetings whose identities were mixed up |
| `repair-san-francisco-stale-outcomes.ts` | 43 reviewed San Francisco results |
| `backfill-menlo-park-times.ts` | Missing Menlo Park times. **Writes unless `--dry-run`** |
| `seed.ts` | Adds a sample announcement. **Writes at once**, and the site no longer shows announcements |

Several read their plan from `docs/audits/`, so leave those files where they are.

## Helpers

Other code runs these, so you rarely need to.

| Script | Used by |
| --- | --- |
| `copy-maplibre-worker.mjs` | `npm run dev` and `npm run build`, for the map |
| `escribe_fetch.py` | `lib/scraper/escribeDocumentFetch.ts` |
| `lompoc_fetch.py` | `lib/sources/lompoc.ts` |
