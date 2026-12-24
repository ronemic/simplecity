import assert from "node:assert/strict";
import test from "node:test";
import { generateSummaryForMeeting } from "@/lib/llm/groq";
import { runWithLlmProcessBudget } from "@/lib/llm/provider";
import type { LlmReadyMeeting } from "@/lib/types";

test("items with the same title keep their own cards across summary batches", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalEnv = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => /^(?:GROQ|OPENROUTER)_/.test(name))
  );
  t.after(() => {
    globalThis.fetch = originalFetch;
    delete process.env.OPENROUTER_API_KEY;
    Object.assign(process.env, originalEnv);
  });
  for (const name of Object.keys(originalEnv)) delete process.env[name];
  process.env.OPENROUTER_API_KEY = "test-key";

  const source = "https://city.example/agenda.pdf";
  // Six items make two batches, whose cards are then combined.
  const items = ["Alvarez", "Bishop", "Carter", "Dunn", "Egan", "Foster"].map((name, index) => ({
    externalId: `item-${index + 1}`,
    fileNumber: null,
    agendaNumber: `3.${index + 1}`,
    itemType: "Closed Session",
    title: "Conference with Legal Counsel - Existing Litigation",
    action: null,
    result: null,
    sourceUrl: source,
    rowText: `3.${index + 1} Conference with Legal Counsel - Existing Litigation. Name of case: ${name} v. City. The council will confer with its attorney about this pending lawsuit.`
  }));
  const meeting = {
    id: "meeting-1", title: "City Council", dateText: "January 12, 2027", timeText: "6:00 PM",
    meetingType: "City Council", status: "Upcoming", section: "Upcoming Meetings", rowText: "",
    sourceType: "Agenda", sourceUrl: source, hasHtmlAgenda: false, hasPdf: true, documents: [],
    extractionNotes: [], publicCommentsInputText: null, items,
    llmInputText: items.map((item) => item.rowText).join("\n").repeat(2)
  } as unknown as LlmReadyMeeting;

  globalThis.fetch = (async (_url, init) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    const prompt = messages.map((message) => message.content).join("\n");
    const topicCards = [...prompt.matchAll(/^CARD (\d+)/gm)];
    const reply = topicCards.length > 0
      ? { cards: topicCards.map((match) => ({
          cardIndex: Number(match[1]), categoryTags: ["City Services"], status: "Under discussion"
        })) }
      : {
          meetingSummary: { title: "x", date: "x", status: "x", oneSentenceSummary: "x" },
          cards: items.filter((item) => prompt.includes(item.rowText)).map((item) => ({
            sourceItemId: item.externalId,
            agendaItem: item.title,
            whatIsHappening: [`The council will confer with its attorney about ${item.rowText.match(/case: (\w+)/)![1]} v. City.`],
            whyItMatters: "The council will discuss a pending lawsuit.",
            whoItAffects: ["Residents"],
            categoryTags: ["City Services"],
            status: "Under discussion",
            commentWindow: {},
            howToAct: {},
            source,
            confidence: "high"
          }))
        };
    return Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }], usage: { total_tokens: 1000 } });
  }) as typeof fetch;

  const result = await runWithLlmProcessBudget(
    () => generateSummaryForMeeting(meeting),
    { requests: 20, tokens: 1_000_000 }
  );
  assert.deepEqual(
    result.summary.cards.map((card) => card.sourceItemId),
    items.map((item) => item.externalId)
  );
});
