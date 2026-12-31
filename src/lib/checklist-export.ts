import type { RankedTopic, RankingResult } from "./ranking";
import { formatStudyMapSummary } from "./ranking";
import type { ExamMode } from "./schemas";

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

  lines.push("", CHECKLIST_DISCLAIMER);
  return lines.join("\n");
}
