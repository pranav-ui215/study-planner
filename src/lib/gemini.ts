import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import {
  MAX_EITHER_OR_LENGTH,
  MAX_QUESTION_NUMBER_LENGTH,
  MAX_QUESTION_TEXT_LENGTH,
  MAX_REASON_LENGTH,
  MAX_SUBJECT_TITLE_LENGTH,
  MAX_TOPIC_LENGTH,
  MAX_UNIT_TITLE_LENGTH,
  ModelOutputParseError,
  normalizePaperPageOutput,
  normalizeSyllabusOutput,
} from "./model-normalize";
import type { Syllabus, TokenUsage } from "./schemas";
import type { ImageFormat } from "./security";

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_GEMINI_FALLBACK_MODEL = "gemini-3.1-flash-lite";

let _client: GoogleGenAI | undefined;

export function getGeminiFallbackModelId(): string | null {
  const configured = (process.env.GEMINI_FALLBACK_MODEL_ID ?? DEFAULT_GEMINI_FALLBACK_MODEL).trim();
  const primary = getGeminiModelId();
  if (!configured || configured === primary) return null;
  return configured;
}

export class QuotaExceededError extends Error {
  readonly status = 429;
  readonly retryAfterSec: number;

  constructor(message: string, retryAfterSec = 60) {
    super(message);
    this.name = "QuotaExceededError";
    this.retryAfterSec = retryAfterSec;
  }
}

export function getGeminiModelId(): string {
  return (process.env.GEMINI_MODEL_ID ?? DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
}

export function isGeminiConfigured(): boolean {
  return Boolean((process.env.GEMINI_API_KEY ?? "").trim());
}

function getClient(): GoogleGenAI {
  if (!_client) {
    const apiKey = (process.env.GEMINI_API_KEY ?? "").trim();
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is not configured on the server.");
    }
    _client = new GoogleGenAI({ apiKey });
  }
  return _client;
}

function imageFormatToMime(format: ImageFormat): string {
  if (format === "png") return "image/png";
  if (format === "webp") return "image/webp";
  return "image/jpeg";
}

function extractUsage(
  meta:
    | {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      }
    | undefined,
): TokenUsage {
  const inputTokens = meta?.promptTokenCount ?? 0;
  const outputTokens = meta?.candidatesTokenCount ?? 0;
  const totalTokens = meta?.totalTokenCount ?? inputTokens + outputTokens;
  return { inputTokens, outputTokens, totalTokens };
}

function parseRetrySeconds(errText: string): number {
  const match = errText.match(/retry[^\d]{0,20}(\d+)\s*s/i) ?? errText.match(/"retryDelay"\s*:\s*"(\d+)s"/i);
  if (match) {
    const secs = Number(match[1]);
    if (Number.isFinite(secs) && secs > 0 && secs <= 3600) return secs;
  }
  return 60;
}

export class ModelOverloadedError extends Error {
  readonly status = 503;

  constructor(message: string) {
    super(message);
    this.name = "ModelOverloadedError";
  }
}

export class ModelOutputTruncatedError extends ModelOutputParseError {
  readonly finishReason = "MAX_TOKENS";

  constructor(message: string) {
    super(message);
    this.name = "ModelOutputTruncatedError";
  }
}

function logGeminiEvent(level: "info" | "error", details: Record<string, unknown>) {
  // Safe metadata only — never log image bytes, prompts, extracted content, or API keys
  const line = JSON.stringify({ scope: "gemini", ...details });
  if (level === "error") console.error(line);
  else console.info(line);
}

function rethrowIfQuotaError(err: unknown, meta?: { route: string; modelId: string; pageNumber: number }): never {
  const raw = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number; code?: number })?.status ?? (err as { code?: number })?.code;
  const lower = raw.toLowerCase();

  logGeminiEvent("error", {
    route: meta?.route ?? "unknown",
    modelId: meta?.modelId ?? "unknown",
    pageNumber: meta?.pageNumber ?? null,
    errorName: err instanceof Error ? err.name : typeof err,
    httpStatus: status ?? null,
    reason: lower.includes("resource_exhausted")
      ? "RESOURCE_EXHAUSTED"
      : lower.includes("unavailable") || status === 503
        ? "UNAVAILABLE"
        : lower.includes("deadline") || lower.includes("timeout")
          ? "TIMEOUT"
          : "OTHER",
  });

  if (
    status === 429 ||
    lower.includes("resource_exhausted") ||
    lower.includes("quota") ||
    lower.includes("rate limit") ||
    lower.includes("too many requests")
  ) {
    const retryAfterSec = parseRetrySeconds(raw);
    const isDaily = lower.includes("per day") || lower.includes("daily") || lower.includes("rpd");
    const msg = isDaily
      ? "Uploads are temporarily unavailable because today's free-tier AI quota has been used up. Your completed pages are kept — try the sample dataset (no upload or AI quota needed) or check back after the daily quota resets."
      : `Gemini API free-tier rate limit reached. Wait about ${retryAfterSec}s and click Resume to continue with pending pages, or click Try sample.`;
    throw new QuotaExceededError(msg, retryAfterSec);
  }

  if (status === 503 || lower.includes("unavailable") || lower.includes("high demand") || lower.includes("overloaded")) {
    throw new ModelOverloadedError(
      "The Gemini model is temporarily busy (high demand). Please wait a moment and click Resume, or skip this page for now.",
    );
  }

  // Never let raw API key text leak into error messages
  const key = (process.env.GEMINI_API_KEY ?? "").trim();
  const safeMessage = key ? raw.replaceAll(key, "[REDACTED]") : raw;
  throw new Error(safeMessage || "Gemini extraction failed.");
}

function parseJsonResponse(text: string | undefined): unknown {
  if (!text || !text.trim()) {
    throw new ModelOutputParseError("The model returned an empty response. Please retry.");
  }
  const cleaned = text
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    throw new ModelOutputParseError(
      "Could not parse structured data from the model response. Please retry or check image clarity/rotation.",
    );
  }
}

const SYLLABUS_JSON_SCHEMA = {
  type: "object",
  properties: {
    subjectTitle: {
      type: ["string", "null"],
      description: `Subject title (under ${MAX_SUBJECT_TITLE_LENGTH} chars), or null if absent.`,
    },
    units: {
      type: "array",
      description: "Up to 30 units visible on this page.",
      items: {
        type: "object",
        properties: {
          unitNumber: { type: "integer", description: "Integer unit number (1 to 30)." },
          title: {
            type: "string",
            description: `Concise unit title (under ${MAX_UNIT_TITLE_LENGTH} chars).`,
          },
          topics: {
            type: "array",
            description: "Up to 60 short, specific topics split out of syllabus paragraphs.",
            items: {
              type: "object",
              properties: {
                name: {
                  type: "string",
                  description: `Short, specific topic name under ${MAX_TOPIC_LENGTH} characters (split syllabus paragraphs into separate topics).`,
                },
                unclear: { type: "boolean" },
                unclearReason: {
                  type: ["string", "null"],
                  description: `Brief reason under ${MAX_REASON_LENGTH} chars, or null.`,
                },
              },
              required: ["name"],
            },
          },
        },
        required: ["unitNumber", "title", "topics"],
      },
    },
    unclearItems: {
      type: "array",
      description: `Up to 50 brief notes (each under ${MAX_REASON_LENGTH} chars) on unclear items.`,
      items: { type: "string" },
    },
  },
  required: ["units"],
} as const;

const PAPER_JSON_SCHEMA = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      description: "Up to 40 questions visibly printed on this page.",
      items: {
        type: "object",
        properties: {
          questionNumber: {
            type: ["string", "null"],
            description: `Short label under ${MAX_QUESTION_NUMBER_LENGTH} chars (e.g. Q1(a)), or null.`,
          },
          text: {
            type: "string",
            description: `Question wording (under ${MAX_QUESTION_TEXT_LENGTH} chars).`,
          },
          marks: {
            type: ["number", "null"],
            description: "Marks (0 to 200), or null if cropped/unclear/missing.",
          },
          eitherOrGroup: {
            type: ["string", "null"],
            description: `Shared short label under ${MAX_EITHER_OR_LENGTH} chars (e.g. Q1) for OR pairs, else null.`,
          },
          unit: {
            type: ["integer", "null"],
            description: "Matched syllabus unit integer (1 to 30), or null if ambiguous.",
          },
          topic: {
            type: ["string", "null"],
            description: `Short syllabus topic name under ${MAX_TOPIC_LENGTH} characters, or null if ambiguous.`,
          },
          status: { type: "string", enum: ["clear", "unclear"] },
          unclearReasons: {
            type: "array",
            description: `Up to 10 brief reasons (each under ${MAX_REASON_LENGTH} chars).`,
            items: { type: "string" },
          },
        },
        required: ["text", "status"],
      },
    },
    pageWarnings: {
      type: "array",
      description: `Up to 20 brief warnings (each under ${MAX_REASON_LENGTH} chars).`,
      items: { type: "string" },
    },
  },
  required: ["questions"],
} as const;

export function formatSyllabusCompact(syllabus: Syllabus): string {
  return syllabus.units
    .map(
      (u) =>
        `Unit ${u.unitNumber} (${u.title}): ${u.topics.map((t) => t.name).join("; ")}`,
    )
    .join("\n")
    .slice(0, 6000);
}

function buildThinkingConfig(modelId: string) {
  // gemini-3.5-flash-lite supports MINIMAL for fast, clean structured JSON extraction;
  // gemini-3.8-flash and other non-lite 3.x Flash models require LOW or higher.
  if (/flash-lite/i.test(modelId)) {
    return { thinkingLevel: ThinkingLevel.MINIMAL };
  }
  if (/^gemini-3/i.test(modelId)) {
    return { thinkingLevel: ThinkingLevel.LOW };
  }
  return undefined;
}

export async function extractSyllabusWithGemini(params: {
  imageBytes: Uint8Array;
  format: ImageFormat;
  pageNumber: number;
  totalPages: number;
  existingUnitsSummary?: string;
  preferFallback?: boolean;
}) {
  const primaryModel = getGeminiModelId();
  const fallbackModel = getGeminiFallbackModelId();
  const candidates =
    params.preferFallback && fallbackModel
      ? [fallbackModel, primaryModel]
      : fallbackModel
        ? [primaryModel, fallbackModel]
        : [primaryModel];

  let lastOverloaded: ModelOverloadedError | null = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const modelId = candidates[i];
    const fallbackUsed = modelId !== primaryModel;
    try {
      return await runExtractSyllabusWithModel(modelId, fallbackUsed, params);
    } catch (err) {
      if (err instanceof ModelOverloadedError && i + 1 < candidates.length) {
        lastOverloaded = err;
        logGeminiEvent("info", {
          route: "extract-syllabus",
          event: "switching_to_fallback",
          fromModel: modelId,
          toModel: candidates[i + 1],
          pageNumber: params.pageNumber,
        });
        continue;
      }
      throw err;
    }
  }
  throw lastOverloaded ?? new ModelOverloadedError("The Gemini model is temporarily busy.");
}

async function runExtractSyllabusWithModel(
  modelId: string,
  fallbackUsed: boolean,
  params: {
    imageBytes: Uint8Array;
    format: ImageFormat;
    pageNumber: number;
    totalPages: number;
    existingUnitsSummary?: string;
  },
) {
  const contextNote = params.existingUnitsSummary
    ? `Already extracted units from earlier pages:\n${params.existingUnitsSummary}\nOnly add units/topics visible on THIS page (use the same unitNumber if continuing a unit).`
    : "No earlier pages yet.";

  try {
    const thinkingConfig = buildThinkingConfig(modelId);
    const response = await getClient().models.generateContent({
      model: modelId,
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: imageFormatToMime(params.format),
                data: Buffer.from(params.imageBytes).toString("base64"),
              },
            },
            {
              text: `Syllabus page ${params.pageNumber} of ${params.totalPages}.\n${contextNote}\nExtract all syllabus units and topics shown on this page.`,
            },
          ],
        },
      ],
      config: {
        systemInstruction: [
          "You extract university exam syllabus structure from page images.",
          "STRICT RULES:",
          "- Extract ONLY theory syllabus units, titles, and meaningful exam-level topics visibly written on the page.",
          "- Aim for about 5 to 10 cohesive, exam-level topics per unit — merge related fragments and sub-items with their parent context (for example: 'Three-level architecture and mappings', 'Data independence', 'Data models', 'ER model and constraints').",
          "- NEVER output vague standalone topic names like 'Overview', 'Levels', 'Importance', 'Introduction', 'Basics', 'Types', 'Features', 'Concepts', 'Applications', 'Examples', 'Need', or 'Summary'. Combine them with the actual subject term they describe, or omit if they carry no exam topic.",
          "- Each topic name MUST be under 80 characters. NEVER dump an entire unit paragraph into one topic name.",
          "- EXCLUDE guest lecture rows, industry talks, seminar rows, lab experiments, practical lists, assignments, textbooks, reference books, course outcomes, assessment/grading rubrics, and administrative details — even if they share a page with theory units.",
          "- If this page contains ONLY lab experiments, assignments, guest lectures, textbooks, references, assessment/grading rubrics, or administrative details (no theory syllabus units/topics), return {\"subjectTitle\": null, \"units\": [], \"unclearItems\": []}. Do NOT add any unclearItems warnings for non-syllabus pages.",
          "- Unit titles must be concise (under 120 characters).",
          "- If a unit continues from an earlier page without repeating its header, use the matching unitNumber from the context provided.",
          "- NEVER guess or invent missing text, unit numbers, or topics.",
          "- If a theory syllabus line is genuinely blurry, cut off, or ambiguous, mark unclear: true with a brief unclearReason and also list it in unclearItems.",
          "- Output strictly JSON matching the provided schema.",
        ].join("\n"),
        responseMimeType: "application/json",
        responseJsonSchema: SYLLABUS_JSON_SCHEMA,
        temperature: 0,
        maxOutputTokens: 8192,
        ...(thinkingConfig ? { thinkingConfig } : {}),
      },
    });

    const finishReason = response.candidates?.[0]?.finishReason ?? null;
    const usage = extractUsage(response.usageMetadata);
    if (finishReason === "MAX_TOKENS") {
      logGeminiEvent("error", {
        route: "extract-syllabus",
        modelId,
        pageNumber: params.pageNumber,
        finishReason,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      });
      throw new ModelOutputTruncatedError(
        `Syllabus page ${params.pageNumber} output was cut off (MAX_TOKENS) because this page is very dense. You can skip this page and continue, or retry with a cropped/split page.`,
      );
    }

    const raw = parseJsonResponse(response.text);
    const data = normalizeSyllabusOutput(raw);

    logGeminiEvent("info", {
      route: "extract-syllabus",
      modelId,
      pageNumber: params.pageNumber,
      finishReason,
      unitsFound: data.units.length,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
    });

    return {
      data,
      usage,
      stopReason: finishReason,
      modelId,
      fallbackUsed,
      provider: "gemini" as const,
    };
  } catch (err) {
    if (err instanceof QuotaExceededError || err instanceof ModelOverloadedError || err instanceof ModelOutputParseError) {
      throw err;
    }
    return rethrowIfQuotaError(err, {
      route: "extract-syllabus",
      modelId,
      pageNumber: params.pageNumber,
    });
  }
}

export async function extractPaperPageWithGemini(params: {
  imageBytes: Uint8Array;
  format: ImageFormat;
  paperLabel: string;
  paperType: "mid-term" | "term-end";
  pageNumber: number;
  totalPages: number;
  syllabus: Syllabus;
  previousQuestionHint?: string;
  preferFallback?: boolean;
}) {
  const primaryModel = getGeminiModelId();
  const fallbackModel = getGeminiFallbackModelId();
  const candidates =
    params.preferFallback && fallbackModel
      ? [fallbackModel, primaryModel]
      : fallbackModel
        ? [primaryModel, fallbackModel]
        : [primaryModel];

  let lastOverloaded: ModelOverloadedError | null = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const modelId = candidates[i];
    const fallbackUsed = modelId !== primaryModel;
    try {
      return await runExtractPaperPageWithModel(modelId, fallbackUsed, params);
    } catch (err) {
      if (err instanceof ModelOverloadedError && i + 1 < candidates.length) {
        lastOverloaded = err;
        logGeminiEvent("info", {
          route: "extract-paper-page",
          event: "switching_to_fallback",
          fromModel: modelId,
          toModel: candidates[i + 1],
          pageNumber: params.pageNumber,
        });
        continue;
      }
      throw err;
    }
  }
  throw lastOverloaded ?? new ModelOverloadedError("The Gemini model is temporarily busy.");
}

async function runExtractPaperPageWithModel(
  modelId: string,
  fallbackUsed: boolean,
  params: {
    imageBytes: Uint8Array;
    format: ImageFormat;
    paperLabel: string;
    paperType: "mid-term" | "term-end";
    pageNumber: number;
    totalPages: number;
    syllabus: Syllabus;
    previousQuestionHint?: string;
  },
) {
  const syllabusText = formatSyllabusCompact(params.syllabus);
  const prevNote = params.previousQuestionHint
    ? `Trailing question seen on the previous page (for cross-page OR/continuation context only): ${params.previousQuestionHint}`
    : "This is the first page (or no previous page context).";

  try {
    const thinkingConfig = buildThinkingConfig(modelId);
    const response = await getClient().models.generateContent({
      model: modelId,
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: imageFormatToMime(params.format),
                data: Buffer.from(params.imageBytes).toString("base64"),
              },
            },
            {
              text: [
                `Paper: ${params.paperLabel} (${params.paperType}) — page ${params.pageNumber} of ${params.totalPages}.`,
                prevNote,
                "",
                "Syllabus units and topics (match ONLY exact topic names when confident):",
                syllabusText || "(No syllabus topics provided — set unit and topic to null and mark status unclear.)",
                "",
                "Extract all questions visible on this page.",
              ].join("\n"),
            },
          ],
        },
      ],
      config: {
        systemInstruction: [
          "You extract exam questions from a single photo or scanned page of a university past paper.",
          "STRICT ANTI-GUESSING RULES:",
          "- Extract ONLY questions visibly printed on this page.",
          "- NEVER guess marks, question numbers, either/or pairings, unit numbers, or topics.",
          "- If marks are cropped, blurry, handwritten ambiguously, or missing, set marks: null, status: 'unclear', and add a reason to unclearReasons.",
          "- If two questions are joined by 'OR' (or choices like 1(a) OR 1(b)), give BOTH the exact same eitherOrGroup label (for example 'Q1' or 'Q3'). Otherwise set eitherOrGroup: null.",
          "- If a question appears to continue from the previous page or be cut off at the bottom (or an OR pair spans a page break), set status: 'unclear' and explain in unclearReasons.",
          "- Map unit and topic ONLY to the exact provided syllabus unit number and short topic name (under 80 characters) when clearly matched. If ambiguous or outside the syllabus, set unit and/or topic to null, status: 'unclear', and explain in unclearReasons.",
          "- Keep questionNumber and eitherOrGroup short (under 40 characters).",
          "- Output strictly JSON matching the provided schema.",
        ].join("\n"),
        responseMimeType: "application/json",
        responseJsonSchema: PAPER_JSON_SCHEMA,
        temperature: 0,
        maxOutputTokens: 8192,
        ...(thinkingConfig ? { thinkingConfig } : {}),
      },
    });

    const finishReason = response.candidates?.[0]?.finishReason ?? null;
    const usage = extractUsage(response.usageMetadata);
    if (finishReason === "MAX_TOKENS") {
      logGeminiEvent("error", {
        route: "extract-paper-page",
        modelId,
        pageNumber: params.pageNumber,
        finishReason,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      });
      throw new ModelOutputTruncatedError(
        `Page ${params.pageNumber} output was cut off (MAX_TOKENS) because this page is very dense. You can skip this page and continue, or retry with a clearer/cropped photo.`,
      );
    }

    const raw = parseJsonResponse(response.text);
    const data = normalizePaperPageOutput(raw);

    logGeminiEvent("info", {
      route: "extract-paper-page",
      modelId,
      pageNumber: params.pageNumber,
      finishReason,
      questionsFound: data.questions.length,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
    });

    return {
      data,
      usage,
      stopReason: finishReason,
      modelId,
      fallbackUsed,
      provider: "gemini" as const,
    };
  } catch (err) {
    if (err instanceof QuotaExceededError || err instanceof ModelOverloadedError || err instanceof ModelOutputParseError) {
      throw err;
    }
    return rethrowIfQuotaError(err, {
      route: "extract-paper-page",
      modelId,
      pageNumber: params.pageNumber,
    });
  }
}
