export interface RetryClassification {
  retryable: boolean;
  isQuota: boolean;
  isOverloaded: boolean;
}

export function classifyExtractionFailure(
  status: number | null,
  code?: string | null,
): RetryClassification {
  const normalizedCode = (code ?? "").toUpperCase();

  // Quota / rate-limit errors must pause immediately — never retry in a loop
  if (
    status === 429 ||
    normalizedCode === "QUOTA_EXCEEDED" ||
    normalizedCode === "RATE_LIMIT"
  ) {
    return { retryable: false, isQuota: true, isOverloaded: false };
  }

  // Deterministic user/request errors or truncation should not burn retries
  if (
    status === 400 ||
    status === 401 ||
    status === 403 ||
    status === 413 ||
    normalizedCode === "MAX_TOKENS"
  ) {
    return { retryable: false, isQuota: false, isOverloaded: false };
  }

  // Temporary server/model/output failures: retry up to 2 more times
  if (
    status === null || // network / fetch failure
    status === 408 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    normalizedCode === "MODEL_OVERLOADED" ||
    normalizedCode === "PARSE_ERROR" ||
    normalizedCode === "TIMEOUT"
  ) {
    return {
      retryable: true,
      isQuota: false,
      isOverloaded: status === 503 || normalizedCode === "MODEL_OVERLOADED",
    };
  }

  return { retryable: false, isQuota: false, isOverloaded: false };
}

export function toFriendlyExtractionError(status: number | null, serverMessage?: string | null): string {
  const msg = (serverMessage ?? "").trim();
  const looksRaw =
    msg.length > 260 ||
    msg.includes("{") ||
    msg.includes("ZodError") ||
    msg.includes("at ") ||
    msg.includes("ValidationException") ||
    msg.includes("SyntaxError");

  if (msg && !looksRaw) return msg;

  if (status === 429) {
    return "API rate limit or quota reached. Your completed pages are kept — wait a moment and click Resume.";
  }
  if (status === 503) {
    return "The AI model is temporarily busy. You can retry this page or skip it for now.";
  }
  if (status === 502) {
    return "Could not read structured output from this page. Try retrying, rotating, or skipping it.";
  }
  if (status === 408 || status === 504) {
    return "The request timed out while reading this page. Try retrying or skipping it.";
  }
  return "This page could not be extracted right now. You can retry it or skip it and continue.";
}

export interface RetryOutcome<T> {
  ok: true;
  value: T;
  attempts: number;
}

export interface RetryFailure {
  ok: false;
  error: string;
  status: number | null;
  code: string | null;
  isQuota: boolean;
  attempts: number;
}

export async function runWithPageRetry<T>(params: {
  maxRetries?: number;
  delaysMs?: number[];
  signal?: AbortSignal;
  waitFn?: (ms: number, attempt: number, isOverloaded: boolean, signal?: AbortSignal) => Promise<void>;
  execute: (attempt: number, preferFallback: boolean) => Promise<
    | { ok: true; value: T }
    | { ok: false; status: number | null; code?: string | null; error?: string | null }
  >;
}): Promise<RetryOutcome<T> | RetryFailure> {
  const maxRetries = params.maxRetries ?? 2;
  const delaysMs = params.delaysMs ?? [4000, 8000];
  let preferFallback = false;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
    if (params.signal?.aborted) {
      const err = new Error("Cancelled");
      err.name = "AbortError";
      throw err;
    }

    let result:
      | { ok: true; value: T }
      | { ok: false; status: number | null; code?: string | null; error?: string | null };

    try {
      result = await params.execute(attempt, preferFallback);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") throw err;
      result = {
        ok: false,
        status: null,
        code: "TIMEOUT",
        error: "Network error or timeout while reading this page.",
      };
    }

    if (result.ok) {
      return { ok: true, value: result.value, attempts: attempt };
    }

    const cls = classifyExtractionFailure(result.status, result.code);
    const friendly = toFriendlyExtractionError(result.status, result.error);

    if (cls.isQuota || !cls.retryable || attempt > maxRetries) {
      return {
        ok: false,
        error: friendly,
        status: result.status,
        code: result.code ?? null,
        isQuota: cls.isQuota,
        attempts: attempt,
      };
    }

    if (cls.isOverloaded) {
      preferFallback = true;
    }

    const delay = delaysMs[Math.min(attempt - 1, delaysMs.length - 1)] ?? 4000;
    if (params.waitFn) {
      await params.waitFn(delay, attempt + 1, cls.isOverloaded, params.signal);
    } else if (delay > 0) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, delay);
        const onAbort = () => {
          clearTimeout(t);
          const err = new Error("Cancelled");
          err.name = "AbortError";
          reject(err);
        };
        params.signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
  }

  return {
    ok: false,
    error: toFriendlyExtractionError(null, null),
    status: null,
    code: null,
    isQuota: false,
    attempts: maxRetries + 1,
  };
}
