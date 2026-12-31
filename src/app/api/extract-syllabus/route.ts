import { NextResponse } from "next/server";
import {
  ModelOverloadedError,
  ModelOutputTruncatedError,
  QuotaExceededError,
  extractSyllabusFromImage,
  getProviderStatus,
} from "@/lib/ai-provider";
import { ModelOutputParseError } from "@/lib/model-normalize";
import { UPLOAD_LIMITS } from "@/lib/schemas";
import {
  checkRateLimit,
  detectImageFormat,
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
    const formData = await req.formData();
    const file = formData.get("file");
    const pageNumber = Number(formData.get("pageNumber") ?? "1");
    const totalPages = Number(formData.get("totalPages") ?? "1");
    const existingUnitsSummary = String(formData.get("existingUnitsSummary") ?? "").slice(0, 4000);
    const preferFallback = formData.get("preferFallback") === "1";

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Missing image file." }, { status: 400 });
    }
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > UPLOAD_LIMITS.syllabusMaxPages) {
      return NextResponse.json({ error: "Invalid syllabus page number." }, { status: 400 });
    }
    if (!Number.isInteger(totalPages) || totalPages < 1 || totalPages > UPLOAD_LIMITS.syllabusMaxPages) {
      return NextResponse.json(
        { error: `Syllabus exceeds limit of ${UPLOAD_LIMITS.syllabusMaxPages} pages.` },
        { status: 400 },
      );
    }
    if (file.size === 0 || file.size > UPLOAD_LIMITS.apiMaxImageBytes) {
      return NextResponse.json(
        { error: `Page image exceeds ${Math.round(UPLOAD_LIMITS.apiMaxImageBytes / 1024)} KB limit.` },
        { status: 413 },
      );
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const format = detectImageFormat(bytes);
    if (!format) {
      return NextResponse.json(
        { error: "Unsupported or invalid image file. Expected JPEG, PNG, or WebP." },
        { status: 400 },
      );
    }

    const result = await extractSyllabusFromImage({
      imageBytes: bytes,
      format,
      pageNumber,
      totalPages,
      existingUnitsSummary: existingUnitsSummary || undefined,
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
      return NextResponse.json(
        { error: err.message, code: "MODEL_OVERLOADED" },
        { status: 503 },
      );
    }
    if (err instanceof ModelOutputTruncatedError) {
      return NextResponse.json(
        { error: err.message, code: "MAX_TOKENS" },
        { status: 502 },
      );
    }
    if (err instanceof ModelOutputParseError) {
      return NextResponse.json({ error: err.message, code: "PARSE_ERROR" }, { status: 502 });
    }
    const raw = err instanceof Error ? err.message : "";
    console.error(
      JSON.stringify({
        scope: "api/extract-syllabus",
        errorName: err instanceof Error ? err.name : typeof err,
        isValidationException: raw.includes("ValidationException"),
      }),
    );
    if (err instanceof Error && err.name === "ZodError") {
      return NextResponse.json(
        { error: "Could not read structured syllabus data from this page. Please retry or check image clarity/rotation." },
        { status: 502 },
      );
    }
    const status = raw.includes("ValidationException") ? 400 : 500;
    const message =
      status === 400
        ? "The model rejected this request format. Please check the image file and try again."
        : "Failed to extract syllabus page. You can skip this page and continue, or retry in a moment.";
    return NextResponse.json({ error: message }, { status });
  }
}
