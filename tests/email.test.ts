import assert from "node:assert/strict";
import test from "node:test";
import { getPublicAppUrlForRequest } from "@/lib/email/config";
import { buildNewPostsDigestEmail, labelForEmailSelections, sendNewPostsDigestEmail } from "@/lib/email/newPosts";
import { sendEmail } from "@/lib/email/resend";
import {
  buildConfirmationEmail,
  confirmEmailSubscription,
  createOrRefreshSubscription,
  EmailSubscriptionInputError,
  EmailSubscriptionRateLimitError,
  filterSubscribersDueForDigest,
  type EmailSubscriberRow,
  type EmailSubscriberWithSubscriptions,
  type EmailSubscriptionRow,
  hashEmailToken,
  isSubscriptionDueForDigest,
  isValidSubscriberEmail,
  normalizeSubscriberEmail,
  normalizeSubscriptionJurisdictions,
  publicEmailJurisdictionOptions,
  requestEmailUnsubscribe,
  unsubscribeEmailSubscriber,
  unsubscribeUrl
} from "@/lib/email/subscriptions";
import type { DecisionOutcome, SummaryCardRow } from "@/lib/types";

function testOutcome(overrides: Partial<DecisionOutcome> = {}): DecisionOutcome {
  return {
    id: "outcome-1",
    summary_card_id: "card-1",
    meeting_id: "meeting-1",
    kind: "approved",
    headline: "Approved unanimously",
    summary: "The council approved the park maintenance contract.",
    decided_at: "2026-06-11T02:00:00.000Z",
    vote: "5–0",
    next_step: "Staff will execute the contract.",
    source_url: "https://city.example/minutes?item=4&result=approved",
    ...overrides
  };
}

function testCard(overrides: Partial<SummaryCardRow> = {}): SummaryCardRow {
  return {
    id: "card-1",
    meeting_id: "meeting-1",
    jurisdiction_name: "San Mateo",
    jurisdiction_slug: "san-mateo-city",
    platform: "primegov",
    agenda_item: "Item 4 - Approve park contract",
    what_is_happening: ["The council will consider a maintenance contract for Central Park."],
    why_it_matters: "The contract affects park upkeep.",
    who_it_affects: ["park users"],
    category_tags: ["Parks & Environment"],
    status: "Upcoming vote",
    comment_window_opens: "Not listed in the source document.",
    comment_window_closes: "Not listed in the source document.",
    how_to_act_attend: "Attend the meeting.",
    how_to_act_email: "Not listed in the source document.",
    how_to_act_submit_comment: "Not listed in the source document.",
    source_url: "https://city.example/source",
    confidence: "high",
    is_published: true,
    is_featured: false,
    admin_notes: null,
    created_at: "2026-06-01T00:00:00.000Z",
    updated_at: "2026-06-01T00:00:00.000Z",
    meetings: {
      id: "meeting-1",
      external_id: "external-meeting-1",
      jurisdiction_name: "San Mateo",
      jurisdiction_slug: "san-mateo-city",
      platform: "primegov",
      title: "City Council Meeting",
      meeting_type: "City Council",
      date_text: "June 10, 2026 7:00 PM",
      time_text: "7:00 PM",
      location: "City Hall",
      meeting_datetime: "2026-06-11T02:00:00.000Z",
      section: "Upcoming Meetings",
      status: "Upcoming",
      source_type: "Agenda",
      source_url: "https://city.example/agenda",
      row_text: "",
      has_html_agenda: true,
      has_pdf: false,
      llm_input_text: null,
      public_comments_input_text: null,
      source_hash: null,
      summarized_source_hash: null,
      cards_generated_at: null,
      extraction_notes: [],
      raw: null,
      scraped_at: null,
      created_at: "2026-06-01T00:00:00.000Z",
      updated_at: "2026-06-01T00:00:00.000Z"
    },
    ...overrides
  };
}

function testSubscription(overrides: Partial<EmailSubscriptionRow> = {}): EmailSubscriptionRow {
  return {
    id: "subscription-1",
    subscriber_id: "subscriber-1",
    jurisdiction_slug: "san-mateo-city",
    frequency: "weekly",
    last_digest_sent_at: "2026-07-01T00:00:00.000Z",
    created_at: "2026-07-01T00:00:00.000Z",
    updated_at: null,
    ...overrides
  };
}

test("builds a new posts digest with escaped card content and localized card links", () => {
  const email = buildNewPostsDigestEmail({
    cards: [
      testCard({
        agenda_item: "Item 4 - <Approve> park contract",
        what_is_happening: ["The council will consider a maintenance contract."]
      })
    ],
    appUrl: "https://simplecity.example",
    selectionLabel: "San Mateo"
  });

  assert.match(email.subject, /Weekly SimpleCity digest: 1 civic update/);
  assert.match(email.html, /&lt;Approve&gt;/);
  assert.doesNotMatch(email.html, /<Approve>/);
  assert.match(
    email.html,
    /https:\/\/simplecity\.example\/cards\/card-1\?lang=en/
  );
  assert.match(
    email.text,
    /https:\/\/simplecity\.example\/cards\/card-1\?lang=en/
  );
});

test("builds a bilingual digest when Spanish translations are attached", () => {
  const spanishCard = testCard({
    agenda_item: "Aprobar contrato de mantenimiento del parque",
    what_is_happening: [
      "El concejo considerará un contrato de mantenimiento para Central Park."
    ],
    category_tags: ["Parks & Environment"],
    meetings: {
      ...testCard().meetings!,
      title: "Reunión del Concejo Municipal",
      meeting_type: "Concejo Municipal"
    }
  });
  const email = buildNewPostsDigestEmail({
    cards: [
      {
        ...testCard(),
        translations: {
          es: spanishCard
        }
      }
    ],
    appUrl: "https://simplecity.example",
    selectionLabel: "San Mateo"
  });

  assert.match(email.subject, /Resumen semanal de SimpleCity/);
  assert.match(email.html, /En español/);
  assert.match(email.html, /Aprobar contrato de mantenimiento del parque/);
  assert.match(email.html, /Parques y medio ambiente/);
  assert.match(email.html, /Leer la tarjeta de SimpleCity/);
  assert.match(email.text, /El concejo considerará un contrato de mantenimiento/);
  assert.match(
    email.html,
    /https:\/\/simplecity\.example\/cards\/card-1\?lang=en/
  );
  assert.match(
    email.html,
    /https:\/\/simplecity\.example\/cards\/card-1\?lang=es/
  );
  assert.match(
    email.text,
    /https:\/\/simplecity\.example\/cards\/card-1\?lang=es/
  );
});

test("renders verified decision results in English and Spanish", () => {
  const englishOutcome = testOutcome();
  const spanishOutcome = testOutcome({
    headline: "Aprobado por unanimidad",
    summary: "El concejo aprobó el contrato de mantenimiento del parque.",
    next_step: "El personal ejecutará el contrato."
  });
  const spanishCard = testCard({
    agenda_item: "Aprobar contrato de mantenimiento del parque",
    outcome: spanishOutcome
  });
  const email = buildNewPostsDigestEmail({
    cards: [
      {
        ...testCard({ outcome: englishOutcome }),
        translations: { es: spanishCard }
      }
    ],
    appUrl: "https://simplecity.example"
  });

  assert.match(email.html, /Verified decision result/);
  assert.match(email.html, /Approved unanimously/);
  assert.match(email.html, /Vote:<\/strong> 5–0/);
  assert.match(email.html, /View official result/);
  assert.match(email.html, /item=4&amp;result=approved/);
  assert.match(email.text, /Verified decision result: Approved unanimously/);
  assert.match(email.text, /Vote: 5–0/);
  assert.match(email.html, /Resultado verificado de la decisión/);
  assert.match(email.html, /Aprobado por unanimidad/);
  assert.match(email.text, /Lo que sigue: El personal ejecutará el contrato/);
  assert.ok(email.html.indexOf("Approved unanimously") < email.html.indexOf("En español"));
  assert.ok(email.html.indexOf("En español") < email.html.indexOf("Aprobado por unanimidad"));
});

test("groups every English card before the Spanish section", () => {
  const email = buildNewPostsDigestEmail({
    cards: [
      {
        ...testCard({ id: "card-1", agenda_item: "English card one" }),
        translations: {
          es: testCard({ id: "card-1", agenda_item: "Tarjeta en español uno" })
        }
      },
      {
        ...testCard({ id: "card-2", agenda_item: "English card two" }),
        translations: {
          es: testCard({ id: "card-2", agenda_item: "Tarjeta en español dos" })
        }
      }
    ],
    appUrl: "https://simplecity.example",
    selectionLabel: "San Mateo"
  });

  for (const content of [email.html, email.text]) {
    const englishOne = content.indexOf("English card one");
    const englishTwo = content.indexOf("English card two");
    const spanishHeading = content.indexOf("En español");
    const spanishOne = content.indexOf("Tarjeta en español uno");
    const spanishTwo = content.indexOf("Tarjeta en español dos");

    assert.ok(englishOne >= 0);
    assert.ok(englishOne < englishTwo);
    assert.ok(englishTwo < spanishHeading);
    assert.ok(spanishHeading < spanishOne);
    assert.ok(spanishOne < spanishTwo);
  }
});

test("omits the Spanish section when no translated cards are available", () => {
  const email = buildNewPostsDigestEmail({
    cards: [testCard()],
    appUrl: "https://simplecity.example"
  });

  assert.doesNotMatch(email.html, />\s*En español\s*</);
  assert.doesNotMatch(email.text, /\nEn español\n/);
  assert.doesNotMatch(email.html, /Se publicaron nuevos resúmenes/);
});

test("digest unsubscribe footer only advertises unsubscribe", () => {
  const email = buildNewPostsDigestEmail({
    cards: [testCard()],
    appUrl: "https://simplecity.example",
    selectionLabel: "San Mateo",
    unsubscribeUrl: "https://simplecity.example/api/email/unsubscribe?token=unsubscribe-123"
  });

  assert.match(email.html, />Unsubscribe \/ Cancelar suscripción<\/a>/);
  assert.match(
    email.text,
    /Unsubscribe \/ Cancelar suscripción: https:\/\/simplecity\.example\/api\/email\/unsubscribe\?token=unsubscribe-123/
  );
  assert.doesNotMatch(email.html, /change preferences/i);
  assert.doesNotMatch(email.text, /change preferences/i);
});

test("labels digest subjects by updated areas only", () => {
  assert.equal(labelForEmailSelections(["san-mateo-city"]), "San Mateo");
  assert.equal(
    labelForEmailSelections(["san-mateo-city", "mountain-view"]),
    "2 SimpleCity areas"
  );
  assert.match(
    buildNewPostsDigestEmail({
      cards: [testCard()],
      appUrl: "https://simplecity.test",
      selectionLabel: labelForEmailSelections(["san-mateo-city", "mountain-view"])
    }).subject,
    /Weekly SimpleCity digest: 1 civic update for 2 SimpleCity areas/
  );
});

test("sends email through Resend", async (t) => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; init: RequestInit }> = [];

  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = (async (url, init) => {
    requests.push({ url: String(url), init: init || {} });
    return new Response(JSON.stringify({ id: "email-123" }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  }) as typeof fetch;

  const result = await sendEmail(
    {
      to: "resident@example.com",
      subject: "New SimpleCity posts",
      text: "Hello"
    },
    {
      apiKey: "test-resend-key",
      from: "SimpleCity <onboarding@resend.dev>",
      replyTo: null,
      appUrl: "http://localhost:3000"
    }
  );

  const body = JSON.parse(String(requests[0].init.body || "{}")) as {
    from?: string;
    to?: string[];
    subject?: string;
    text?: string;
  };
  const headers = requests[0].init.headers as Record<string, string>;

  assert.equal(result.id, "email-123");
  assert.equal(requests[0].url, "https://api.resend.com/emails");
  assert.equal(headers.Authorization, "Bearer test-resend-key");
  assert.equal(body.from, "SimpleCity <onboarding@resend.dev>");
  assert.deepEqual(body.to, ["resident@example.com"]);
  assert.equal(body.subject, "New SimpleCity posts");
  assert.equal(body.text, "Hello");
});

test("digest retries reuse their key, while a recovered area's different email gets a new key", async (t) => {
  const previous = { ...process.env };
  t.after(() => { process.env = previous; });
  process.env.RESEND_API_KEY = "test-key";
  process.env.RESEND_FROM_EMAIL = "SimpleCity <updates@example.com>";
  const requests: Array<{ key: string | null; body: string }> = [];
  const payloads = new Map<string, string>();
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const key = new Headers(init.headers).get("Idempotency-Key");
    assert.ok(key);
    const body = String(init.body);
    requests.push({ key, body });
    // Model the provider's conflict when a key is reused with changed content.
    if (payloads.has(key) && payloads.get(key) !== body) {
      return Response.json({ message: "different payload" }, { status: 409 });
    }
    payloads.set(key, body);
    return Response.json({ id: "message-1" });
  });
  const input = {
    to: "resident@example.com", cards: [testCard()], appUrl: "https://simplecity.app",
    selectionLabel: "Goleta", idempotencyKeyPrefix: "digest-subscriber-1-2026-12-25"
  };
  await sendNewPostsDigestEmail(input);
  await sendNewPostsDigestEmail(input);
  await sendNewPostsDigestEmail({ ...input, selectionLabel: "Recovered area",
    cards: [testCard({ id: "recovered-card", agenda_item: "Recovered area's decision" })] });
  assert.deepEqual(requests[0], requests[1]);
  assert.notEqual(requests[0].key, requests[2].key);
  // Same IDs can have revised summaries: the key follows the full request.
  await sendNewPostsDigestEmail({ ...input,
    cards: [testCard({ what_is_happening: ["An updated explanation"] })] });
  assert.notEqual(requests[0].key, requests[3].key);
});

test("requires Resend config before sending", async () => {
  await assert.rejects(
    () =>
      sendEmail(
        {
          to: "resident@example.com",
          subject: "New SimpleCity posts",
          text: "Hello"
        },
        {
          apiKey: "",
          from: "SimpleCity <onboarding@resend.dev>",
          replyTo: null,
          appUrl: "http://localhost:3000"
        }
      ),
    /Missing RESEND_API_KEY/
  );
});

test("normalizes subscription emails and concrete jurisdictions", () => {
  const jurisdictionOptions = publicEmailJurisdictionOptions();

  assert.equal(normalizeSubscriberEmail(" Resident@Example.COM "), "resident@example.com");
  assert.equal(isValidSubscriberEmail("resident@example.com"), true);
  assert.equal(isValidSubscriberEmail("not-an-email"), false);
  assert.deepEqual(
    normalizeSubscriptionJurisdictions([
      "san-mateo",
      "san-mateo-city",
      "all",
      "mountain-view"
    ]),
    ["san-mateo-city", "mountain-view"]
  );
  assert.equal(
    jurisdictionOptions.map((option) => String(option.value)).includes("all"),
    false
  );
  assert.equal(
    jurisdictionOptions.find((option) => option.value === "los-altos-hills")?.parentCountyValue,
    "santa-clara-county"
  );
  assert.equal(
    jurisdictionOptions.find((option) => option.value === "los-altos-school-district")
      ?.parentCountyValue,
    "santa-clara-county"
  );
  assert.equal(
    jurisdictionOptions.find((option) => option.value === "los-altos-school-district")?.kind,
    "school-district"
  );
  assert.equal(
    jurisdictionOptions.find((option) => option.value === "redwood-city")?.parentCountyValue,
    "san-mateo-county"
  );
  assert.equal(
    jurisdictionOptions.find((option) => option.value === "san-francisco")?.parentCountyValue,
    undefined
  );
  assert.equal(
    jurisdictionOptions.find((option) => option.value === "santa-barbara-county")
      ?.parentCountyValue,
    undefined
  );
  const santaBarbaraIndex = jurisdictionOptions.findIndex(
    (option) => option.value === "santa-barbara-county"
  );
  assert.equal(
    jurisdictionOptions[santaBarbaraIndex + 1]?.value,
    "santa-maria"
  );
  assert.equal(jurisdictionOptions.at(-1)?.value, "mvla-school-district");
  assert.equal(jurisdictionOptions.at(-1)?.kind, "school-district");
});

test("weekly digest subscriptions become due in the next calendar week", () => {
  const now = new Date("2026-07-08T00:00:00.000Z");

  assert.equal(
    isSubscriptionDueForDigest(
      testSubscription({ last_digest_sent_at: "2026-07-01T00:00:00.000Z" }),
      now
    ),
    true
  );
  assert.equal(
    isSubscriptionDueForDigest(
      testSubscription({ last_digest_sent_at: "2026-07-02T00:00:00.000Z" }),
      now
    ),
    true
  );
  assert.equal(
    isSubscriptionDueForDigest(
      testSubscription({ last_digest_sent_at: "2026-07-06T23:59:59.000Z" }),
      now
    ),
    false
  );
  assert.equal(
    isSubscriptionDueForDigest(
      testSubscription({
        frequency: "daily",
        last_digest_sent_at: "2026-07-07T00:00:00.000Z"
      }),
      now
    ),
    true
  );
  assert.equal(
    isSubscriptionDueForDigest(
      testSubscription({
        frequency: "daily",
        last_digest_sent_at: "2026-07-07T12:00:00.000Z"
      }),
      now
    ),
    false
  );
});

test("a delayed Monday send is due again at the next Monday workflow", () => {
  const nextMondayRun = new Date("2026-07-27T17:00:00.000Z");

  assert.equal(
    isSubscriptionDueForDigest(
      testSubscription({ last_digest_sent_at: "2026-07-20T22:56:22.569Z" }),
      nextMondayRun
    ),
    true
  );
  assert.equal(
    isSubscriptionDueForDigest(
      testSubscription({ last_digest_sent_at: "2026-07-27T00:00:00.000Z" }),
      nextMondayRun
    ),
    false
  );
});

test("filters digest subscribers down to due subscriptions", () => {
  const subscribers: EmailSubscriberWithSubscriptions[] = [
    {
      id: "subscriber-1",
      email: "resident@example.com",
      email_normalized: "resident@example.com",
      status: "active",
      pending_jurisdiction_slugs: [],
      confirmation_token_hash: null,
      unsubscribe_token: "unsubscribe-123",
      confirmation_sent_at: null,
      confirmed_at: "2026-07-01T00:00:00.000Z",
      unsubscribed_at: null,
      created_at: "2026-07-01T00:00:00.000Z",
      updated_at: null,
      email_subscriptions: [
        testSubscription({
          id: "subscription-due",
          last_digest_sent_at: "2026-07-01T00:00:00.000Z"
        }),
        testSubscription({
          id: "subscription-not-due",
          jurisdiction_slug: "mountain-view",
          last_digest_sent_at: "2026-07-06T00:00:00.000Z"
        })
      ]
    }
  ];

  const dueSubscribers = filterSubscribersDueForDigest(
    subscribers,
    new Date("2026-07-08T00:00:00.000Z")
  );

  assert.deepEqual(
    dueSubscribers.flatMap((subscriber) =>
      (subscriber.email_subscriptions || []).map((subscription) => subscription.id)
    ),
    ["subscription-due"]
  );
});

test("subscription input errors are safe for public responses", async () => {
  await assert.rejects(
    () =>
      createOrRefreshSubscription(
        {
          email: "not-an-email",
          jurisdictions: ["san-mateo-city"]
        },
        {} as never
      ),
    EmailSubscriptionInputError
  );

  await assert.rejects(
    () =>
      createOrRefreshSubscription(
        {
          email: "resident@example.com",
          jurisdictions: ["not-a-real-city"]
        },
        {} as never
      ),
    EmailSubscriptionInputError
  );
});

test("recent confirmation emails cannot be resent", async () => {
  const subscriber: EmailSubscriberRow = {
    id: "subscriber-1",
    email: "resident@example.com",
    email_normalized: "resident@example.com",
    status: "pending",
    pending_jurisdiction_slugs: ["san-mateo-city"],
    confirmation_token_hash: "existing-hash",
    unsubscribe_token: "unsubscribe-123",
    confirmation_sent_at: new Date().toISOString(),
    confirmed_at: null,
    unsubscribed_at: null,
    created_at: null,
    updated_at: null
  };
  const supabase = {
    from(table: string) {
      assert.equal(table, "email_subscribers");
      return {
        select() {
          return {
            eq(column: string, value: string) {
              assert.equal(column, "email_normalized");
              assert.equal(value, subscriber.email_normalized);
              return {
                maybeSingle: async () => ({ data: subscriber, error: null })
              };
            }
          };
        }
      };
    }
  };

  await assert.rejects(
    () =>
      createOrRefreshSubscription(
        {
          email: subscriber.email,
          jurisdictions: ["san-mateo-city"]
        },
        supabase as never
      ),
    (error: unknown) =>
      error instanceof EmailSubscriptionRateLimitError && error.retryAfterSeconds > 0
  );
});

test("builds stable email token hashes and unsubscribe URLs", () => {
  const hash = hashEmailToken("token-123");

  assert.equal(hash, hashEmailToken("token-123"));
  assert.notEqual(hash, "token-123");
  assert.equal(
    unsubscribeUrl("token-123", "https://simplecity.example/"),
    "https://simplecity.example/api/email/unsubscribe?token=token-123"
  );
});

test("builds a bilingual subscription confirmation email", () => {
  const email = buildConfirmationEmail({
    email: "resident+alerts@example.com",
    jurisdictions: ["santa-clara-county"],
    token: "token-123",
    baseUrl: "https://simplecity.example"
  });

  assert.match(email.subject, /Confirm your SimpleCity email updates/);
  assert.match(email.subject, /Confirma tus actualizaciones por correo electrónico de SimpleCity/);
  assert.match(email.html, /En español/);
  assert.match(email.html, /Condado de Santa Clara/);
  assert.match(email.html, /Confirmar actualizaciones por correo/);
  assert.match(email.text, /resúmenes semanales de SimpleCity para Condado de Santa Clara/);
  assert.ok(email.html.indexOf("Confirm your email updates") < email.html.indexOf("En español"));
  assert.ok(
    email.text.indexOf("Confirm your SimpleCity email updates") <
      email.text.indexOf("En español")
  );
  assert.equal(
    email.html.match(/https:\/\/simplecity\.example\/api\/email\/confirm\?token=token-123/g)
      ?.length,
    2
  );
});

test("confirmed subscription links are idempotent", async () => {
  const token = "token-123";
  const tokenHash = hashEmailToken(token);
  let subscriber: EmailSubscriberRow = {
    id: "subscriber-1",
    email: "resident@example.com",
    email_normalized: "resident@example.com",
    status: "pending",
    pending_jurisdiction_slugs: ["san-mateo-city"],
    confirmation_token_hash: tokenHash,
    unsubscribe_token: "unsubscribe-123",
    confirmation_sent_at: null,
    confirmed_at: null,
    unsubscribed_at: null,
    created_at: null,
    updated_at: null
  };
  const insertedSubscriptions: Array<{ jurisdiction_slug: string; frequency: string }> = [];
  const supabase = {
    from(table: string) {
      if (table === "email_subscribers") {
        return {
          select() {
            return {
              eq(column: string, value: string) {
                return {
                  maybeSingle: async () => ({
                    data:
                      column === "confirmation_token_hash" &&
                      subscriber.confirmation_token_hash === value
                        ? subscriber
                        : null,
                    error: null
                  })
                };
              }
            };
          },
          update(values: Partial<EmailSubscriberRow>) {
            return {
              eq() {
                return {
                  select() {
                    return {
                      single: async () => {
                        subscriber = { ...subscriber, ...values };
                        return { data: subscriber, error: null };
                      }
                    };
                  }
                };
              }
            };
          }
        };
      }

      return {
        // A brand-new subscriber has no existing areas.
        select() {
          return { eq: async () => ({ data: [], error: null }) };
        },
        delete() {
          return {
            eq: async () => ({ error: null })
          };
        },
        insert(rows: Array<{ jurisdiction_slug: string; frequency: string }>) {
          insertedSubscriptions.push(...rows);
          return Promise.resolve({ error: null });
        }
      };
    }
  };

  const firstResult = await confirmEmailSubscription(token, supabase as never);
  assert.equal(firstResult?.status, "active");
  assert.equal(firstResult?.confirmation_token_hash, tokenHash);
  assert.deepEqual(
    insertedSubscriptions.map((subscription) => ({
      jurisdiction_slug: subscription.jurisdiction_slug,
      frequency: subscription.frequency
    })),
    [{ jurisdiction_slug: "san-mateo-city", frequency: "weekly" }]
  );

  const secondResult = await confirmEmailSubscription(token, supabase as never);
  assert.equal(secondResult?.status, "active");
  assert.equal(insertedSubscriptions.length, 1);
});

test("unsubscribe token marks the subscriber unsubscribed", async () => {
  let subscriber: EmailSubscriberRow = {
    id: "subscriber-1",
    email: "resident@example.com",
    email_normalized: "resident@example.com",
    status: "active",
    pending_jurisdiction_slugs: [],
    confirmation_token_hash: null,
    unsubscribe_token: "unsubscribe-123",
    confirmation_sent_at: null,
    confirmed_at: "2026-07-04T18:00:00.000Z",
    unsubscribed_at: null,
    created_at: null,
    updated_at: null
  };
  const supabase = {
    from(table: string) {
      assert.equal(table, "email_subscribers");
      return {
        select() {
          return {
            eq(column: string, value: string) {
              assert.equal(column, "unsubscribe_token");
              return {
                maybeSingle: async () => ({
                  data: subscriber.unsubscribe_token === value ? subscriber : null,
                  error: null
                })
              };
            }
          };
        },
        update(values: Partial<EmailSubscriberRow>) {
          return {
            eq(column: string, value: string) {
              assert.equal(column, "id");
              assert.equal(value, subscriber.id);
              return {
                select() {
                  return {
                    single: async () => {
                      subscriber = { ...subscriber, ...values };
                      return { data: subscriber, error: null };
                    }
                  };
                }
              };
            }
          };
        }
      };
    }
  };

  const result = await unsubscribeEmailSubscriber(" unsubscribe-123 ", supabase as never);
  assert.equal(result?.status, "unsubscribed");
  assert.ok(result?.unsubscribed_at);

  const invalidResult = await unsubscribeEmailSubscriber("missing-token", supabase as never);
  assert.equal(invalidResult, null);
});

test("zero-area unsubscribe requests email the existing subscriber without exposing unknown addresses", async () => {
  const subscriber: EmailSubscriberRow = {
    id: "subscriber-1",
    email: "Resident@Example.com",
    email_normalized: "resident@example.com",
    status: "active",
    pending_jurisdiction_slugs: [],
    confirmation_token_hash: null,
    unsubscribe_token: "unsubscribe-123",
    confirmation_sent_at: null,
    confirmed_at: "2026-07-04T18:00:00.000Z",
    unsubscribed_at: null,
    created_at: null,
    updated_at: null
  };
  const sent: Array<{ to: string | string[]; subject: string; html?: string; text?: string }> = [];
  const supabase = {
    from(table: string) {
      assert.equal(table, "email_subscribers");
      return {
        select() {
          return {
            eq(column: string, value: string) {
              assert.equal(column, "email_normalized");
              return {
                maybeSingle: async () => ({
                  data: value === subscriber.email_normalized ? subscriber : null,
                  error: null
                })
              };
            }
          };
        }
      };
    }
  };
  const emailSender = async (input: (typeof sent)[number]) => {
    sent.push(input);
    return { id: "email-123" };
  };

  const existing = await requestEmailUnsubscribe(
    { email: " resident@example.com ", baseUrl: "https://simplecity.example" },
    supabase as never,
    emailSender
  );
  assert.equal(existing.requested, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, subscriber.email);
  assert.match(sent[0].subject, /unsubscribe/i);
  assert.match(
    sent[0].text || "",
    /https:\/\/simplecity\.example\/api\/email\/unsubscribe\?token=unsubscribe-123/
  );

  const unknown = await requestEmailUnsubscribe(
    { email: "unknown@example.com", baseUrl: "https://simplecity.example" },
    supabase as never,
    emailSender
  );
  assert.equal(unknown.requested, false);
  assert.equal(sent.length, 1);
});

test("uses forwarded public host when configured app URL is local", () => {
  const request = new Request("https://localhost:10000/api/email/confirm?token=test", {
    headers: {
      "x-forwarded-host": "simplecity.app",
      "x-forwarded-proto": "https"
    }
  });

  assert.equal(
    getPublicAppUrlForRequest(request, {
      apiKey: "test-key",
      from: "SimpleCity <updates@simplecity.app>",
      replyTo: null,
      appUrl: "http://localhost:3000"
    }),
    "https://simplecity.app"
  );
});

test("Spanish digest subjects use Spanish area labels", () => {
  assert.equal(labelForEmailSelections(["santa-clara-county"], "es"), "Condado de Santa Clara");
  assert.equal(labelForEmailSelections(["san-mateo-city", "mountain-view"], "es"), "2 áreas de SimpleCity");
  const { subject } = buildNewPostsDigestEmail({
    cards: [],
    appUrl: "https://simplecity.app",
    selectionLabel: "Santa Clara County",
    spanishSelectionLabel: "Condado de Santa Clara"
  });
  assert.match(subject, /para Condado de Santa Clara$/);
});

test("the digest that is sent uses the Spanish area label in its subject", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { key: process.env.RESEND_API_KEY, from: process.env.RESEND_FROM_EMAIL };
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalEnv.key === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalEnv.key;
    if (originalEnv.from === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = originalEnv.from;
  });
  process.env.RESEND_API_KEY = "test-key";
  process.env.RESEND_FROM_EMAIL = "SimpleCity <updates@example.com>";
  let subject = "";
  globalThis.fetch = (async (_url, init) => {
    subject = JSON.parse(String(init?.body)).subject;
    return Response.json({ id: "email-1" });
  }) as typeof fetch;

  await sendNewPostsDigestEmail({
    to: "resident@example.com",
    cards: [],
    appUrl: "https://simplecity.app",
    selectionLabel: "Santa Clara County",
    spanishSelectionLabel: "Condado de Santa Clara"
  });
  assert.match(subject, /para Condado de Santa Clara$/);
});
