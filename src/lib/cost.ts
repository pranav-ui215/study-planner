import type { TokenUsage } from "./schemas";

// Approximate ap-south-1 on-demand rates for Amazon Nova Lite (used when AI_PROVIDER=bedrock)
export const NOVA_LITE_APPROX_RATES = {
  inputPerMillionUsd: 0.071,
  outputPerMillionUsd: 0.284,
} as const;

export function estimateCostUsd(usage: TokenUsage, provider: "gemini" | "bedrock" = "gemini"): number {
  if (provider === "gemini") {
    // Running on Google AI Studio free tier
    return 0;
  }
  const inputCost = (usage.inputTokens / 1_000_000) * NOVA_LITE_APPROX_RATES.inputPerMillionUsd;
  const outputCost = (usage.outputTokens / 1_000_000) * NOVA_LITE_APPROX_RATES.outputPerMillionUsd;
  return inputCost + outputCost;
}

export function formatUsd(amount: number, provider: "gemini" | "bedrock" = "gemini"): string {
  if (provider === "gemini") return "$0.00 (free tier)";
  if (amount === 0) return "$0.00";
  if (amount < 0.001) return `<$0.001`;
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(3)}`;
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}
