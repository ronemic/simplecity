# Documentation

## Guides

- [Architecture](architecture.md): the pipeline, databases, schedules and website
- [Adding a city](adding-a-city.md): checklist for covering a new place
- [Scripts](../scripts/README.md): what each command-line tool does and whether it changes live data
- [MVLA High School District](mvla-school-district.md): sources, checks and why it has no daily schedule

## Past audits

These describe the site and code on the date shown. Numbers and open problems may have changed since, so check the current code before relying on them.

| Date | Report |
| --- | --- |
| 2026-09-07 | [Why unchanged agendas were summarized again](audits/2026-09-07-source-regeneration.md) |
| 2026-09-10 | [Page speed in production](audits/2026-09-10-production-latency.md) |
| 2026-10-02 | [Accuracy of summaries, scrapers and parsers](audits/2026-10-02-summary-scraper-parser-accuracy.md) |
| 2026-10-02 | [Fixes to reading results from minutes](audits/2026-10-02-minutes-outcome-fixes.md) |
| 2026-10-05 | [Matching official results to cards](audits/2026-10-05-decision-results-matching.md) |
| 2026-10-05 | [Spanish translation](audits/2026-10-05-spanish-translation-audit.md) |
| 2026-10-05 | [Summary accuracy](audits/2026-10-05-summary-accuracy-audit.md) |
| 2026-10-06 | [Summary accuracy fixes](audits/2026-10-06-summary-accuracy-fixes.md) |
| 2026-12-22 | [San Francisco results the parser no longer produces](audits/2026-12-22-san-francisco-stale-outcomes.md) |

The JSON files beside the reports hold their evidence or reviewed repair plans. **Do not move or edit them:** some repair scripts and `tests/reviewedOutcomeRepair.test.ts` read them by path.
