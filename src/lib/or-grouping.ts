import type { QuestionRecord } from "./schemas";

/**
 * Normalizes an either/or group label so variants like "3", "q3", "Q 3" match as "Q3".
 */
export function canonicalizeOrGroup(label: string | null | undefined): string | null {
  const cleaned = (label ?? "").trim();
  if (!cleaned) return null;
  const qMatch = cleaned.match(/^q(?:uestion)?\s*(\d+)/i);
  if (qMatch) return `Q${qMatch[1]}`;
  const numMatch = cleaned.match(/^(\d+)$/);
  if (numMatch) return `Q${numMatch[1]}`;
  return cleaned.replace(/\s+/g, " ").toUpperCase();
}

/**
 * Normalizes an either/or branch label like "a", "branch A", "1" -> "A", "1".
 */
export function canonicalizeOrBranch(branch: string | null | undefined): string | null {
  const cleaned = (branch ?? "").trim();
  if (!cleaned) return null;
  const branchMatch = cleaned.match(/^(?:branch|option|alt(?:ernative)?)\s*([a-z0-9]+)$/i);
  if (branchMatch) return branchMatch[1].toUpperCase();
  return cleaned.replace(/\s+/g, "").toUpperCase();
}

/**
 * Extracts the top-level question stem from a question number label.
 * e.g. "Q3(a)" -> "Q3", "3 (b)" -> "Q3", "Q10" -> "Q10".
 */
export function extractQuestionStem(questionNumber: string | null | undefined): string | null {
  const cleaned = (questionNumber ?? "").trim();
  if (!cleaned) return null;
  const match = cleaned.match(/^(?:q(?:uestion)?\.?\s*)?(\d+)/i);
  return match ? `Q${match[1]}` : null;
}

/**
 * Computes effective marks for a single topic across a set of its questions,
 * properly supporting grouped alternatives such as Q3 (a)+(b) OR (c):
 * - Questions with no eitherOrGroup add directly.
 * - Questions sharing (paperId, eitherOrGroup, eitherOrBranch) SUM within that branch.
 * - Across different branches of the same (paperId, eitherOrGroup), take the MAX single-branch total.
 * - Legacy questions with eitherOrGroup but no eitherOrBranch act as separate branches (max once).
 */
export function computeTopicEffectiveMarks(questions: QuestionRecord[]): number {
  let effectiveMarks = 0;
  // groupKey -> Map<branchKey, summedMarksForTopicOnThatBranch>
  const groups = new Map<string, Map<string, number>>();

  questions.forEach((q, idx) => {
    const marks = q.marks ?? 0;
    const canonGroup = canonicalizeOrGroup(q.eitherOrGroup);
    if (!canonGroup) {
      effectiveMarks += marks;
      return;
    }

    const groupKey = `${q.paperId}::${canonGroup}`;
    let branchMap = groups.get(groupKey);
    if (!branchMap) {
      branchMap = new Map();
      groups.set(groupKey, branchMap);
    }

    const canonBranch = canonicalizeOrBranch(q.eitherOrBranch);
    // Without an explicit branch label, treat each question as its own alternative branch
    // so simple pairs like Q1(a) OR Q1(b) without branch labels never double-count.
    const branchKey = canonBranch ? `B:${canonBranch}` : `Q:${q.id || idx}`;
    branchMap.set(branchKey, (branchMap.get(branchKey) ?? 0) + marks);
  });

  for (const branchMap of groups.values()) {
    let maxBranch = 0;
    for (const total of branchMap.values()) {
      if (total > maxBranch) maxBranch = total;
    }
    effectiveMarks += maxBranch;
  }

  return effectiveMarks;
}

/**
 * Links either/or alternatives that span a page break inside the same paper.
 * Retroactively attaches matching trailing questions from the previous page to the same
 * eitherOrGroup (and branch "A") when the next page begins with the continuing alternative
 * (or when the previous page ended with a trailing OR).
 */
export function linkCrossPageOrAlternatives<
  T extends Pick<QuestionRecord, "questionNumber" | "eitherOrGroup" | "eitherOrBranch" | "text">,
>(params: {
  previousPageQuestions: T[];
  newPageQuestions: T[];
  prevTrailingOrPending?: boolean;
  newPageStartsWithOr?: boolean;
}): {
  updatedPrevious: T[];
  updatedNew: T[];
  linkedGroup: string | null;
} {
  const prev = params.previousPageQuestions.map((q) => ({ ...q }));
  const next = params.newPageQuestions.map((q) => ({ ...q }));

  if (prev.length === 0 || next.length === 0) {
    return { updatedPrevious: prev, updatedNew: next, linkedGroup: null };
  }

  const lastPrev = prev[prev.length - 1];
  const firstNext = next[0];

  const prevStem = extractQuestionStem(lastPrev.questionNumber);
  const nextStem = extractQuestionStem(firstNext.questionNumber);
  const prevGroup = canonicalizeOrGroup(lastPrev.eitherOrGroup);
  const nextGroup = canonicalizeOrGroup(firstNext.eitherOrGroup);
  const startsWithOrWord =
    Boolean(params.newPageStartsWithOr) || /^\s*(?:\(\s*or\s*\)|or\b[:.\-]?)/i.test(firstNext.text);

  const shouldLink =
    Boolean(params.prevTrailingOrPending) ||
    startsWithOrWord ||
    (nextGroup !== null && prevGroup !== null && nextGroup === prevGroup) ||
    (nextGroup !== null && prevStem !== null && nextGroup === prevStem) ||
    (prevGroup !== null && nextStem !== null && prevGroup === nextStem);

  if (!shouldLink) {
    return { updatedPrevious: prev, updatedNew: next, linkedGroup: null };
  }

  const groupLabel = prevGroup ?? nextGroup ?? prevStem ?? nextStem;
  if (!groupLabel) {
    return { updatedPrevious: prev, updatedNew: next, linkedGroup: null };
  }

  // Retroactively tag trailing contiguous questions on the previous page that share this stem/group
  for (let i = prev.length - 1; i >= 0; i -= 1) {
    const item = prev[i];
    const stem = extractQuestionStem(item.questionNumber);
    const grp = canonicalizeOrGroup(item.eitherOrGroup);
    if (grp === groupLabel || stem === groupLabel) {
      item.eitherOrGroup = groupLabel;
      if (!item.eitherOrBranch) item.eitherOrBranch = "A";
    } else {
      break;
    }
  }

  // Tag leading contiguous questions on the new page that share this stem/group (or the very first item if trailing OR)
  for (let i = 0; i < next.length; i += 1) {
    const item = next[i];
    const stem = extractQuestionStem(item.questionNumber);
    const grp = canonicalizeOrGroup(item.eitherOrGroup);
    const matchesFirstFallback = i === 0 && (Boolean(params.prevTrailingOrPending) || startsWithOrWord);
    if (grp === groupLabel || stem === groupLabel || matchesFirstFallback) {
      item.eitherOrGroup = groupLabel;
      if (!item.eitherOrBranch) item.eitherOrBranch = "B";
    } else {
      break;
    }
  }

  return { updatedPrevious: prev, updatedNew: next, linkedGroup: groupLabel };
}

/**
 * Formats a concise badge label for an either/or question chip (e.g. "Q3-A OR" or "Q1 OR").
 */
export function formatOrChipLabel(
  eitherOrGroup: string | null | undefined,
  eitherOrBranch: string | null | undefined,
): string | null {
  const grp = (eitherOrGroup ?? "").trim();
  if (!grp) return null;
  const br = (eitherOrBranch ?? "").trim();
  return br ? `${grp}-${br} OR` : `${grp} OR`;
}

/**
 * Builds a rich trailing-question summary from the previous page of the same paper
 * so cross-page grouped alternatives (e.g. Q3(a)+(b) at bottom of p.1, OR Q3(c) at top of p.2)
 * are clearly communicated to the model.
 */
export function buildPreviousPageHint(
  prevPageQuestions: Array<
    Pick<QuestionRecord, "questionNumber" | "text" | "eitherOrGroup" | "eitherOrBranch">
  >,
  trailingOrPending: boolean,
): string {
  if (prevPageQuestions.length === 0) return "";
  const last = prevPageQuestions[prevPageQuestions.length - 1];
  const lastStem = extractQuestionStem(last.questionNumber);
  const lastGroup = canonicalizeOrGroup(last.eitherOrGroup);

  const trailingGroup: typeof prevPageQuestions = [];
  for (let i = prevPageQuestions.length - 1; i >= 0; i -= 1) {
    const item = prevPageQuestions[i];
    const stem = extractQuestionStem(item.questionNumber);
    const grp = canonicalizeOrGroup(item.eitherOrGroup);
    if (
      i === prevPageQuestions.length - 1 ||
      (lastGroup && grp === lastGroup) ||
      (lastStem && stem === lastStem)
    ) {
      trailingGroup.unshift(item);
    } else {
      break;
    }
  }

  const lines = trailingGroup.map(
    (q) =>
      `${q.questionNumber ?? "?"}: ${q.text.slice(0, 120)} (eitherOrGroup: ${q.eitherOrGroup ?? "none"}, eitherOrBranch: ${q.eitherOrBranch ?? "none"})`,
  );
  const pendingNote = trailingOrPending
    ? "\nNOTE: The previous page ended with 'OR' awaiting its alternative at the top of THIS page."
    : "";
  return `${lines.join(" | ")}${pendingNote}`.slice(0, 490);
}
