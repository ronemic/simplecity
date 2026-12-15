# MVLA High School District

MVLA is a separate school district (`mvla-school-district`) in the Santa Clara
regional database. It uses the school topic taxonomy, including in filters,
map requests, prompts, topic validation, subscriptions, and the admin editor.

## Official sources

- Published agendas and supporting PDFs: https://mvlapub.ic-board.com/
- Approved minutes: https://mvla.net/board-meeting-agendas-recordings-an

The ic-Board adapter reads the published meeting list and the detailed print
view for each meeting. The print view preserves the complete item inventory,
recommendations, funding descriptions, and item attachment associations without
opening a separate page for every item. Fiscal-year selections cover date windows
that cross July. Official meeting IDs remain stable as agendas change.
An agenda item marked “Action” is not treated as a recorded vote.

## Run and verify

From a network that can access the official portal:

```sh
npm run pipeline:mvla-school-district -- --months-back=3 --max-runtime-minutes=45 --require-results-coverage
```

To verify ingestion without writing data or calling summary providers:

```sh
npm run pipeline:mvla-school-district -- --no-persist --no-summarize --months-back=3 --limit=4 --require-results-coverage
```

The integration uses the existing Santa Clara regional Supabase credentials and
summary provider settings. New databases should apply
`supabase/migrations/20261214000000_add_mvla_school_district.sql`.

## GitHub source access

Live checks on December 14, 2026 succeeded locally: four meetings, 176 agenda
items, and 129 downloaded documents, including approved minutes. The initial
December 14 meeting was ingested with 44 detailed, source-checked summary cards.

The portal returned HTTP 403 from tested GitHub-hosted Ubuntu and Intel macOS
runners, including native HTTP and browser TLS clients. The workflow is therefore
manual; no daily schedule is enabled. These access denials remain failures.

The portal administrator must permit the intended automated reader, for example
by allowing an approved runner's stable outbound IP or providing supported public
API access. The required reads are the public meeting list, agenda and detailed
print pages, fiscal-year form submissions, and linked public PDF attachments.
No private board material or account access is needed.

Before enabling a morning schedule, run the ingestion verification above on the
approved GitHub runner and verify complete item and document coverage. Keep the
runtime limit, OCR setup, and `--require-results-coverage` gate enabled.
