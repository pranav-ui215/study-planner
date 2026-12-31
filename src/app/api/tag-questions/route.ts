import { NextResponse } from "next/server";
import {
  ModelOverloadedError,
  ModelOutputTruncatedError,
  QuotaExceededError,
  getProviderStatus,
  tagQuestionsToSyllabus,
} from "@/lib/ai-provider";
import { ModelOutputParseError } from "@/lib/model-normalize";
import { TagQuestionsRequestSchema } from "@/lib/schemas";
import {
  checkRateLimit,
  getClientIp,
  isUploadsEnabled,
  verifySameOrigin,
} from "@/lib/security";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!isUploadsEnabled()) {
    return NextResponse.json(
      { error: "Uploads are temporarily disabled by the administrator." },
      { status: 503 },
    );
  }

  if (!verifySameOrigin(req)) {
    return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  }

  const providerStatus = getProviderStatus();
  if (!providerStatus.configured) {
    return NextResponse.json(
      { error: "AI model is not configured yet. Try the sample dataset while setup completes." },
      { status: 503 },
    );
  }

  const rate = checkRateLimit(getClientIp(req));
  if (!rate.allowed) {
    return NextResponse.json(
      { error: rate.reason, code: "RATE_LIMIT", retryAfterSec: rate.retryAfterSec },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  try {
    const body = await req.json().catch(() => null);
    const parsed = TagQuestionsRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid question tagging request." },
        { status: 400 },
      );
    }

    if (parsed.data.syllabus.units.length === 0) {
      return NextResponse.json(
        { error: "Syllabus has no units yet. Extract a syllabus first." },
        { status: 400 },
      );
    }

    const preferFallback = Boolean((body as { preferFallback?: unknown } | null)?.preferFallback);
    const result = await tagQuestionsToSyllabus({
      questions: parsed.data.questions,
      syllabus: parsed.data.syllabus,
      preferFallback,
    });

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof QuotaExceededError) {
      return NextResponse.json(
        { error: err.message, code: "QUOTA_EXCEEDED", retryAfterSec: err.retryAfterSec },
        { status: 429, headers: { "Retry-After": String(err.retryAfterSec) } },
      );
    }
    if (err instanceof ModelOverloadedError) {
      return NextResponse.json({ error: err.message, code: "MODEL_OVERLOADED" }, { status: 503 });
    }
    if (err instanceof ModelOutputTruncatedError) {
      return NextResponse.json({ error: err.message, code: "MAX_TOKENS" }, { status: 502 });
    }
    if (err instanceof ModelOutputParseError) {
      return NextResponse.json({ error: err.message, code: "PARSE_ERROR" }, { status: 502 });
    }
    console.error(
      JSON.stringify({
        scope: "api/tag-questions",
        errorName: err instanceof Error ? err.name : typeof err,
      }),
    );
    return NextResponse.json(
      { error: "Failed to tag questions with syllabus topics. Please retry in a moment." },
      { status: 500 },
    );
  }
}
