export type SyllabusExitKind = "completed" | "failed" | "cancelled" | "quota";
export type QueuedBlockedReason = "failed" | "cancelled" | "quota" | null;

export interface PostSyllabusDecision {
  action: "start_papers" | "block" | "none";
  blockedReason: QueuedBlockedReason;
}

/**
 * Decides what happens to queued past-paper extraction once syllabus extraction exits.
 * Never silently starts paper extraction after a failure, cancellation, or quota stop.
 */
export function resolvePostSyllabusAction(params: {
  papersQueued: boolean;
  pendingPaperPages: number;
  exitKind: SyllabusExitKind;
}): PostSyllabusDecision {
  if (!params.papersQueued || params.pendingPaperPages <= 0) {
    return { action: "none", blockedReason: null };
  }

  if (params.exitKind === "completed") {
    return { action: "start_papers", blockedReason: null };
  }

  return {
    action: "block",
    blockedReason: params.exitKind,
  };
}

/**
 * Computes how many milliseconds to wait before starting the next AI request
 * so that pacing is enforced both within a run and across syllabus -> papers transitions.
 */
export function computePacingDelayMs(
  lastRequestFinishedAt: number | null,
  recommendedDelayMs: number,
  now: number = Date.now(),
): number {
  if (lastRequestFinishedAt === null || recommendedDelayMs <= 0) {
    return 0;
  }
  const elapsed = Math.max(0, now - lastRequestFinishedAt);
  return Math.max(0, recommendedDelayMs - elapsed);
}

export function formatQueuedBlockedMessage(params: {
  reason: Exclude<QueuedBlockedReason, null>;
  failedCount?: number;
  hasExtractedSyllabus?: boolean;
}): string {
  if (params.reason === "cancelled") {
    return params.hasExtractedSyllabus
      ? "Syllabus extraction was cancelled. Queued paper extraction was paused — retry the remaining syllabus pages, use the extracted syllabus, or continue without topic tags."
      : "Syllabus extraction was cancelled. Queued paper extraction was paused — retry syllabus extraction or continue without topic tags.";
  }
  if (params.reason === "quota") {
    return "Syllabus extraction stopped due to a rate limit or quota error. Queued paper extraction was paused so no extra requests were sent.";
  }
  const count = params.failedCount ?? 0;
  const pageWord = count === 1 ? "page" : "pages";
  if (params.hasExtractedSyllabus) {
    return count > 0
      ? `Syllabus extraction failed on ${count} ${pageWord}. Queued paper extraction was paused — retry the failed syllabus ${pageWord}, use the extracted syllabus, or continue without topic tags.`
      : "Syllabus extraction failed. Queued paper extraction was paused — retry syllabus extraction, use the extracted syllabus, or continue without topic tags.";
  }
  return count > 0
    ? `Syllabus extraction failed on ${count} ${pageWord}. Queued paper extraction was paused — retry the failed syllabus ${pageWord} or continue without topic tags.`
    : "Syllabus extraction failed. Queued paper extraction was paused — retry syllabus extraction or continue without topic tags.";
}
