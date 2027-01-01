import type { RankedTopic } from "./ranking";

export const QUICK_STUDY_HOURS = [3, 6, 12, 24] as const;

export const TIME_PLANNER_RULE_LINE =
  "Ordered by paper frequency × marks per hour. Times are estimates (~1h per 10 past-paper marks) — not a prediction of exam questions.";

/**
 * Simple transparent default study-time estimate from a topic's effective past-paper marks.
 * Roughly 1 hour per 10 marks, rounded to nearest 0.5h (min 0.5h, max 6h).
 */
export function estimateDefaultStudyHours(effectiveMarks: number): number {
  const raw = effectiveMarks > 0 ? effectiveMarks / 10 : 1;
  const rounded = Math.round(raw * 2) / 2;
  return Math.min(6, Math.max(0.5, rounded));
}

export function sanitizeStudyHours(value: number | null | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  const rounded = Math.round(value * 2) / 2;
  return Math.min(40, Math.max(0.5, rounded));
}

export function formatHoursEst(hours: number): string {
  const rounded = Math.round(hours * 10) / 10;
  return `${rounded}h`;
}

export interface PlannedTopicItem {
  topic: RankedTopic;
  estimatedHours: number;
  isCustomEstimate: boolean;
  defaultHours: number;
  marksPerHour: number;
  priorityScore: number;
}

export interface TimePlanResult {
  budgetHours: number;
  studyNow: PlannedTopicItem[];
  ifTimeRemains: PlannedTopicItem[];
  plannedHours: number;
  remainingHours: number;
  studyNowMarks: number;
  ifTimeRemainsHours: number;
  skippedDoneCount: number;
}

/**
 * Builds the deterministic "Time left" plan from currently visible/filtered topics.
 * - Skips done topics.
 * - Respects Mid-term ticks and unit/recurring filters (caller passes already-filtered topics).
 * - Uses topic.effectiveMarks so either/or choices match topic cards consistently.
 * - Ranks unfinished topics by paper frequency × marks per hour.
 */
export function buildTimePlan(params: {
  topics: RankedTopic[];
  doneTopicKeys: Set<string>;
  budgetHours: number;
  topicHoursOverrides: Record<string, number>;
}): TimePlanResult {
  const { topics, doneTopicKeys, topicHoursOverrides } = params;
  const budgetHours =
    typeof params.budgetHours === "number" && Number.isFinite(params.budgetHours) && params.budgetHours > 0
      ? Math.round(params.budgetHours * 10) / 10
      : 0;

  let skippedDoneCount = 0;
  const unfinished: PlannedTopicItem[] = [];

  for (const topic of topics) {
    if (doneTopicKeys.has(topic.key)) {
      skippedDoneCount += 1;
      continue;
    }
    const defaultHours = estimateDefaultStudyHours(topic.effectiveMarks);
    const override = topicHoursOverrides[topic.key];
    const hasOverride = typeof override === "number" && Number.isFinite(override) && override > 0;
    const estimatedHours = hasOverride ? sanitizeStudyHours(override, defaultHours) : defaultHours;
    const marksPerHour = Math.round((topic.effectiveMarks / estimatedHours) * 10) / 10;
    const priorityScore = topic.paperCount * marksPerHour;

    unfinished.push({
      topic,
      estimatedHours,
      isCustomEstimate: hasOverride,
      defaultHours,
      marksPerHour,
      priorityScore,
    });
  }

  unfinished.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    if (b.topic.paperCount !== a.topic.paperCount) return b.topic.paperCount - a.topic.paperCount;
    if (b.marksPerHour !== a.marksPerHour) return b.marksPerHour - a.marksPerHour;
    if (b.topic.effectiveMarks !== a.topic.effectiveMarks) {
      return b.topic.effectiveMarks - a.topic.effectiveMarks;
    }
    return a.topic.topic.localeCompare(b.topic.topic);
  });

  const studyNow: PlannedTopicItem[] = [];
  const ifTimeRemains: PlannedTopicItem[] = [];
  let plannedHours = 0;
  let studyNowMarks = 0;
  let ifTimeRemainsHours = 0;

  for (const item of unfinished) {
    if (budgetHours > 0 && plannedHours + item.estimatedHours <= budgetHours + 1e-9) {
      studyNow.push(item);
      plannedHours = Math.round((plannedHours + item.estimatedHours) * 100) / 100;
      studyNowMarks += item.topic.effectiveMarks;
    } else {
      ifTimeRemains.push(item);
      ifTimeRemainsHours = Math.round((ifTimeRemainsHours + item.estimatedHours) * 100) / 100;
    }
  }

  const remainingHours = Math.max(0, Math.round((budgetHours - plannedHours) * 10) / 10);

  return {
    budgetHours,
    studyNow,
    ifTimeRemains,
    plannedHours,
    remainingHours,
    studyNowMarks,
    ifTimeRemainsHours,
    skippedDoneCount,
  };
}
