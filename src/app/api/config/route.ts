import { NextResponse } from "next/server";
import { getProviderStatus } from "@/lib/ai-provider";
import { UPLOAD_LIMITS } from "@/lib/schemas";
import { isUploadsEnabled } from "@/lib/security";

export const dynamic = "force-dynamic";

export async function GET() {
  const status = getProviderStatus();
  return NextResponse.json({
    uploadsEnabled: isUploadsEnabled(),
    modelConfigured: status.configured,
    provider: status.provider,
    modelLabel: status.modelLabel,
    recommendedDelayMs: status.recommendedDelayMs,
    limits: {
      syllabusMaxFileBytes: UPLOAD_LIMITS.syllabusMaxFileBytes,
      syllabusMaxPages: UPLOAD_LIMITS.syllabusMaxPages,
      maxPapers: UPLOAD_LIMITS.maxPapers,
      maxTotalPaperPages: UPLOAD_LIMITS.maxTotalPaperPages,
      paperMaxFileBytes: UPLOAD_LIMITS.paperMaxFileBytes,
      apiMaxImageBytes: UPLOAD_LIMITS.apiMaxImageBytes,
    },
  });
}
