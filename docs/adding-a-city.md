# Adding a city

This also applies to counties and school districts. Two past changes make good examples:

- `0099d88` added Carpinteria, Guadalupe and Solvang.
- `db691ef` added MVLA High School District, including school topics.

View one with `git show --stat 0099d88`.

## 1. Check the source

Find where the city officially publishes agendas and minutes, and which platform it uses.

| Platform | Reader | Example |
| --- | --- | --- |
| PrimeGov | `lib/scraper/primegov.ts` | San Mateo |
| Legistar | `lib/sources/legistar.ts` | Mountain View |
| eSCRIBE | `lib/sources/escribe.ts` | Foster City |
| CivicClerk | `lib/sources/civicclerk.ts` | Los Altos |
| IQM2 | `lib/sources/iqm2.ts` | Santa Clara County |
| Agenda Online | `lib/sources/agenda-online.ts` | Redwood City |
| Simbli | `lib/sources/simbli.ts` | Los Altos School District |
| ic-Board | `lib/sources/ic-board.ts` | MVLA High School District |
| The city's own site | One file per city | Menlo Park, Guadalupe |

Also check that the site allows automated reading, and that it works from GitHub's servers as well as your computer. Some sites block one but not the other. If a site refuses access, ask its operator for permission.

## 2. Add the place

In `lib/config/jurisdictions.ts`, add it to:

- `JurisdictionSlug` and `PublicJurisdictionSlug`
- `KNOWN_JURISDICTION_SLUGS`
- `PUBLIC_JURISDICTION_OPTIONS`, which controls the menus
- `getJurisdictions()`, with its platform, address and database region
- `requireValidJurisdictionSlug()`
- `SPANISH_JURISDICTION_LABELS`, only if the name has a word to translate, such as "County"

Then update `scripts/migrate-jurisdiction-to-region.ts`, which lists every place. `npx tsc --noEmit` reports it if you forget.

For a school district, set `kind: "school-district"` in the menu options so it uses school topics.

## 3. Connect the reader

For a known platform, the configuration may be enough. For a new one, write a reader in `lib/sources/` that returns a `ScrapePortalResult`, and call it from `lib/pipeline.ts`. Its `platform` value also goes in `CivicPlatform`.

If the agenda splits into the wrong items, add a step for that city as Solvang and Guadalupe do. Correct items matter most: each one becomes a card.

## 4. Add the database row

Add a migration that inserts the place into `jurisdictions`, and copy it into `supabase/bootstrap_full.sql`. `supabase/migrations/20261111010000_add_more_santa_barbara_cities.sql` is a short example. Apply it to the live regional database before the first run that saves data.

## 5. Add commands and tests

- Add `pipeline:<slug>` to `package.json`. Include `PLAYWRIGHT_BROWSERS_PATH=0` if the reader uses a browser.
- Save a short extract of a real agenda and real minutes in `tests/fixtures/`, and test that items, dates and results are read correctly.
- Update `tests/jurisdictions.test.ts` if the menu order changes.

## 6. Try it without saving

```sh
npm run pipeline:<slug> -- --no-persist --no-summarize --limit=3
```

Compare `scraped-primegov/<slug>/pipeline-result.json` with the official agendas. Check the dates, times, item numbers and titles. Then drop `--no-summarize` to read some real summaries. That uses paid model requests but still saves nothing.

## 7. Schedule it

Add the place to a workflow in `.github/workflows/`. For a Santa Barbara city, add its slug to the list in `santa-barbara-cities-pipeline.yml`, and to the Playwright list there if its reader uses a browser. Elsewhere, copy the job for a similar place.

- Give the job its own `concurrency` group and a time that does not clash with others.
- Pin it to `ubuntu-24.04` if it uses a browser.
- Keep `--require-results-coverage` so missing data fails the job.

Run it once by hand from the Actions tab, then check the new cards on the site in both languages.
