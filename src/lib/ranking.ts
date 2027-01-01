import { computeTopicEffectiveMarks } from "./or-grouping";
import { evaluatePaperSubjectMismatch } from "./subject-match";
import {
  type ExamMode,
  type PaperItem,
  type QuestionRecord,
  type Syllabus,
  topicKey,
} from "./schemas";

export type RankingSourceMode =
  | "mid-term-papers"
  | "term-end-fallback"
  | "term-end-papers"
  | "all-papers"
  | "empty";

export interface RankedTopic {
  key: string;
  unit: number | null;
  topic: string;
  paperCount: number;
  totalPapersInScope: number;
  effectiveMarks: number;
  rawMarks: number;
  hasMissingMarks: boolean;
  questionCount: number;
  unclearCount: number;
  questions: QuestionRecord[];
  paperLabels: string[];
}

export interface RankingResult {
  sourceMode: RankingSourceMode;
  totalPapersInScope: number;
  scopedPaperLabels: string[];
  topics: RankedTopic[];
  unassignedQuestions: QuestionRecord[];
  excludedCount: number;
  hiddenTopicCount: number;
  excludedMismatchedPaperIds: string[];
  fallbackNotice: string | null;
}

export function computeTopicRankings(params: {
  syllabus: Syllabus | null;
  papers: PaperItem[];
  questions: QuestionRecord[];
  examMode: ExamMode;
  coveredTopicKeys: Set<string>;
  includeMidTermInTermEnd: boolean;
  sortBy: "papers" | "marks";
}): RankingResult {
  const { syllabus, papers, questions, examMode, coveredTopicKeys, includeMidTermInTermEnd, sortBy } =
    params;

  // Exclude papers flagged as a possible wrong subject until the user explicitly chooses "Keep anyway".
  const questionsByPaper = new Map<string, QuestionRecord[]>();
  for (const q of questions) {
    let list = questionsByPaper.get(q.paperId);
    if (!list) {
      list = [];
      questionsByPaper.set(q.paperId, list);
    }
    list.push(q);
  }
  const excludedMismatchedSet = new Set<string>();
  for (const p of papers) {
    const check = evaluatePaperSubjectMismatch({
      paper: p,
      syllabus,
      paperQuestions: questionsByPaper.get(p.id) ?? [],
    });
    if (check.excluded) {
      excludedMismatchedSet.add(p.id);
    }
  }
  const eligiblePapers = papers.filter((p) => !excludedMismatchedSet.has(p.id));
  const excludedMismatchedPaperIds = Array.from(excludedMismatchedSet);

  const midTermPapers = eligiblePapers.filter((p) => p.paperType === "mid-term");
  const termEndPapers = eligiblePapers.filter((p) => p.paperType === "term-end");

  let scopedPapers: PaperItem[] = [];
  let sourceMode: RankingSourceMode = "empty";
  let fallbackNotice: string | null = null;
  let filterToCovered = false;
  const hasSyllabus = Boolean(syllabus && syllabus.units.length > 0);

  if (examMode === "mid-term") {
    if (midTermPapers.length > 0) {
      scopedPapers = midTermPapers;
      sourceMode = "mid-term-papers";
      // In Mid-term mode, respect Syllabus checkboxes even for mid-term papers.
      filterToCovered = hasSyllabus;
    } else if (termEndPapers.length > 0) {
      scopedPapers = termEndPapers;
      sourceMode = "term-end-fallback";
      filterToCovered = true;
      fallbackNotice =
        "No Mid-term papers uploaded yet. Showing rankings from Term-end papers filtered to your ticked covered topics.";
    }
  } else {
    // Term-end mode always ignores Mid-term topic ticks.
    if (includeMidTermInTermEnd) {
      scopedPapers = eligiblePapers;
      sourceMode = eligiblePapers.length > 0 ? "all-papers" : "empty";
    } else {
      scopedPapers = termEndPapers;
      sourceMode = termEndPapers.length > 0 ? "term-end-papers" : "empty";
    }
  }

  if (scopedPapers.length === 0) {
    return {
      sourceMode: "empty",
      totalPapersInScope: 0,
      scopedPaperLabels: [],
      topics: [],
      unassignedQuestions: [],
      excludedCount: questions.length,
      hiddenTopicCount: 0,
      excludedMismatchedPaperIds,
      fallbackNotice,
    };
  }

  const scopedPaperIds = new Set(scopedPapers.map((p) => p.id));
  const candidates = questions.filter((q) => scopedPaperIds.has(q.paperId));

  // Separate unassigned questions FIRST so they always appear only in Unassigned
  // (never inside a ranked topic, and never silently hidden by Mid-term ticks).
  const unassignedQuestions: QuestionRecord[] = [];
  const assignedCandidates: QuestionRecord[] = [];
  for (const q of candidates) {
    if (q.unit === null || !q.topic?.trim()) {
      unassignedQuestions.push(q);
    } else {
      assignedCandidates.push(q);
    }
  }

  const assignedQuestions: QuestionRecord[] = [];
  const hiddenTopicKeys = new Set<string>();
  let excludedCount = 0;

  for (const q of assignedCandidates) {
    const key = topicKey(q.unit, q.topic);
    if (filterToCovered && !coveredTopicKeys.has(key)) {
      hiddenTopicKeys.add(key);
      excludedCount += 1;
    } else {
      assignedQuestions.push(q);
    }
  }
  const hiddenTopicCount = hiddenTopicKeys.size;

  // Group assigned questions by topicKey
  const byTopic = new Map<
    string,
    {
      unit: number | null;
      topic: string;
      questions: QuestionRecord[];
      paperIds: Set<string>;
      paperLabels: Set<string>;
      rawMarks: number;
      hasMissingMarks: boolean;
      unclearCount: number;
    }
  >();

  for (const q of assignedQuestions) {
    const key = topicKey(q.unit, q.topic);
    let entry = byTopic.get(key);
    if (!entry) {
      entry = {
        unit: q.unit,
        topic: q.topic!.trim(),
        questions: [],
        paperIds: new Set(),
        paperLabels: new Set(),
        rawMarks: 0,
        hasMissingMarks: false,
        unclearCount: 0,
      };
      byTopic.set(key, entry);
    }

    entry.questions.push(q);
    entry.paperIds.add(q.paperId);
    entry.paperLabels.add(q.paperLabel);
    if (q.marks === null) {
      entry.hasMissingMarks = true;
    } else {
      entry.rawMarks += q.marks;
    }
    if (q.status === "unclear") {
      entry.unclearCount += 1;
    }
  }

  // Compute effective marks per topic, supporting grouped alternatives like Q3 (a)+(b) OR (c)
  // (sum within the same branch, then take the max single branch per OR group so marks count once).
  const topics: RankedTopic[] = Array.from(byTopic.entries()).map(([key, entry]) => {
    const effectiveMarks = computeTopicEffectiveMarks(entry.questions);

    return {
      key,
      unit: entry.unit,
      topic: entry.topic,
      paperCount: entry.paperIds.size,
      totalPapersInScope: scopedPapers.length,
      effectiveMarks,
      rawMarks: entry.rawMarks,
      hasMissingMarks: entry.hasMissingMarks,
      questionCount: entry.questions.length,
      unclearCount: entry.unclearCount,
      questions: entry.questions,
      paperLabels: Array.from(entry.paperLabels),
    };
  });

  topics.sort((a, b) => {
    if (sortBy === "marks") {
      if (b.effectiveMarks !== a.effectiveMarks) return b.effectiveMarks - a.effectiveMarks;
      if (b.paperCount !== a.paperCount) return b.paperCount - a.paperCount;
      return b.rawMarks - a.rawMarks;
    }
    if (b.paperCount !== a.paperCount) return b.paperCount - a.paperCount;
    if (b.effectiveMarks !== a.effectiveMarks) return b.effectiveMarks - a.effectiveMarks;
    return b.rawMarks - a.rawMarks;
  });

  return {
    sourceMode,
    totalPapersInScope: scopedPapers.length,
    scopedPaperLabels: scopedPapers.map((p) => p.label),
    topics,
    unassignedQuestions,
    excludedCount,
    hiddenTopicCount,
    excludedMismatchedPaperIds,
    fallbackNotice,
  };
}

/**
 * Decides the exam mode after papers are added.
 * Never overrides a manual user selection, and keeps the current mode if papers are mixed.
 */
export function resolveAutoExamMode(params: {
  papers: Array<{ paperType: "mid-term" | "term-end" }>;
  currentMode: ExamMode;
  hasManualChoice: boolean;
}): ExamMode {
  if (params.hasManualChoice || params.papers.length === 0) {
    return params.currentMode;
  }
  const firstType = params.papers[0].paperType;
  const allSame = params.papers.every((p) => p.paperType === firstType);
  return allSame ? firstType : params.currentMode;
}

/**
 * Builds a plain-English summary shown under the Study map heading stating which exam
 * it is for and which papers it uses (e.g. "Term-end map from 2 term-end papers").
 */
export function formatStudyMapSummary(params: {
  examMode: ExamMode;
  sourceMode: RankingSourceMode;
  totalPapersInScope: number;
  midTermPaperCount?: number;
  termEndPaperCount?: number;
}): string {
  const { examMode, sourceMode, totalPapersInScope } = params;
  const examLabel = examMode === "mid-term" ? "Mid-term" : "Term-end";
  const paperWord = totalPapersInScope === 1 ? "paper" : "papers";

  if (sourceMode === "empty" || totalPapersInScope === 0) {
    return `${examLabel} map — no matching papers yet`;
  }
  if (sourceMode === "term-end-papers") {
    return `Term-end map from ${totalPapersInScope} term-end ${paperWord}`;
  }
  if (sourceMode === "mid-term-papers") {
    return `Mid-term map from ${totalPapersInScope} mid-term ${paperWord}`;
  }
  if (sourceMode === "term-end-fallback") {
    return `Mid-term map from ${totalPapersInScope} term-end ${paperWord} (filtered to covered topics)`;
  }

  // sourceMode === "all-papers"
  const m = params.midTermPaperCount ?? 0;
  const t = params.termEndPaperCount ?? 0;
  if (m > 0 && t > 0) {
    return `${examLabel} map from ${t} term-end and ${m} mid-term ${totalPapersInScope === 1 ? "paper" : "papers"}`;
  }
  if (t > 0) {
    return `${examLabel} map from ${t} term-end ${t === 1 ? "paper" : "papers"}`;
  }
  if (m > 0) {
    return `${examLabel} map from ${m} mid-term ${m === 1 ? "paper" : "papers"}`;
  }
  return `${examLabel} map from ${totalPapersInScope} ${paperWord}`;
}
