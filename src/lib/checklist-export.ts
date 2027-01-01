import type { RankedTopic, RankingResult } from "./ranking";
import { formatStudyMapSummary } from "./ranking";
import type { ExamMode } from "./schemas";
import {
  TIME_PLANNER_RULE_LINE,
  type TimePlanResult,
  formatHoursEst,
} from "./time-planner";

export interface ChecklistExportParams {
  examMode: ExamMode;
  result: RankingResult;
  topics: RankedTopic[];
  doneTopicKeys: Set<string>;
  selectedUnits: number[];
  minTwoPapersOnly: boolean;
  sortBy: "papers" | "marks";
  midTermPaperCount?: number;
  termEndPaperCount?: number;
  timePlan?: TimePlanResult | null;
}

export const CHECKLIST_DISCLAIMER =
  "Note: Based on past papers only — this is not a prediction of future exam questions.";

export function formatActiveFiltersText(params: {
  selectedUnits: number[];
  minTwoPapersOnly: boolean;
  sortBy: "papers" | "marks";
}): string {
  const parts: string[] = [];
  if (params.selectedUnits.length > 0) {
    const sorted = [...params.selectedUnits].sort((a, b) => a - b);
    parts.push(sorted.map((u) => `Unit ${u}`).join(", "));
  } else {
    parts.push("All units");
  }
  if (params.minTwoPapersOnly) {
    parts.push("Asked in 2+ papers");
  }
  parts.push(params.sortBy === "marks" ? "Sorted by marks" : "Sorted by papers");
  return parts.join(" · ");
}

/**
 * Generates a plain-text Markdown checklist from the ranked study map.
 * Intentionally excludes full question text, images, and filenames.
 */
export function buildChecklistText(params: ChecklistExportParams): string {
  const examLabel = params.examMode === "mid-term" ? "Mid-term" : "Term-end";
  const summary = formatStudyMapSummary({
    examMode: params.examMode,
    sourceMode: params.result.sourceMode,
    totalPapersInScope: params.result.totalPapersInScope,
    midTermPaperCount: params.midTermPaperCount,
    termEndPaperCount: params.termEndPaperCount,
  });
  const filtersText = formatActiveFiltersText({
    selectedUnits: params.selectedUnits,
    minTwoPapersOnly: params.minTwoPapersOnly,
    sortBy: params.sortBy,
  });

  const doneCount = params.topics.filter((t) => params.doneTopicKeys.has(t.key)).length;
  const totalMarks = params.topics.reduce((sum, t) => sum + t.effectiveMarks, 0);
  const doneMarks = params.topics
    .filter((t) => params.doneTopicKeys.has(t.key))
    .reduce((sum, t) => sum + t.effectiveMarks, 0);

  const lines: string[] = [
    `Study Planner — ${examLabel} Checklist`,
    summary,
    `Filters: ${filtersText}`,
    `Progress: ${doneCount} of ${params.topics.length} topics done · ${doneMarks} / ${totalMarks} past-paper marks`,
    "",
  ];

  if (params.topics.length === 0) {
    lines.push("(No ranked topics match the current filters.)");
  } else {
    params.topics.forEach((topic, idx) => {
      const checked = params.doneTopicKeys.has(topic.key) ? "x" : " ";
      const unitLabel = topic.unit !== null ? `Unit ${topic.unit}` : "Unit unassigned";
      const paperWord = topic.totalPapersInScope === 1 ? "paper" : "papers";
      const marksStr = `${topic.effectiveMarks}${topic.hasMissingMarks ? "+" : ""} marks`;
      lines.push(
        `- [${checked}] ${idx + 1}. ${topic.topic} (${unitLabel}) — asked in ${topic.paperCount} of ${topic.totalPapersInScope} ${paperWord} · ${marksStr}`,
      );
    });
  }

  if (params.timePlan && params.timePlan.budgetHours > 0) {
    const tp = params.timePlan;
    lines.push(
      "",
      `Time left plan — ${formatHoursEst(tp.budgetHours)} available (estimates only)`,
      TIME_PLANNER_RULE_LINE,
      "",
      `Study now (~${formatHoursEst(tp.plannedHours)} est.):`,
    );
    if (tp.studyNow.length === 0) {
      lines.push("- (No unfinished topics fit inside this time budget.)");
    } else {
      tp.studyNow.forEach((item, idx) => {
        const unitLabel = item.topic.unit !== null ? `Unit ${item.topic.unit}` : "Unit unassigned";
        const paperWord = item.topic.totalPapersInScope === 1 ? "paper" : "papers";
        lines.push(
          `- [ ] ${idx + 1}. ${item.topic.topic} (${unitLabel}) — asked in ${item.topic.paperCount} of ${item.topic.totalPapersInScope} ${paperWord} · ${item.topic.effectiveMarks}${item.topic.hasMissingMarks ? "+" : ""} marks · ~${formatHoursEst(item.estimatedHours)} est. (${item.marksPerHour} m/h)`,
        );
      });
    }
    if (tp.ifTimeRemains.length > 0) {
      lines.push("", "If time remains:");
      tp.ifTimeRemains.forEach((item, idx) => {
        const unitLabel = item.topic.unit !== null ? `Unit ${item.topic.unit}` : "Unit unassigned";
        const paperWord = item.topic.totalPapersInScope === 1 ? "paper" : "papers";
        lines.push(
          `- [ ] ${idx + 1}. ${item.topic.topic} (${unitLabel}) — asked in ${item.topic.paperCount} of ${item.topic.totalPapersInScope} ${paperWord} · ${item.topic.effectiveMarks}${item.topic.hasMissingMarks ? "+" : ""} marks · ~${formatHoursEst(item.estimatedHours)} est. (${item.marksPerHour} m/h)`,
        );
      });
    }
  }

  lines.push("", CHECKLIST_DISCLAIMER);
  return lines.join("\n");
}
