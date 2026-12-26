import { isSourceAvailabilityMessage } from "@/lib/scraper/documentUsability";
import { summaryClaimIssue } from "@/lib/llm/summaryClaims";
import { z } from "zod";
import { jsonrepair } from "jsonrepair";
import { ALL_CATEGORIES } from "@/lib/constants";
import { CARD_STATUSES } from "@/lib/cardStatus";
import type { LlmReadyMeeting, MeetingStatus, SimpleCityCardTranslation, SimpleCitySummary } from "@/lib/types";
import { untranslatedEnglishCardFields } from "@/lib/i18n/untranslatedEnglish";
import { getCommentDeadlineInfo } from "@/lib/utils/commentDeadline";
import { areLikelySameAgendaItem, canonicalAgendaNumber } from "@/lib/utils/agendaItemIdentity";
import { resolveCardSourceItemId } from "@/lib/utils/cardSourceIdentity";
import { uniqueSourceItemIds } from "@/lib/utils/sourceItemIdentity";
import { extractMeetingWideParticipationContext } from "@/lib/scraper/agendaItemContext";
import { civicCalendarDay, parseMeetingDate } from "@/lib/utils/date";
import {
  ACTED_ON_CARD_STATUSES,
  correctedCardStatus,
  officialItemStatusSignal,
  PENDING_CARD_STATUSES
} from "@/lib/utils/officialItemStatus";

const allowedCategories = new Set<string>(ALL_CATEGORIES);
const allowedStatuses = new Set<string>(CARD_STATUSES);
const confidenceRank = {
  low: 0,
  medium: 1,
  high: 2
} as const;
const MISSING_SOURCE_VALUE = "Not listed in the source document.";
const MISSING_SOURCE_VALUE_ES = "No indicado en el documento fuente.";
const NUMERIC_UNIT_SOURCE =
  "(?:(?:rentable|gross|net|usable|linear)\\s+)?(?:sq\\.?\\s*ft\\.?|square\\s+(?:feet|foot)|sq\\.?\\s*mi\\.?|square\\s+miles?|feet|foot|ft\\.?|miles?|mi\\.?|acres?|ac\\.?|homes?|units?|properties|parcels?|lots?|people|persons?|residents?|jobs?|trees?|spaces?|stalls?|vehicles?|lanes?|bedrooms?|seats?|gallons?|years?|months?|weeks?|days?|hours?|minutes?)";
const GROUNDABLE_NUMERIC_VALUE_PATTERN = new RegExp(
  `\\$?\\s*\\d[\\d,]*(?:\\.\\d+)?(?:\\s*(?:million|billion|thousand|bn|k)(?![a-z]))?(?:\\s*(?:%|percent)|\\s+${NUMERIC_UNIT_SOURCE}(?![a-z]))?`,
  "gi"
);
const GROUNDABLE_VALUE_PATTERNS = [
  /https?:\/\/[^\s)"']+/gi,
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
  /\b(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]\d{4}\b/g,
  /\b\d{1,4}:\d{2}-[A-Z]{1,6}-\d{3,}(?:-[A-Z]+)?\b/gi,
  /\b\d{1,6}\s+(?:[A-Z0-9][A-Za-z0-9.'-]*\s+){1,6}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Way|Court|Ct|Place|Pl)\b/g,
  /\$\s?\d[\d,]*(?:\.\d+)?(?:\s*(?:million|billion|thousand|m|bn|k)(?![a-z]))?/gi,
  /\b\d+(?:\.\d+)?\s?%/gi,
  /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2},?\s+\d{4}\b/gi,
  /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g,
  /\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\b/gi,
  /\b(?:agenda\s+item|item|resolution|ordinance)\s+(?:no\.?\s*)?[A-Z]?\d[\w.-]*/gi,
  GROUNDABLE_NUMERIC_VALUE_PATTERN
];
const NUMERIC_VALUE_PATTERN = new RegExp(
  `\\$?\\s*\\d[\\d,]*(?:\\.\\d+)?(?:\\s*(?:million|billion|thousand|m|bn|k)(?![a-z]))?(?:\\s*(?:%|percent)|\\s+${NUMERIC_UNIT_SOURCE}(?![a-z]))?`,
  "gi"
);
const DATE_VALUE_PATTERN =
  /\b(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{4})\b/gi;
const STREET_ADDRESS_VALUE_PATTERN =
  /^\d{1,6}\s+(?:[A-Z0-9][A-Za-z0-9.'-]*\s+){1,6}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Way|Court|Ct|Place|Pl)$/i;
const NUMERIC_SCALE: Record<string, number> = {
  thousand: 1_000,
  k: 1_000,
  million: 1_000_000,
  m: 1_000_000,
  billion: 1_000_000_000,
  bn: 1_000_000_000
};
const REPEATED_PUNCTUATION_PATTERN = /([^\p{L}\p{N}\s])(?:\s*\1){5,}/u;

/**
 * The summary prompt asks for the English cards and their Spanish translations in
 * one response, so a model can bleed translated text back into the English card —
 * usually the participation boilerplate. Those fields are stored as the canonical
 * English record, and the public English page never consults the translation
 * tables, so the leak surfaces as Spanish on an English card.
 *
 * Detection compares Spanish and English function words, counting only tokens that
 * appear lowercase so capitalized Spanish place and street names common in
 * California civic text ("De La Guerra Plaza", "Los Alamos") do not register.
 */
const SPANISH_FUNCTION_WORDS = new Set([
  "al", "antes", "cada", "como", "con", "cuando", "de", "del", "desde", "donde",
  "el", "esa", "ese", "esta", "estas", "este", "estos", "hasta", "hay", "la",
  "las", "los", "mas", "para", "pero", "por", "puede", "pueden", "que", "se",
  "segun", "sin", "sobre", "solo", "su", "sus", "tambien", "una", "unas", "unos",
  "y"
]);
const ENGLISH_FUNCTION_WORDS = new Set([
  "a", "about", "after", "all", "also", "an", "and", "any", "are", "as", "at",
  "be", "been", "before", "both", "but", "by", "can", "during", "each", "for",
  "from", "had", "has", "have", "how", "if", "in", "into", "is", "it", "its",
  "may", "must", "not", "of", "on", "or", "over", "per", "should", "than",
  "that", "the", "their", "then", "there", "these", "this", "those", "through",
  "to", "under", "was", "were", "when", "where", "which", "will", "with",
  "would", "you", "your"
]);

function lowercaseWordTokens(value: string) {
  return (value.match(/[A-Za-zÀ-ÿ]+/g) || []).filter((token) => /^[a-zà-ÿ]/.test(token));
}

function stripAccents(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

function isLikelySpanishText(value: string) {
  let spanish = 0;
  let english = 0;

  for (const token of lowercaseWordTokens(value)) {
    const word = stripAccents(token.toLowerCase());
    if (SPANISH_FUNCTION_WORDS.has(word)) spanish += 1;
    else if (ENGLISH_FUNCTION_WORDS.has(word)) english += 1;
  }

  return spanish >= 2 && spanish > english;
}

const CardSchema = z.object({
  sourceItemId: z.string().trim().min(1).nullable().default(null),
  agendaItem: z.string().min(1),
  whatIsHappening: z.array(z.string().trim().min(1)).min(1).max(3),
  whyItMatters: z.string().min(1),
  whoItAffects: z.array(z.string()).default([]),
  categoryTags: z.array(z.string()).default([]),
  status: z.string().min(1),
  commentWindow: z
    .object({
      opens: z.string().default("Not listed in the source document."),
      closes: z.string().default("Not listed in the source document.")
    })
    .default({
      opens: "Not listed in the source document.",
      closes: "Not listed in the source document."
    }),
  howToAct: z
    .object({
      attend: z.string().default("Not listed in the source document."),
      email: z.string().default("Not listed in the source document."),
      submitComment: z.string().default("Not listed in the source document.")
    })
    .default({
      attend: "Not listed in the source document.",
      email: "Not listed in the source document.",
      submitComment: "Not listed in the source document."
    }),
  source: z.string().default(""),
  confidence: z.enum(["high", "medium", "low"]).default("medium")
});

const CardTranslationSchema = z.object({
  agendaItem: z.string().default(""),
  whatIsHappening: z.array(z.string().trim().min(1)).max(3).default([]),
  whyItMatters: z.string().default(""),
  whoItAffects: z.array(z.string()).default([]),
  status: z.string().default(""),
  commentWindow: z
    .object({
      opens: z.string().default(MISSING_SOURCE_VALUE_ES),
      closes: z.string().default(MISSING_SOURCE_VALUE_ES)
    })
    .default({
      opens: MISSING_SOURCE_VALUE_ES,
      closes: MISSING_SOURCE_VALUE_ES
    }),
  howToAct: z
    .object({
      attend: z.string().default(MISSING_SOURCE_VALUE_ES),
      email: z.string().default(MISSING_SOURCE_VALUE_ES),
      submitComment: z.string().default(MISSING_SOURCE_VALUE_ES)
    })
    .default({
      attend: MISSING_SOURCE_VALUE_ES,
      email: MISSING_SOURCE_VALUE_ES,
      submitComment: MISSING_SOURCE_VALUE_ES
    })
});

const SummarySchema = z.object({
  meetingSummary: z.object({
    title: z.string().default(""),
    date: z.string().default(""),
    status: z.string().default(""),
    oneSentenceSummary: z.string().default("")
  }),
  cards: z.array(CardSchema).default([]),
  translations: z
    .object({
      es: z
        .object({
          meeting: z
            .object({
              title: z.string().default(""),
              meetingType: z.string().default("")
            })
            .optional(),
          cards: z.array(CardTranslationSchema.nullable()).default([])
        })
        .optional()
    })
    .optional()
});

/**
 * Change this when the checker starts accepting cards it used to reject. Items
 * that ran out of attempts under an older version then get one more.
 */
export const SUMMARY_VALIDATOR_VERSION = "2026-12-23";

export type SummaryValidationIssue = {
  sourceItemId?: string;
  agendaItem?: string;
  reason: string;
  value?: string;
  cardIndex?: number;
  repairable?: boolean;
  outcome?: "warning" | "reject";
};

export type SummaryValidationOptions = {
  fallbackSource?: string;
  allowedSourceUrls?: string[];
  sourceText?: string;
  maxConfidence?: "high" | "medium" | "low";
  maxConfidenceForCard?: (sourceItemId: string | null) => "high" | "medium" | "low";
  sourceIssueForCard?: (sourceItemId: string | null) => string | null;
  meetingStatus?: MeetingStatus;
  allowedSourceItemIds?: string[];
  resolveSourceItemIdForCard?: (card: {
    sourceItemId: string | null;
    agendaItem: string;
    whatIsHappening: string[];
    source: string;
  }) => string | null;
  requireSourceItemIdForCard?: boolean;
  sourceTextForCard?: (sourceItemId: string | null, agendaItem: string) => string | null;
  sourceIdentityForCard?: (
    sourceItemId: string | null,
    agendaItem: string
  ) => { title: string; agendaNumber: string | null } | null;
  meetingWideParticipationText?: string;
  officialActionForCard?: (
    sourceItemId: string | null,
    agendaItem: string
  ) => { action: string | null; result: string | null } | null;
  /** Minutes on file may record a vote that the item's own text does not show. */
  hasMinutes?: boolean;
  onIssue?: (issue: SummaryValidationIssue) => void;
};

function normalizeValidationOptions(
  input?: string | SummaryValidationOptions
): SummaryValidationOptions {
  if (typeof input === "string") return { fallbackSource: input };
  return input || {};
}

function normalizeEvidenceText(value = "") {
  return value
    .toLowerCase()
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeUrl(value = "") {
  try {
    const parsed = new URL(value);
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return value.trim();
  }
}

function uniqueValues(values: string[]) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));
}

function hasRepeatedTokenSequence(value: string) {
  const tokens = value.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

  for (let sequenceLength = 1; sequenceLength <= 4; sequenceLength += 1) {
    const minimumRepeats = sequenceLength === 1 ? 6 : 4;
    for (
      let start = 0;
      start + sequenceLength * minimumRepeats <= tokens.length;
      start += 1
    ) {
      const sequence = tokens.slice(start, start + sequenceLength).join(" ");
      let repeats = 1;
      while (
        start + sequenceLength * (repeats + 1) <= tokens.length &&
        tokens
          .slice(start + sequenceLength * repeats, start + sequenceLength * (repeats + 1))
          .join(" ") === sequence
      ) {
        repeats += 1;
      }
      if (repeats >= minimumRepeats) return true;
    }
  }

  return false;
}

function hasLikelyGeneratedTextCorruption(value: string) {
  return (
    /[{}]/.test(value) ||
    REPEATED_PUNCTUATION_PATTERN.test(value) ||
    hasRepeatedTokenSequence(value)
  );
}

function findCorruptedGeneratedField(fields: Array<[label: string, value: string]>) {
  return fields.find(([, value]) => hasLikelyGeneratedTextCorruption(value))?.[0] || null;
}

function cardGeneratedFields(card: z.infer<typeof CardSchema>) {
  return [
    ["agenda item", card.agendaItem],
    ...card.whatIsHappening.map(
      (point, index) => [`what-is-happening point ${index + 1}`, point] as [string, string]
    ),
    ["why-it-matters text", card.whyItMatters],
    ...card.whoItAffects.map(
      (audience, index) => [`who-it-affects value ${index + 1}`, audience] as [string, string]
    ),
    ["comment-window opening", card.commentWindow.opens],
    ["comment-window closing", card.commentWindow.closes],
    ["attendance instructions", card.howToAct.attend],
    ["email instructions", card.howToAct.email],
    ["comment-submission instructions", card.howToAct.submitComment]
  ] as Array<[label: string, value: string]>;
}

function findCardTextCorruption(card: z.infer<typeof CardSchema>) {
  return findCorruptedGeneratedField(cardGeneratedFields(card));
}

function findCardSpanishLeak(card: z.infer<typeof CardSchema>) {
  return cardGeneratedFields(card).find(([, value]) => isLikelySpanishText(value))?.[0] || null;
}

function findTranslationTextCorruption(
  translation: z.infer<typeof CardTranslationSchema> | null | undefined
) {
  if (!translation) return null;

  return findCorruptedGeneratedField([
    ["translated agenda item", translation.agendaItem],
    ...translation.whatIsHappening.map(
      (point, index) => [`translated what-is-happening point ${index + 1}`, point] as [string, string]
    ),
    ["translated why-it-matters text", translation.whyItMatters],
    ...translation.whoItAffects.map(
      (audience, index) => [`translated who-it-affects value ${index + 1}`, audience] as [string, string]
    ),
    ["translated comment-window opening", translation.commentWindow.opens],
    ["translated comment-window closing", translation.commentWindow.closes],
    ["translated attendance instructions", translation.howToAct.attend],
    ["translated email instructions", translation.howToAct.email],
    ["translated comment-submission instructions", translation.howToAct.submitComment]
  ]);
}

function extractGroundableValues(text: string) {
  const matches: Array<{ value: string; start: number; end: number }> = [];

  for (const pattern of GROUNDABLE_VALUE_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      matches.push({ value: match[0], start, end: start + match[0].length });
    }
  }

  return uniqueValues(
    matches
      .filter(
        (match) =>
          !matches.some(
            (other) =>
              other !== match &&
              other.start <= match.start &&
              other.end >= match.end &&
              other.value.length > match.value.length
          )
      )
      .map((match) => {
        if (/^https?:\/\//i.test(match.value)) {
          return match.value.replace(/[.,;:!?]+$/, "");
        }
        if (/^(?:agenda\s+item|item|resolution|ordinance)\b/i.test(match.value)) {
          return match.value.replace(/[.,;:!?]+$/, "");
        }
        return match.value;
      })
  );
}

type ComparableNumericValue = {
  amount: number;
  kind: "currency" | "percent" | "number";
  unit: string | null;
};

function normalizeNumericUnit(value?: string) {
  const normalized = String(value || "")
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/^(?:rentable|gross|net|usable|linear)\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return null;

  const aliases: Record<string, string> = {
    foot: "foot",
    feet: "foot",
    ft: "foot",
    "sq ft": "square-foot",
    "square foot": "square-foot",
    "square feet": "square-foot",
    sf: "square-foot",
    mile: "mile",
    miles: "mile",
    mi: "mile",
    "sq mi": "square-mile",
    "square mile": "square-mile",
    "square miles": "square-mile",
    acre: "acre",
    acres: "acre",
    ac: "acre"
  };
  if (aliases[normalized]) return aliases[normalized];
  if (normalized.endsWith("ies") && normalized.length > 3) {
    return `${normalized.slice(0, -3)}y`;
  }
  if (normalized.endsWith("s") && !normalized.endsWith("ss")) {
    return normalized.slice(0, -1);
  }
  return normalized;
}

function parseComparableNumericValue(value: string): ComparableNumericValue | null {
  const match = value.trim().match(
    new RegExp(
      `^(\\$)?\\s*(\\d[\\d,]*(?:\\.\\d+)?)(?:\\s*(million|billion|thousand|m|bn|k))?(?:\\s*(%|percent)|\\s+(${NUMERIC_UNIT_SOURCE}))?$`,
      "i"
    )
  );
  if (!match) return null;

  const base = Number(match[2].replace(/,/g, ""));
  const scale = match[3]?.toLowerCase();
  const amount = base * (scale ? NUMERIC_SCALE[scale] : 1);
  if (!Number.isFinite(amount)) return null;

  const suffix = match[4]?.toLowerCase() || "";
  const isPercent = suffix === "%" || suffix === "percent";
  return {
    amount,
    kind: match[1] ? "currency" : isPercent ? "percent" : "number",
    unit: match[1] || isPercent ? null : normalizeNumericUnit(match[5])
  };
}

function hasEquivalentNumericValue(value: string, sourceText: string) {
  const expected = parseComparableNumericValue(value);
  if (!expected) return false;

  NUMERIC_VALUE_PATTERN.lastIndex = 0;
  for (const match of sourceText.matchAll(NUMERIC_VALUE_PATTERN)) {
    const candidate = parseComparableNumericValue(match[0]);
    if (!candidate || candidate.kind !== expected.kind) continue;
    if (expected.unit && candidate.unit !== expected.unit) continue;
    if (Math.abs(candidate.amount - expected.amount) <= Math.max(1, Math.abs(expected.amount)) * 1e-12) {
      return true;
    }
  }

  return false;
}

const MONTH_INDEX: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12
};

function parseComparableDateValue(value: string) {
  const normalized = value.trim();
  const namedMatch = normalized.match(/^([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/i);
  const numericMatch = normalized.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!namedMatch && !numericMatch) return null;

  const month = namedMatch
    ? MONTH_INDEX[namedMatch[1].toLowerCase()]
    : Number(numericMatch?.[1]);
  const day = Number(namedMatch?.[2] || numericMatch?.[2]);
  const year = Number(namedMatch?.[3] || numericMatch?.[3]);
  if (!month || day < 1 || day > 31) return null;

  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) return null;

  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function hasEquivalentDateValue(value: string, sourceText: string) {
  const expected = parseComparableDateValue(value);
  if (!expected) return false;

  DATE_VALUE_PATTERN.lastIndex = 0;
  return Array.from(sourceText.matchAll(DATE_VALUE_PATTERN)).some(
    (match) => parseComparableDateValue(match[0]) === expected
  );
}

function isGroundedValue(value: string, sourceText: string) {
  const normalizedValue = normalizeEvidenceText(value);
  if (!normalizedValue) return true;
  const compactNumericSpacing = (text: string) =>
    text.replace(/(?<=\d)\s+(?=\d)/g, "");
  // A substring cannot ground an amount or quantity: $160 is part of $160,000,
  // and 5 homes is part of 15 homes. Compare the complete amount and unit first.
  const numericValue = parseComparableNumericValue(value);
  if (numericValue) {
    return hasEquivalentNumericValue(value, sourceText) ||
      hasEquivalentNumericValue(value, compactNumericSpacing(sourceText));
  }
  const normalizedSourceText = normalizeEvidenceText(sourceText);
  if (normalizedSourceText.includes(normalizedValue)) return true;
  if (
    compactNumericSpacing(normalizedSourceText).includes(
      compactNumericSpacing(normalizedValue)
    )
  ) return true;
  // PDF text extraction frequently joins every word in a meeting-room address
  // (for example, `201CovingtonRoad`). Only apply this looser whitespace
  // comparison to values already recognized as complete street addresses; doing
  // it for arbitrary prose would weaken item-specific grounding.
  if (
    STREET_ADDRESS_VALUE_PATTERN.test(value.trim()) &&
    normalizedSourceText.replace(/\s+/g, "").includes(
      normalizedValue.replace(/\s+/g, "")
    )
  ) return true;
  return (
    hasEquivalentNumericValue(value, sourceText) ||
    hasEquivalentDateValue(value, sourceText) ||
    hasEquivalentTimeValue(value, sourceText)
  );
}

const CLOCK_TIME_SOURCE = "(\\d{1,2})(?::(\\d{2}))?\\s*([ap])\\.?\\s?m\\b";

function clockTime([, hour, minute, half]: RegExpMatchArray) {
  return `${Number(hour)}:${minute || "00"}${half.toLowerCase()}`;
}

/** "4:00 PM", "4:00pm" and "4 p.m." are the same time; so are "12:00 PM" and "noon". */
function hasEquivalentTimeValue(value: string, sourceText: string) {
  const time = value.trim().match(new RegExp(`^${CLOCK_TIME_SOURCE}\\.?$`, "i"));
  if (!time) return false;
  const expected = clockTime(time);
  if (expected === "12:00p" && /\bnoon\b/i.test(sourceText)) return true;
  return [...sourceText.matchAll(new RegExp(`\\b${CLOCK_TIME_SOURCE}`, "gi"))].some(
    (match) => clockTime(match) === expected
  );
}

function capConfidence(
  value: "high" | "medium" | "low",
  maxConfidence: "high" | "medium" | "low"
) {
  return confidenceRank[value] <= confidenceRank[maxConfidence] ? value : maxConfidence;
}

function cleanStatus(status: string) {
  const normalized = status.trim();
  if (normalized.toLowerCase() === "info only") return "Information only";
  return normalized;
}

function resolveOfficialSource(source: string, options: SummaryValidationOptions) {
  const fallback = options.fallbackSource?.trim() || "";
  const allowedUrls = uniqueValues([fallback, ...(options.allowedSourceUrls || [])]).map(normalizeUrl);
  const normalizedSource = normalizeUrl(source);

  if (normalizedSource && allowedUrls.includes(normalizedSource)) return source.trim();
  return fallback;
}

function cardItemGroundingText(card: z.infer<typeof CardSchema>) {
  return [
    card.agendaItem,
    ...card.whatIsHappening,
    card.whyItMatters,
    // Audience claims are published on the card just like the summary text, so
    // a figure the model invented here must be grounded in exactly the same way
    // it would be inside what-is-happening.
    ...card.whoItAffects,
    card.status
  ].filter(Boolean).join(" ");
}

/** Comment instructions often tell people to name the item: "write 'agenda item 8.C' in the subject". */
function namesOwnAgendaItem(value: string, agendaNumber: string | null | undefined, itemText: string) {
  const number = value.match(/^(?:agenda\s+)?item\s+(?:no\.?\s*|number\s+|#\s*)?([\w.-]+?)\.?$/i)?.[1];
  if (!number) return false;
  if (canonicalAgendaNumber(number) === canonicalAgendaNumber(agendaNumber)) return true;
  // A bare "8" could be any number in the text; "8.C" can only be an agenda number.
  return /\d/.test(number) && /[a-z]/i.test(number) &&
    new RegExp(`(?:^|\\s)${number.replace(/[.-]/g, "\\$&")}(?=[.):\\s]|$)`, "i").test(itemText);
}

type CardParticipation = Pick<z.infer<typeof CardSchema>, "commentWindow" | "howToAct">;

/** Blanks each participation field that `isUnverified` picks from the English card. */
function clearParticipationFields<T extends CardParticipation>(
  target: T,
  isUnverified: (value: string) => boolean,
  english: CardParticipation,
  missingValue: string
): T {
  const keep = (value: string, englishValue: string) =>
    isUnverified(englishValue) ? missingValue : value;
  return {
    ...target,
    commentWindow: {
      opens: keep(target.commentWindow.opens, english.commentWindow.opens),
      closes: keep(target.commentWindow.closes, english.commentWindow.closes)
    },
    howToAct: {
      attend: keep(target.howToAct.attend, english.howToAct.attend),
      email: keep(target.howToAct.email, english.howToAct.email),
      submitComment: keep(target.howToAct.submitComment, english.howToAct.submitComment)
    }
  };
}

function cardParticipationGroundingText(card: z.infer<typeof CardSchema>) {
  return [
    card.commentWindow.opens,
    card.commentWindow.closes,
    card.howToAct.attend,
    card.howToAct.email,
    card.howToAct.submitComment
  ]
    .filter((value) => value && value !== MISSING_SOURCE_VALUE)
    .join(" ");
}

const EXPLICIT_AGENDA_IDENTIFIER_PATTERN =
  /\b(?:agenda\s+item|item)\s+(?:no\.?\s*)?([A-Z]?\d[\w.-]*)\b/gi;

function canonicalizeAgendaItemLabel(
  label: string,
  identity: { title: string; agendaNumber: string | null } | null
) {
  if (!identity) return { label, changed: false };

  let changed = false;
  const canonicalNumber = identity.agendaNumber?.trim() || null;
  const normalized = label.replace(
    EXPLICIT_AGENDA_IDENTIFIER_PATTERN,
    (match, identifier: string) => {
      if (canonicalNumber && normalizeEvidenceText(identifier) === normalizeEvidenceText(canonicalNumber)) {
        return match;
      }
      changed = true;
      return canonicalNumber ? `Agenda item ${canonicalNumber}` : "";
    }
  )
    .replace(/\s{2,}/g, " ")
    .replace(/^\s*(?:-|:|–|—)\s*/, "")
    .replace(/\s*(?:-|:|–|—)\s*$/, "")
    .trim();

  return {
    label: normalized || identity.title.trim() || label,
    changed
  };
}

function cleanCardTranslation(
  translation: z.infer<typeof CardTranslationSchema> | null | undefined,
  sourceStatus: string,
  expectedPointCount: number
): SimpleCityCardTranslation | null {
  if (!translation) return null;

  const agendaItem = translation.agendaItem.trim();
  const whatIsHappening = translation.whatIsHappening.map((point) => point.trim()).filter(Boolean);
  const whyItMatters = translation.whyItMatters.trim();

  if (
    !agendaItem ||
    whatIsHappening.length !== expectedPointCount ||
    !whyItMatters
  ) return null;

  return {
    agendaItem,
    whatIsHappening,
    whyItMatters,
    whoItAffects: translation.whoItAffects.map((item) => item.trim()).filter(Boolean),
    status: sourceStatus,
    commentWindow: {
      opens: translation.commentWindow.opens.trim(),
      closes: translation.commentWindow.closes.trim()
    },
    howToAct: {
      attend: translation.howToAct.attend.trim(),
      email: translation.howToAct.email.trim(),
      submitComment: translation.howToAct.submitComment.trim()
    }
  };
}

function buildMeetingMetadataText(meeting: LlmReadyMeeting) {
  return [
    meeting.title,
    meeting.meetingType,
    meeting.dateText,
    meeting.timeText,
    meeting.location,
    meeting.status,
    meeting.sourceType,
    meeting.sourceUrl,
    meeting.source,
    meeting.meetingDetailsUrl,
    ...meeting.documents.flatMap((doc) => [doc.url, doc.label])
  ]
    .filter(Boolean)
    .join("\n");
}

function buildMeetingSourceText(meeting: LlmReadyMeeting) {
  return [buildMeetingMetadataText(meeting), meeting.llmInputText]
    .filter(Boolean)
    .join("\n");
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
/** "the day prior to the Board meeting", "the Friday before the hearing", "one business day before each meeting" */
const DEADLINE_BEFORE_MEETING_PATTERN = new RegExp(
  // "The second business day before" is another day than this works out.
  `(?<!\\b(?:second|third|fourth|fifth|\\d+(?:st|nd|rd|th))\\s+(?:business\\s+|working\\s+)?)` +
    `\\b(?:(business|working)\\s+)?(day|${WEEKDAYS.join("|")})\\s+(?:immediately\\s+)?` +
    "(?:before|prior\\s+to|preceding|in\\s+advance\\s+of)\\s+(?:(?:the|each|a|any|this)\\s+)?" +
    "(?:[\\w'’]+\\s+){0,3}?(?:meeting|hearing)s?\\b",
  "gi"
);

/**
 * Agendas often state a comment deadline relative to the meeting. The card needs a
 * date, so work out the dates those phrases mean and accept them as evidence.
 */
function derivedParticipationDateEvidence(
  meetingDateText: string | null | undefined,
  participationText: string
) {
  const deadlines = [...participationText.matchAll(DEADLINE_BEFORE_MEETING_PATTERN)];
  if (deadlines.length === 0) return "";

  // Use the meeting's Pacific calendar day: an evening meeting is already the
  // next day in UTC, so subtracting from the UTC instant lands on the meeting day.
  const meetingDay = civicCalendarDay(meetingDateText, parseMeetingDate(meetingDateText));
  if (!meetingDay) return "";

  const dates = deadlines.map(([, business, day]) => {
    const date = new Date(`${meetingDay}T12:00:00Z`);
    const weekday = WEEKDAYS.indexOf(day.toLowerCase());
    do {
      date.setUTCDate(date.getUTCDate() - 1);
    } while (
      weekday >= 0
        ? date.getUTCDay() !== weekday
        : Boolean(business) && [0, 6].includes(date.getUTCDay())
    );
    return [
      new Intl.DateTimeFormat("en-US", {
        month: "long",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC"
      }).format(date),
      `${date.getUTCMonth() + 1}/${date.getUTCDate()}/${date.getUTCFullYear()}`
    ].join("\n");
  });
  return uniqueValues(dates).join("\n");
}

function buildAgendaItemSourceText(item: NonNullable<LlmReadyMeeting["items"]>[number]) {
  return [
    item.externalId,
    item.fileNumber,
    item.agendaNumber ? `Agenda item ${item.agendaNumber}` : null,
    item.itemType,
    item.title,
    item.action,
    item.result,
    item.rowText,
    item.status,
    item.recommendedAction,
    item.legislationText,
    item.sourceUrl,
    ...(item.attachments || [])
      .filter(
        (attachment) =>
          attachment.type !== "Public Comment" &&
          attachment.type !== "Public Comments"
      )
      .flatMap((attachment) => [
        attachment.label,
        attachment.url,
        attachment.extractedText
      ])
  ]
    .filter(Boolean)
    .join("\n");
}

function maxConfidenceForMeeting(meeting: LlmReadyMeeting): "high" | "medium" | "low" {
  const notes = (meeting.extractionNotes || []).join(" ").toLowerCase();
  const sourceType = (meeting.sourceType || "").toLowerCase();
  const input = meeting.llmInputText || "";

  if (!input || input.length < 300) return "low";
  if (sourceType.includes("row text")) return "low";
  if (sourceType.includes("detail page")) return "medium";
  if (input.includes("[TRUNCATED:")) return "medium";
  if (/little|no usable|no extractable|scanned|failed|error/.test(notes)) return "medium";
  return "high";
}

/** Any wording that could record a decision, including a marked agenda's. */
const RECORDED_DECISION_PATTERN =
  /\b(?:pass(?:ed|es)|approved|adopted|carried|accepted|authorized|confirmed|awarded|appointed|granted|ratified|enacted|unanimous(?:ly)?|ayes?)\b/i;

export function validationOptionsForMeeting(
  meeting: LlmReadyMeeting,
  onIssue?: (issue: SummaryValidationIssue) => void
): SummaryValidationOptions {
  const items = meeting.items || [];
  const uniqueIds = uniqueSourceItemIds(items);
  const meetingMetadataText = buildMeetingMetadataText(meeting);
  const extractedMeetingWideParticipationText = extractMeetingWideParticipationContext(
    meeting.llmInputText
  );
  const meetingWideParticipationText = [
    meeting.location,
    extractedMeetingWideParticipationText,
    derivedParticipationDateEvidence(
      meeting.dateText,
      extractedMeetingWideParticipationText
    )
  ].filter(Boolean).join("\n");
  const resolveItem = (sourceItemId: string | null) => {
    return sourceItemId && uniqueIds.has(sourceItemId)
      ? items.find((item) => item.externalId === sourceItemId)
      : null;
  };
  return {
    fallbackSource: meeting.sourceUrl || "",
    allowedSourceUrls: [
      meeting.sourceUrl,
      meeting.source,
      meeting.meetingDetailsUrl,
      ...meeting.documents.map((doc) => doc.url)
    ].filter((url): url is string => Boolean(url)),
    sourceText: buildMeetingSourceText(meeting),
    meetingWideParticipationText,
    maxConfidence: maxConfidenceForMeeting(meeting),
    sourceIssueForCard: (sourceItemId) => {
      const item = resolveItem(sourceItemId);
      if (item?.extractionError) return item.extractionError;
      const evidence = item ? [item.title, item.action, item.rowText].filter(Boolean).join("\n") : meeting.llmInputText;
      if (!evidence.trim() || isSourceAvailabilityMessage(evidence)) return "No substantive agenda source is available for this item.";
      return null;
    },
    maxConfidenceForCard: (sourceItemId) => {
      const item = resolveItem(sourceItemId);
      if (!item) return "low";
      const evidence = [item.action, item.recommendedAction, item.rowText, item.legislationText,
        ...(item.attachments || []).filter((doc) => !/Public Comment/.test(doc.type)).map((doc) => doc.extractedText)]
        .filter(Boolean).join("\n");
      if (item.extractionError || evidence.length < 150) return "low";
      if (evidence.length < 500 || evidence.includes("[TRUNCATED:")) return "medium";
      return "high";
    },
    meetingStatus: meeting.status,
    hasMinutes: meeting.documents.some((document) => /minutes/i.test(document.type)),
    allowedSourceItemIds: Array.from(uniqueIds),
    ...(uniqueIds.size > 0
      ? {
          resolveSourceItemIdForCard: (card) => resolveCardSourceItemId(meeting, card),
          requireSourceItemIdForCard: true,
          sourceTextForCard: (sourceItemId) => {
            const matchedItem = resolveItem(sourceItemId);
            return matchedItem
              ? [meetingMetadataText, buildAgendaItemSourceText(matchedItem)].join("\n")
              : null;
          },
          sourceIdentityForCard: (sourceItemId) => {
            const matchedItem = resolveItem(sourceItemId);
            if (!matchedItem) return null;
            return {
              title: String(matchedItem.title || matchedItem.rowText || "").trim(),
              agendaNumber: matchedItem.agendaNumber?.trim() || null
            };
          },
          officialActionForCard: (sourceItemId) => {
            const matchedItem = resolveItem(sourceItemId);
            if (!matchedItem) return null;
            return {
              action: matchedItem.action || matchedItem.recommendedAction || null,
              result: matchedItem.result || matchedItem.status || null
            };
          }
        }
      : {}),
    onIssue
  };
}

export function extractJsonObject(raw: string) {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) return trimmed;

  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");

  if (first === -1 || last === -1 || last <= first) {
    throw new Error("LLM response did not contain a JSON object.");
  }

  return trimmed.slice(first, last + 1);
}

export function parsePossiblyWrappedJson(raw: string) {
  const json = extractJsonObject(raw);

  try {
    return JSON.parse(json) as unknown;
  } catch {
    const repaired = jsonrepair(json);
    return JSON.parse(repaired) as unknown;
  }
}

export function validateSimpleCitySummary(
  raw: unknown,
  validationOptions?: string | SummaryValidationOptions
): SimpleCitySummary {
  const options = normalizeValidationOptions(validationOptions);
  const parsed = SummarySchema.parse(raw);
  const sourceText = options.sourceText || "";
  const maxConfidence = options.maxConfidence || "high";

  const spanishMeeting = parsed.translations?.es?.meeting;
  const spanishCardTranslations = parsed.translations?.es?.cards || [];

  const cards = parsed.cards
    .map((card, index) => {
      const returnedSourceItemId = card.sourceItemId?.trim() || null;
      if (
        returnedSourceItemId &&
        !(options.allowedSourceItemIds || []).includes(returnedSourceItemId)
      ) {
        options.onIssue?.({
          agendaItem: card.agendaItem,
          reason: "Card returned an unknown source item ID.",
          value: returnedSourceItemId,
          cardIndex: index,
          repairable: true,
          outcome: "reject"
        });
        return null;
      }
      const sourceItemId = returnedSourceItemId || options.resolveSourceItemIdForCard?.({
        sourceItemId: returnedSourceItemId,
        agendaItem: card.agendaItem,
        whatIsHappening: card.whatIsHappening,
        source: card.source
      }) || null;
      if (options.requireSourceItemIdForCard && !sourceItemId) {
        options.onIssue?.({
          agendaItem: card.agendaItem,
          reason: "Card could not be matched to one exact structured source item.",
          cardIndex: index,
          repairable: true,
          outcome: "reject"
        });
        return null;
      }
      const reportIssue = (issue: SummaryValidationIssue) =>
        options.onIssue?.(sourceItemId ? { sourceItemId, ...issue } : issue);
      const sourceIdentity = options.sourceIdentityForCard?.(sourceItemId, card.agendaItem) || null;
      const canonicalAgendaItem = canonicalizeAgendaItemLabel(card.agendaItem, sourceIdentity);
      if (canonicalAgendaItem.changed) {
        reportIssue({
          agendaItem: card.agendaItem.slice(0, 120),
          reason: "Agenda identifier was normalized from structured official-source metadata.",
          cardIndex: index,
          repairable: false,
          outcome: "warning"
        });
        card.agendaItem = canonicalAgendaItem.label;
      }

      const corruptedField = findCardTextCorruption(card);
      if (corruptedField) {
        reportIssue({
          agendaItem: card.agendaItem.slice(0, 120),
          reason: `Card contained malformed generated text in its ${corruptedField}.`,
          cardIndex: index,
          repairable: true,
          outcome: "reject"
        });
        return null;
      }

      const spanishLeakField = findCardSpanishLeak(card);
      if (spanishLeakField) {
        reportIssue({
          agendaItem: card.agendaItem.slice(0, 120),
          reason: `Card leaked Spanish translation text into its English ${spanishLeakField}. Every English card field must be written in English; Spanish belongs only in translations.es.`,
          cardIndex: index,
          repairable: true,
          outcome: "reject"
        });
        return null;
      }

      let status = cleanStatus(card.status);
      const source = resolveOfficialSource(card.source, options);
      const cardSourceText = options.sourceTextForCard?.(
        sourceItemId,
        card.agendaItem
      );
      const groundingSourceText = options.sourceTextForCard
        ? cardSourceText || ""
        : sourceText;
      const substantivePoints = card.whatIsHappening.filter((point) =>
        point.trim() && !/^(?:not listed in the source document[.]?|(?:no|insufficient) (?:information|details)(?: available)?[.]?)$/i.test(point.trim()) &&
        !isSourceAvailabilityMessage(point)
      );
      const evidenceIssue = options.sourceIssueForCard?.(sourceItemId) ||
        (isSourceAvailabilityMessage(groundingSourceText) ? "The source is a portal availability message." : null);

      if (!substantivePoints.length || evidenceIssue) {
        reportIssue({
          agendaItem: card.agendaItem,
          reason: evidenceIssue || "Card has no substantive item-specific fact.",
          cardIndex: index,
          repairable: !evidenceIssue,
          outcome: "reject"
        });
        return null;
      }
      const itemUnsupportedValues = groundingSourceText
        ? extractGroundableValues(cardItemGroundingText(card)).filter(
            (value) => !isGroundedValue(value, groundingSourceText)
          )
        : [];
      const participationGroundingSource = [
        groundingSourceText,
        options.meetingWideParticipationText
      ].filter(Boolean).join("\n");
      const unverifiedParticipationValues = (text: string) =>
        participationGroundingSource && text !== MISSING_SOURCE_VALUE
          ? extractGroundableValues(text).filter(
              (value) =>
                !isGroundedValue(value, participationGroundingSource) &&
                !namesOwnAgendaItem(value, sourceIdentity?.agendaNumber, groundingSourceText)
            )
          : [];
      const isUnverifiedParticipation = (text: string) =>
        unverifiedParticipationValues(text).length > 0;
      const participationUnsupportedValues = uniqueValues(
        unverifiedParticipationValues(cardParticipationGroundingText(card))
      );
      const withVerifiedParticipation = <T extends CardParticipation>(target: T, missing: string) =>
        clearParticipationFields(target, isUnverifiedParticipation, card, missing);
      const participation = withVerifiedParticipation(card, MISSING_SOURCE_VALUE);
      const howToAct = {
        attend: participation.howToAct.attend.trim(),
        email: participation.howToAct.email.trim(),
        submitComment: participation.howToAct.submitComment.trim()
      };
      const commentWindow = {
        opens: participation.commentWindow.opens.trim(),
        closes: participation.commentWindow.closes.trim()
      };
      const commentDeadline = getCommentDeadlineInfo({
        closes: commentWindow.closes,
        actionTexts: [howToAct.submitComment, howToAct.email]
      });

      if (!source) {
        reportIssue({
          agendaItem: card.agendaItem,
          reason: "Card did not include an official source URL.",
          cardIndex: index,
          repairable: true,
          outcome: "reject"
        });
        return null;
      }

      if (!allowedStatuses.has(status)) {
        reportIssue({
          agendaItem: card.agendaItem,
          reason: `Unsupported card status: ${status}`,
          cardIndex: index,
          repairable: true,
          outcome: "reject"
        });
        return null;
      }

      if (
        options.meetingStatus === "Upcoming" &&
        (status === "Passed" || status === "Tabled")
      ) {
        reportIssue({
          agendaItem: card.agendaItem,
          reason: `Upcoming meeting card cannot use historical outcome status: ${status}`,
          cardIndex: index,
          repairable: true,
          outcome: "reject"
        });
        return null;
      }

      // An official record that already shows the item withdrawn or decided
      // contradicts a card still describing a pending action. The platform's
      // own action/result fields are authoritative here.
      const officialAction = options.officialActionForCard?.(sourceItemId, card.agendaItem);
      const officialSignal = officialAction ? officialItemStatusSignal(officialAction) : null;

      if (officialSignal === "withdrawn" && ACTED_ON_CARD_STATUSES.has(status)) {
        reportIssue({
          agendaItem: card.agendaItem,
          reason:
            `The official record shows this item was withdrawn, so status "${status}" and any ` +
            "description of the body acting on it are wrong. Say the item was withdrawn and that no action was taken.",
          cardIndex: index,
          repairable: true,
          outcome: "reject"
        });
        return null;
      }

      if (
        status === "Passed" &&
        (officialSignal === "continued" ||
          officialSignal === "failed" ||
          officialSignal === "not_decided" ||
          officialSignal === "no_action")
      ) {
        reportIssue({
          agendaItem: card.agendaItem,
          reason:
            `The official record shows this item was ${officialSignal === "continued" ? "continued" : officialSignal === "failed" ? "not approved" : officialSignal === "not_decided" ? "referred or filed, not approved" : "not acted on"}, ` +
            `so status "Passed" is wrong. Use the status matching what the body actually did.`,
          cardIndex: index,
          repairable: true,
          outcome: "reject"
        });
        return null;
      }

      if (
        officialSignal &&
        officialSignal !== "withdrawn" &&
        options.meetingStatus === "Past" &&
        PENDING_CARD_STATUSES.has(status)
      ) {
        // The record settles the status, so correct it here. Asking the model to
        // repair one field costs more than writing the whole card did.
        const recordedStatus = correctedCardStatus(status, officialAction!, options.meetingStatus);
        reportIssue({
          agendaItem: card.agendaItem,
          reason:
            `The official record already shows a recorded result for this item, so status "${status}" ` +
            `was replaced with "${recordedStatus}".`,
          cardIndex: index,
          repairable: false,
          outcome: "warning"
        });
        status = recordedStatus;
      }

      if (
        status === "Passed" &&
        options.meetingStatus === "Past" &&
        !officialSignal &&
        options.hasMinutes === false &&
        !RECORDED_DECISION_PATTERN.test(groundingSourceText)
      ) {
        // Only the agenda is on file, so nothing shows a vote took place. The
        // pending status reads "Awaiting official result" once the meeting is over
        // and is replaced when the result is recorded.
        reportIssue({
          agendaItem: card.agendaItem,
          reason: 'No source records a decision on this item, so status "Passed" was replaced with "Upcoming vote".',
          cardIndex: index,
          repairable: false,
          outcome: "warning"
        });
        status = "Upcoming vote";
      }

      if (participationUnsupportedValues.length > 0) {
        // Instructions for attending or commenting are the same for every item on
        // the agenda. A detail that cannot be confirmed is removed, so nobody acts
        // on it, and the checked summary of the item is kept.
        reportIssue({
          agendaItem: card.agendaItem,
          reason: "Participation details that were not found in the source text were removed.",
          value: participationUnsupportedValues.join(", "),
          cardIndex: index,
          repairable: false,
          outcome: "warning"
        });
      }

      if (itemUnsupportedValues.length > 0) {
        reportIssue({
          agendaItem: card.agendaItem,
          reason: "Card contains exact values that were not found in the source text.",
          value: itemUnsupportedValues.join(", "),
          cardIndex: index,
          repairable: true,
          outcome: "reject"
        });
        return null;
      }

      const claimIssue = groundingSourceText && summaryClaimIssue(
        [...substantivePoints, card.whyItMatters].join("\n"), groundingSourceText, isGroundedValue
      );
      if (claimIssue) {
        reportIssue({ agendaItem: card.agendaItem, reason: claimIssue,
          cardIndex: index, repairable: true, outcome: "reject" });
        return null;
      }

      const agendaItem = card.agendaItem.trim();
      const whatIsHappening = card.whatIsHappening.map((point) => point.trim()).filter(Boolean);
      const whyItMatters = card.whyItMatters.trim();
      const normalizedSummaryPoints = whatIsHappening.map((point) => point.toLowerCase());
      const categoryTags = card.categoryTags
        .map((tag) => tag.trim())
        .filter((tag) => allowedCategories.has(tag))
        .filter((tag, tagIndex, tags) => tags.indexOf(tag) === tagIndex)
        .slice(0, 2);

      if (!agendaItem || whatIsHappening.length === 0 || !whyItMatters) {
        reportIssue({
          agendaItem: card.agendaItem,
          reason: "Card was missing required summary text.",
          cardIndex: index,
          repairable: true,
          outcome: "reject"
        });
        return null;
      }

      if (new Set(normalizedSummaryPoints).size !== normalizedSummaryPoints.length) {
        reportIssue({
          agendaItem,
          reason: "Card included duplicate what-is-happening points.",
          cardIndex: index,
          repairable: true,
          outcome: "reject"
        });
        return null;
      }

      if (categoryTags.length === 0) {
        reportIssue({
          agendaItem,
          reason: "Card did not include a supported category tag.",
          cardIndex: index,
          repairable: true,
          outcome: "reject"
        });
        return null;
      }

      const spanishTranslation = spanishCardTranslations[index];
      const corruptedTranslationField = findTranslationTextCorruption(spanishTranslation);
      if (corruptedTranslationField) {
        reportIssue({
          agendaItem,
          reason: `Card contained malformed generated text in its ${corruptedTranslationField}.`,
          outcome: "warning"
        });
      }
      // An English "translation" is dropped rather than published under the
      // Spanish locale; the card then has no translation, which the
      // translation backfill picks up.
      const englishTranslationFields = corruptedTranslationField
        ? []
        : untranslatedEnglishCardFields(spanishTranslation);
      if (englishTranslationFields.length > 0) {
        reportIssue({
          agendaItem,
          reason: `Spanish translation was left in English in ${englishTranslationFields.join(", ")}; the translation was dropped.`,
          outcome: "warning"
        });
      }

      return {
        card: {
          ...card,
          sourceItemId,
          agendaItem,
          whatIsHappening,
          whyItMatters,
          whoItAffects: card.whoItAffects.map((item) => item.trim()).filter(Boolean),
          categoryTags,
          commentWindow: {
            ...commentWindow,
            closes: commentDeadline?.value || commentWindow.closes
          },
          howToAct,
          source,
          status,
          confidence: capConfidence(capConfidence(card.confidence, maxConfidence),
            options.maxConfidenceForCard?.(sourceItemId) || maxConfidence)
        },
        spanishTranslation: corruptedTranslationField || englishTranslationFields.length > 0
          ? null
          : cleanCardTranslation(
              spanishTranslation && withVerifiedParticipation(spanishTranslation, MISSING_SOURCE_VALUE_ES),
              status,
              whatIsHappening.length
            )
      };
    })
    .filter((card): card is NonNullable<typeof card> => Boolean(card));
  const seenCards: SimpleCitySummary["cards"] = [];
  const dedupedCards = cards.filter((card) => {
    // Two cards that name different source items are distinct, however alike
    // their titles ("Conference with Legal Counsel – Existing Litigation").
    const duplicate = seenCards.some(
      (seen) =>
        !(
          seen.sourceItemId &&
          card.card.sourceItemId &&
          seen.sourceItemId !== card.card.sourceItemId
        ) &&
        normalizeUrl(seen.source) === normalizeUrl(card.card.source) &&
        areLikelySameAgendaItem(seen.agendaItem, card.card.agendaItem)
    );
    if (duplicate) {
      options.onIssue?.({
        agendaItem: card.card.agendaItem,
        reason: "Duplicate card for the same agenda item and source was dropped.",
        outcome: "reject"
      });
      return false;
    }

    seenCards.push(card.card);
    return true;
  });

  return {
    meetingSummary: parsed.meetingSummary,
    cards: dedupedCards.map((entry) => entry.card),
    translations: parsed.translations?.es
      ? {
          es: {
            meeting: spanishMeeting
              ? {
                  title: spanishMeeting.title.trim(),
                  meetingType: spanishMeeting.meetingType.trim()
                }
              : undefined,
            cards: dedupedCards.map((entry) => entry.spanishTranslation)
          }
        }
      : undefined
  };
}

export function parseAndValidateSummary(
  rawContent: string,
  validationOptions?: string | SummaryValidationOptions
) {
  const parsed = parsePossiblyWrappedJson(rawContent);
  return validateSimpleCitySummary(parsed, validationOptions);
}
