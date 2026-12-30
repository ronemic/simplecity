import { jsonrepair } from "jsonrepair";
import { z } from "zod";
import {
  fetchLlmResponse,
  getConfiguredLlmProviders,
  getLlmProvidersForInput,
  LLM_OPTIONAL_REQUEST_TIMEOUT_MS,
  providerCompletionTokenLimit,
  providerSpecificRequestFields,
  type LlmProvider
} from "@/lib/llm/provider";
import type { DecisionOutcomeCanonicalStatus } from "@/lib/outcomes/extractDecisionOutcome";

export type DecisionOutcomeExplanationInput = {
  id: string;
  title: string;
  canonicalStatus: DecisionOutcomeCanonicalStatus;
  canonicalHeadline: string;
  fallbackSummary: string;
  fallbackNextStep: string | null;
  sourceContext: string;
};

export type DecisionOutcomeExplanation = {
  summary: string;
  nextStep: string | null;
};

type ExplanationProvider = LlmProvider;

const lastRequestAtByProvider = new Map<string, number>();

const ExplanationResponseSchema = z.object({
  outcomes: z.array(
    z.object({
      id: z.string().min(1),
      canonicalHeadline: z.string().min(1),
      summary: z.string().min(20).max(700),
      nextStep: z.string().min(5).max(350).nullable().optional()
    })
  )
});

export const DECISION_OUTCOME_EXPLANATION_SYSTEM_PROMPT = `You write concise, source-grounded civic decision explanations.

The supplied canonical status and headline are authoritative and must never be changed or reinterpreted. In particular, a Legistar PassedFlag only says that the recorded procedural action succeeded. A recommendation that passed is not final approval of the underlying proposal.

For each input, return exactly one JSON object in outcomes with:
- id: copied exactly
- canonicalHeadline: copied exactly
- summary: one or two clear, direct sentences explaining what the body actually did and whether the action was final
- nextStep: a short source-supported next step, or null

Rewrite the official context instead of quoting it. Lead with the substantive decision in clear, direct language.
- Remove document boilerplate such as meeting titles, headers, footers, page numbers, and labels like "ACTION:".
- Rewrite procedural phrases such as "Motion and second (Name/Name), to ..." as a direct statement of what the body voted to do. Omit mover and seconder names unless they are necessary to understand the outcome.
- Repair obvious OCR word splits, but do not otherwise alter names or factual details.
- When a motion to recommend something passed, say that the body voted to recommend it; do not imply that the underlying proposal received final approval.
- When the canonical headline is "Tabled", say only that the body tabled the item. Do not say that it was postponed, will return, or was not final.
- Use a direct verb consistent with the canonical headline. For a passed motion, explicitly say that the body passed the motion or voted to take the stated action.

Use only facts present in the official context. Do not invent vote counts, dates, people, money, destinations, implementation details, or legal effect. Do not call an item approved, adopted, enacted, or finally passed unless its canonical status is approved. Return JSON only.`;

const OUTCOME_BOILERPLATE_PATTERN =
  /(?:\bpage\s+\d+\s+of\s+\d+\b|\b(?:action|result|decision)\s*:)/i;

function configuredProviders() {
  return getConfiguredLlmProviders();
}

function rotatedProviders(inputs: DecisionOutcomeExplanationInput[]) {
  return getLlmProvidersForInput([
    DECISION_OUTCOME_EXPLANATION_SYSTEM_PROMPT,
    promptForInputs(inputs)
  ].join("\n"), GROQ_OUTCOME_MAX_COMPLETION_TOKENS);
}

const GROQ_OUTCOME_MAX_COMPLETION_TOKENS = 2_000;

export function hasDecisionOutcomeExplanationProvider() {
  return configuredProviders().length > 0;
}

function numericClaims(value: string) {
  return (value.match(/\$?\d[\d,]*(?:\.\d+)?%?/g) || []).map((token) => {
    const unit = token.startsWith("$") ? "currency" : token.endsWith("%") ? "percent" : "plain";
    const number = token.replace(/[$,%]/g, "").replace(/^0+(?=\d)/, "");
    return `${unit}:${number}`;
  });
}

function hasOnlyGroundedNumbers(value: string, source: string) {
  const allowed = new Set(numericClaims(source));
  return numericClaims(value).every((claim) => allowed.has(claim));
}

function preservesCanonicalMeaning(
  input: DecisionOutcomeExplanationInput,
  explanation: DecisionOutcomeExplanation
) {
  const text = `${explanation.summary} ${explanation.nextStep || ""}`.toLowerCase();
  const claimsFinalApproval =
    /\b(?:approved|adopted|enacted|finally passed|received final approval)\b/.test(text) ||
    ((input.canonicalStatus === "withdrawn" ||
      input.canonicalStatus === "rescinded" ||
      input.canonicalStatus === "reconsidered") &&
      /\b(?:passed|carried)\b/.test(text));

  if (input.canonicalStatus !== "approved" && claimsFinalApproval) return false;
  if (input.canonicalStatus === "recommended") {
    const recommendationFailed = /\b(?:fail(?:ed)?|denied|rejected|defeated)\b/i.test(
      input.canonicalHeadline
    );
    return recommendationFailed
      ? /\brecommend/.test(text) && /\b(?:fail(?:ed)?|denied|rejected|defeated|did not advance)\b/.test(text)
      : /\brecommend/.test(text) && /\b(?:board|next legislative|further action|not final)\b/.test(text);
  }
  if (input.canonicalStatus === "heard_and_filed") {
    return /\bheard\b/.test(text) && /\bfiled\b/.test(text);
  }
  if (input.canonicalStatus === "committee_action") {
    return /\bcommittee\b/.test(text) && /\b(?:board|further action|not final)\b/.test(text);
  }
  if (input.canonicalHeadline === "Amended in committee") {
    return /\bamend/.test(text) && /\bcommittee\b/.test(text);
  }
  if (input.canonicalStatus === "approved") return /\b(?:approved|adopted|passed|carried|authorized)\b/.test(text);
  if (input.canonicalStatus === "amended") return /\bamend/.test(text);
  // San Francisco tables an item to end it, so "tabled" does not promise more action.
  if (input.canonicalHeadline === "Tabled") {
    return /\btabled\b/.test(text) && !/\b(?:postpon\w*|will return|not (?:a )?final)\b/.test(text);
  }
  if (input.canonicalStatus === "continued") return /\b(?:continued|postponed|tabled|deferred|returns?)\b/.test(text);
  if (input.canonicalStatus === "rejected") return /\b(?:rejected|denied|failed|defeated)\b/.test(text);
  if (input.canonicalStatus === "no_action") return /\bno action\b/.test(text);
  if (input.canonicalStatus === "withdrawn") return /\bwithdr(?:aw|ew)/.test(text);
  if (input.canonicalStatus === "rescinded") return /\brescind/.test(text);
  if (input.canonicalStatus === "reconsidered") return /\breconsider/.test(text);
  if (input.canonicalStatus === "direction") return /\bdirect/.test(text);
  return true;
}

export function validateDecisionOutcomeExplanation(
  input: DecisionOutcomeExplanationInput,
  candidate: {
    canonicalHeadline: string;
    summary: string;
    nextStep?: string | null;
  }
): DecisionOutcomeExplanation | null {
  if (candidate.canonicalHeadline !== input.canonicalHeadline) return null;
  const explanation = {
    summary: candidate.summary.trim(),
    nextStep: candidate.nextStep?.trim() || input.fallbackNextStep
  };
  if (OUTCOME_BOILERPLATE_PATTERN.test(explanation.summary)) return null;
  const groundingSource = [
    input.title,
    input.canonicalHeadline,
    input.fallbackSummary,
    input.fallbackNextStep,
    input.sourceContext
  ].filter(Boolean).join("\n");
  if (!hasOnlyGroundedNumbers(`${explanation.summary} ${explanation.nextStep || ""}`, groundingSource)) {
    return null;
  }
  return preservesCanonicalMeaning(input, explanation) ? explanation : null;
}

function promptForInputs(inputs: DecisionOutcomeExplanationInput[]) {
  return JSON.stringify({
    outcomes: inputs.map((input) => ({
      id: input.id,
      title: input.title,
      canonicalStatus: input.canonicalHeadline === "Tabled" ? "tabled" : input.canonicalStatus,
      canonicalHeadline: input.canonicalHeadline,
      fallbackNextStep: input.fallbackNextStep,
      officialContext: input.sourceContext.slice(0, 3000)
    }))
  });
}

async function requestExplanations(
  provider: ExplanationProvider,
  inputs: DecisionOutcomeExplanationInput[],
  options: { log?: (message: string) => void }
) {
  const minimumInterval = Number(process.env.DECISION_EXPLANATION_MIN_REQUEST_INTERVAL_MS || 0);
  const lastRequestAt = lastRequestAtByProvider.get(provider.label) || 0;
  const waitMs = Number.isFinite(minimumInterval)
    ? Math.max(0, lastRequestAt + Math.max(0, minimumInterval) - Date.now())
    : 0;
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  lastRequestAtByProvider.set(provider.label, Date.now());

  const { response, text } = await fetchLlmResponse(provider.baseUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${provider.apiKey}`,
      "Content-Type": "application/json",
      ...(provider.headers || {})
    },
    body: JSON.stringify({
      model: provider.model,
      ...providerSpecificRequestFields(provider),
      messages: [
        { role: "system", content: DECISION_OUTCOME_EXPLANATION_SYSTEM_PROMPT },
        { role: "user", content: promptForInputs(inputs) }
      ],
      temperature: 0,
      max_tokens: providerCompletionTokenLimit(
        provider,
        GROQ_OUTCOME_MAX_COMPLETION_TOKENS
      ),
      response_format: { type: "json_object" }
    })
  }, LLM_OPTIONAL_REQUEST_TIMEOUT_MS, {
    label: `${provider.label} decision explanation request for ${inputs.length} outcome(s)`,
    provider: provider.name,
    providerApiKey: provider.apiKey,
    log: options.log
  });

  if (!response.ok) {
    throw new Error(`${provider.label} decision explanation failed with ${response.status}: ${text.slice(0, 300)}`);
  }
  const raw = JSON.parse(text) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = raw.choices?.[0]?.message?.content;
  if (!content) throw new Error(`${provider.label} returned no decision explanation content.`);
  return ExplanationResponseSchema.parse(JSON.parse(jsonrepair(content)));
}

export async function generateDecisionOutcomeExplanations(
  inputs: DecisionOutcomeExplanationInput[],
  options: { log?: (message: string) => void } = {}
) {
  if (inputs.length === 0) return new Map<string, DecisionOutcomeExplanation>();
  const providers = rotatedProviders(inputs);
  if (providers.length === 0) throw new Error("No LLM provider is configured for decision explanations.");

  let lastError: unknown;
  const validated = new Map<string, DecisionOutcomeExplanation>();
  let pending = inputs;
  for (const provider of providers) {
    try {
      options.log?.(`Writing ${pending.length} grounded decision explanation(s) with ${provider.label}.`);
      const response = await requestExplanations(provider, pending, options);
      const candidates = new Map(response.outcomes.map((outcome) => [outcome.id, outcome]));
      for (const input of pending) {
        const candidate = candidates.get(input.id);
        if (!candidate) continue;
        const explanation = validateDecisionOutcomeExplanation(input, candidate);
        if (explanation) validated.set(input.id, explanation);
      }
      options.log?.(`Accepted ${validated.size} of ${inputs.length} grounded decision explanation(s).`);
      pending = inputs.filter((input) => !validated.has(input.id));
      if (pending.length === 0) return validated;
      lastError = new Error(`${provider.label} did not produce valid explanations for ${pending.length} outcome(s).`);
    } catch (error) {
      lastError = error;
      options.log?.(`${provider.label} decision explanation failed; trying the next provider.`);
    }
  }
  if (validated.size > 0) return validated;
  throw lastError instanceof Error ? lastError : new Error("Decision explanation generation failed.");
}
