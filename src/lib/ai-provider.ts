import {
  extractPaperPageFromImage as extractPaperWithBedrock,
  extractSyllabusFromImage as extractSyllabusWithBedrock,
  getConfiguredModelId as getBedrockModelId,
  tagQuestionsFromSyllabus as tagQuestionsWithBedrock,
} from "./bedrock";
import {
  ModelOverloadedError,
  ModelOutputTruncatedError,
  QuotaExceededError,
  extractPaperPageWithGemini,
  extractSyllabusWithGemini,
  getGeminiModelId,
  isGeminiConfigured,
  tagQuestionsWithGemini,
} from "./gemini";
import type { Syllabus } from "./schemas";
import type { ImageFormat } from "./security";

export type AiProviderName = "gemini" | "bedrock";

export { ModelOverloadedError, ModelOutputTruncatedError, QuotaExceededError };

export function getActiveProvider(): AiProviderName {
  const configured = (process.env.AI_PROVIDER ?? "gemini").trim().toLowerCase();
  if (configured === "bedrock") return "bedrock";
  return "gemini";
}

export function getProviderStatus(): {
  provider: AiProviderName;
  configured: boolean;
  modelLabel: string;
  recommendedDelayMs: number;
} {
  const provider = getActiveProvider();
  if (provider === "bedrock") {
    const modelId = getBedrockModelId();
    return {
      provider: "bedrock",
      configured: Boolean(modelId),
      modelLabel: modelId ? `Amazon Bedrock (${modelId})` : "Amazon Bedrock (not configured)",
      recommendedDelayMs: 0,
    };
  }

  const modelId = getGeminiModelId();
  // Pace requests to stay safely within free-tier RPM limits (~15 RPM for Flash-Lite -> ~4.5s spacing;
  // ~5 RPM for non-lite Flash -> ~13s spacing).
  const recommendedDelayMs = /flash-lite/i.test(modelId) ? 4500 : 13000;
  return {
    provider: "gemini",
    configured: isGeminiConfigured(),
    modelLabel: `Google Gemini (${modelId})`,
    recommendedDelayMs,
  };
}

export async function extractSyllabusFromImage(params: {
  imageBytes: Uint8Array;
  format: ImageFormat;
  pageNumber: number;
  totalPages: number;
  existingUnitsSummary?: string;
  preferFallback?: boolean;
}) {
  if (getActiveProvider() === "bedrock") {
    const res = await extractSyllabusWithBedrock(params);
    return { ...res, fallbackUsed: false, provider: "bedrock" as const };
  }
  return extractSyllabusWithGemini(params);
}

export async function extractPaperPageFromImage(params: {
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
  if (getActiveProvider() === "bedrock") {
    const res = await extractPaperWithBedrock(params);
    return { ...res, fallbackUsed: false, provider: "bedrock" as const };
  }
  return extractPaperPageWithGemini(params);
}

export async function tagQuestionsToSyllabus(params: {
  questions: Array<{ id: string; text: string }>;
  syllabus: Syllabus;
  preferFallback?: boolean;
}) {
  if (getActiveProvider() === "bedrock") {
    const res = await tagQuestionsWithBedrock(params);
    return { ...res, fallbackUsed: false, provider: "bedrock" as const };
  }
  return tagQuestionsWithGemini(params);
}
