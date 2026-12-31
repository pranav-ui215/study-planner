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
  excludedCount: number;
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
  const { papers, questions, examMode, coveredTopicKeys, includeMidTermInTermEnd, sortBy } = params;

  const midTermPapers = papers.filter((p) => p.paperType === "mid-term");
  const termEndPapers = papers.filter((p) => p.paperType === "term-end");

  let scopedPapers: PaperItem[] = [];
  let sourceMode: RankingSourceMode = "empty";
  let fallbackNotice: string | null = null;
  let filterToCovered = false;

  if (examMode === "mid-term") {
    if (midTermPapers.length > 0) {
      scopedPapers = midTermPapers;
      sourceMode = "mid-term-papers";
    } else if (termEndPapers.length > 0) {
      scopedPapers = termEndPapers;
      sourceMode = "term-end-fallback";
      filterToCovered = true;
      fallbackNotice =
        "No Mid-term papers uploaded yet. Showing rankings from Term-end papers filtered to your ticked covered topics.";
    }
  } else {
    if (includeMidTermInTermEnd) {
      scopedPapers = papers;
      sourceMode = papers.length > 0 ? "all-papers" : "empty";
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
      excludedCount: questions.length,
      fallbackNotice,
    };
  }

  const scopedPaperIds = new Set(scopedPapers.map((p) => p.id));
  const candidates = questions.filter((q) => scopedPaperIds.has(q.paperId));

  const includedQuestions = filterToCovered
    ? candidates.filter((q) => coveredTopicKeys.has(topicKey(q.unit, q.topic)))
    : candidates;

  const excludedCount = candidates.length - includedQuestions.length;

  // Group by topicKey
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

  for (const q of includedQuestions) {
    const key = topicKey(q.unit, q.topic);
    let entry = byTopic.get(key);
    if (!entry) {
      entry = {
        unit: q.unit,
        topic: q.topic?.trim() || "Unassigned / Needs Review",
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

  // Compute effective marks per topic, avoiding double-counting either/or pairs within the same paper.
  // For questions without an eitherOrGroup, marks add directly.
  // For questions sharing (paperId, eitherOrGroup), each topic takes the max marks sum it can achieve on a single branch
  // — approximated safely as max marks among this topic's questions in that OR group (so two 10m options of the same topic count as 10m, not 20m).
  const topics: RankedTopic[] = Array.from(byTopic.entries()).map(([key, entry]) => {
    let effectiveMarks = 0;
    const orBuckets = new Map<string, number>();

    for (const q of entry.questions) {
      const m = q.marks ?? 0;
      const group = q.eitherOrGroup?.trim();
      if (!group) {
        effectiveMarks += m;
      } else {
        const bucketKey = `${q.paperId}::${group.toLowerCase()}`;
        const prev = orBuckets.get(bucketKey) ?? 0;
        if (m > prev) orBuckets.set(bucketKey, m);
      }
    }

    for (const maxBranchMarks of orBuckets.values()) {
      effectiveMarks += maxBranchMarks;
    }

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
    excludedCount,
    fallbackNotice,
  };
}
