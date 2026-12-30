# SimpleCity

SimpleCity turns local government agendas and minutes into short, plain-language cards in English and Spanish. Each card says what is being decided, why it matters, how to take part, and later what was decided, with links to the official source.

The live site is [simplecity.app](https://simplecity.app). It covers 21 cities, counties and school districts in the Bay Area and Santa Barbara County.

## How it works

1. Scheduled GitHub Actions read each government's website and download agendas and minutes.
2. The pipeline splits each agenda into items and asks a language model to summarize them. The answers are checked against the official text.
3. Cards, results and translations are saved in one of five Supabase databases.
4. The Next.js site reads those databases. A weekly job emails subscribers.

[docs/architecture.md](docs/architecture.md) explains each step and where its code lives.

## Set up

You need Node 22 (see `.nvmrc`).

```sh
npm ci
npm run playwright:install
cp .env.example .env.local
npm run dev
```

Open http://localhost:3000. The site starts with no keys filled in, but shows no meetings or decisions. To see data, ask a maintainer for database keys and fill in all three values for that database in `.env.local`. The comments in `.env.example` say what each setting is for.

**The keys are for live databases.** There is no separate test database, so any script that writes will change the public site. Read [scripts/README.md](scripts/README.md) before running one.

Two features need extra tools:

- **Scanned PDFs:** Ghostscript and Tesseract (`gs` and `tesseract`). Without them, scanned minutes are skipped.
- **Lompoc and Santa Maria:** Python with `curl_cffi`. `.github/workflows/santa-barbara-cities-pipeline.yml` shows the version and setup.

The map does not load on localhost if the MapTiler key is restricted to the live domain. Use a separate key for local work.

## Check your changes

```sh
npm run lint
npx tsc --noEmit
npm test
npm run build
```

To run one test file:

```sh
SCRAPER_SITE_DELAY_MS=0 node --import tsx/esm --test tests/legistarLayoutMarkers.test.ts
```

CI runs lint, tests and the build on every pull request. It also builds an empty Postgres database from `supabase/` and checks it with `npm run db:check`. That command creates roles and replaces databases, so only point it at a throwaway Postgres server.

If tests fail on code you did not touch, run `npm ci` first. An outdated `node_modules` is a common cause.

## Try the pipeline safely

This reads a few meetings from one source without saving anything or calling a language model:

```sh
npm run pipeline:san-mateo-city -- --no-persist --no-summarize --limit=3
```

Without `--no-persist`, the same command writes to the live database. Results are also saved under `scraped-primegov/`, which git ignores and which can grow to several gigabytes.

## Where things are

| Folder | What is in it |
| --- | --- |
| `app/` | Pages and API routes |
| `components/` | React components |
| `lib/config/jurisdictions.ts` | Every place SimpleCity covers, and which database holds it |
| `lib/pipeline.ts` | The main pipeline, from scraping to saved cards |
| `lib/sources/` | One reader per government website or meeting platform |
| `lib/scraper/` | Shared downloading, PDF text, OCR and agenda parsing |
| `lib/llm/` | Prompts, model requests, fact checks and translation |
| `lib/outcomes/` | Reads decisions and votes from minutes |
| `lib/db/` | Database reads and writes |
| `lib/email/` | Subscriptions and weekly digests |
| `lib/elections/` | Hand-written ballot measure summaries |
| `scripts/` | Command-line tools: [guide](scripts/README.md) |
| `supabase/` | Migrations, setup SQL for new databases, and database checks |
| `tests/` | Tests, with real agenda and minutes extracts in `tests/fixtures/` |
| `docs/` | [Guides and past audits](docs/README.md) |

## Before you change something

- **Next.js:** this version differs from older ones. Read the matching guide in `node_modules/next/dist/docs/` first, as `AGENTS.md` says.
- **Moving or renaming files:** many tests read source files, workflows and SQL by path and check their text. Run the whole test suite afterward.
- **Prompts, parsers and validators:** a small change can cause many existing cards to be rewritten, which costs money and can undo good text. Compare old and new output on saved documents before merging.
- **Database changes:** see [Database changes](docs/architecture.md#database-changes).
- **New places:** follow [docs/adding-a-city.md](docs/adding-a-city.md).
