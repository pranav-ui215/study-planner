"use client";

import { AlertTriangle, FileText, Info, Sparkles } from "lucide-react";
import { formatOrChipLabel } from "@/lib/or-grouping";
import type { RankingResult } from "@/lib/ranking";
import type { ExamMode, QuestionRecord } from "@/lib/schemas";

interface IncompletePagesInfo {
  failedPaperPages: number;
  skippedPaperPages: number;
  failedSyllabusPages: number;
  skippedSyllabusPages: number;
  hasExtractedSyllabus: boolean;
}

interface TopicsRankingProps {
  result: RankingResult;
  examMode: ExamMode;
  sortBy: "papers" | "marks";
  includeMidTermInTermEnd: boolean;
  incompletePages: IncompletePagesInfo;
  hasReadySyllabus: boolean;
  taggingDisabled: boolean;
  onChangeSortBy: (sort: "papers" | "marks") => void;
  onToggleIncludeMidTermInTermEnd: (include: boolean) => void;
  onJumpToQuestion: (questionId: string) => void;
  onAssignUnassignedTopics: (questions: QuestionRecord[]) => void;
}

export function TopicsRanking({
  result,
  examMode,
  sortBy,
  includeMidTermInTermEnd,
  incompletePages,
  hasReadySyllabus,
  taggingDisabled,
  onChangeSortBy,
  onToggleIncludeMidTermInTermEnd,
  onJumpToQuestion,
  onAssignUnassignedTopics,
}: TopicsRankingProps) {
  const warnSkippedSyllabus =
    incompletePages.skippedSyllabusPages > 0 && !incompletePages.hasExtractedSyllabus;
  const hasIncomplete =
    incompletePages.failedPaperPages > 0 ||
    incompletePages.skippedPaperPages > 0 ||
    incompletePages.failedSyllabusPages > 0 ||
    warnSkippedSyllabus;

  const maxMarks = Math.max(1, ...result.topics.map((t) => t.effectiveMarks));
  const isSingleMidTermPaper = examMode === "mid-term" && result.totalPapersInScope === 1;

  return (
    <div>
      {hasIncomplete ? (
        <div className="banner banner-warn">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>Rankings may be incomplete:</strong>{" "}
            {[
              incompletePages.failedPaperPages > 0
                ? `${incompletePages.failedPaperPages} past-paper ${incompletePages.failedPaperPages === 1 ? "page" : "pages"} failed`
                : null,
              incompletePages.skippedPaperPages > 0
                ? `${incompletePages.skippedPaperPages} past-paper ${incompletePages.skippedPaperPages === 1 ? "page" : "pages"} skipped`
                : null,
              incompletePages.failedSyllabusPages > 0
                ? `${incompletePages.failedSyllabusPages} syllabus ${incompletePages.failedSyllabusPages === 1 ? "page" : "pages"} failed`
                : null,
              warnSkippedSyllabus
                ? `${incompletePages.skippedSyllabusPages} syllabus ${incompletePages.skippedSyllabusPages === 1 ? "page" : "pages"} skipped`
                : null,
            ]
              .filter(Boolean)
              .join(", ")}
            . Retry or review those pages for complete rankings.
          </div>
        </div>
      ) : null}

      {isSingleMidTermPaper ? (
        <div className="banner banner-info">
          <Info size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>Based on 1 paper only:</strong> This Mid-term ranking comes from{" "}
            {result.scopedPaperLabels[0] ? `"${result.scopedPaperLabels[0]}"` : "a single paper"}. Upload more papers to spot recurring topics across exams.
          </div>
        </div>
      ) : null}

      {result.fallbackNotice ? (
        <div className="banner banner-warn">
          <Info size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>Fallback ranking active:</strong> {result.fallbackNotice}
          </div>
        </div>
      ) : null}

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          marginBottom: 14,
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <span className="badge badge-accent">
            Source:{" "}
            {result.sourceMode === "mid-term-papers"
              ? `Mid-term papers (${result.totalPapersInScope})`
              : result.sourceMode === "term-end-fallback"
                ? `Term-end fallback (${result.totalPapersInScope})`
                : result.sourceMode === "term-end-papers"
                  ? `Term-end papers (${result.totalPapersInScope})`
                  : result.sourceMode === "all-papers"
                    ? `All papers (${result.totalPapersInScope})`
                    : "No matching papers"}
          </span>

          {examMode === "term-end" ? (
            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontSize: "0.82rem",
                color: "var(--text-muted)",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={includeMidTermInTermEnd}
                onChange={(e) => onToggleIncludeMidTermInTermEnd(e.target.checked)}
              />
              Also include Mid-term papers
            </label>
          ) : null}
        </div>

        <div className="segmented" role="group" aria-label="Sort ranked topics">
          <button
            type="button"
            className={sortBy === "papers" ? "active" : ""}
            aria-pressed={sortBy === "papers"}
            onClick={() => onChangeSortBy("papers")}
          >
            By papers
          </button>
          <button
            type="button"
            className={sortBy === "marks" ? "active" : ""}
            aria-pressed={sortBy === "marks"}
            onClick={() => onChangeSortBy("marks")}
          >
            By marks
          </button>
        </div>
      </div>

      {result.topics.length === 0 ? (
        <div className="empty-state">
          <p style={{ margin: 0 }}>
            {result.sourceMode === "empty"
              ? `No ${examMode === "mid-term" ? "Mid-term or Term-end" : "Term-end"} papers added yet. Click Try sample above or add a paper in Step 2.`
              : result.unassignedQuestions.length > 0
                ? "All extracted questions are currently unassigned — see the Unassigned section below to assign topics."
                : "No questions match your current Mid-term topic checkboxes."}
          </p>
        </div>
      ) : (
        result.topics.map((topic, index) => {
          const pct = Math.max(4, Math.round((topic.effectiveMarks / maxMarks) * 100));
          const hasEitherOr = topic.questions.some((q) => Boolean(q.eitherOrGroup?.trim()));
          const totalPapersWord = topic.totalPapersInScope === 1 ? "paper" : "papers";
          const unitToneClass =
            topic.unit !== null && topic.unit > 0
              ? `unit-tone-${((topic.unit - 1) % 5) + 1}`
              : "unit-tone-0";

          return (
            <article className={`rank-card ${unitToneClass}`} key={topic.key}>
              <div className="rank-top">
                <div className="rank-heading">
                  <span className="rank-num" aria-label={`Rank ${index + 1}`}>
                    {index + 1}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div className="rank-topic-name">{topic.topic}</div>
                    <div className="rank-meta-line">
                      <span className="unit-pill">
                        {topic.unit !== null ? `Unit ${topic.unit}` : "Unit unassigned"}
                      </span>
                      <span className="freq-wrap">
                        <span>
                          asked in {topic.paperCount} of {topic.totalPapersInScope} {totalPapersWord}
                        </span>
                        <span className="freq-dots" aria-hidden="true">
                          {Array.from({ length: Math.min(topic.totalPapersInScope, 6) }).map((_, i) => (
                            <span
                              key={i}
                              className={`freq-dot ${i < topic.paperCount ? "filled" : ""}`}
                            />
                          ))}
                        </span>
                      </span>
                    </div>
                  </div>
                </div>

                <div className="rank-metrics">
                  {hasEitherOr ? (
                    <span className="badge badge-neutral">Either/or</span>
                  ) : null}
                  {topic.unclearCount > 0 ? (
                    <span className="badge badge-warn">
                      <AlertTriangle size={11} /> {topic.unclearCount} unclear
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="marks-block">
                <div
                  className="marks-bar-track"
                  role="img"
                  aria-label={`${topic.effectiveMarks} marks (${pct}% of highest topic)`}
                >
                  <div className="marks-bar-fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="marks-label">
                  {topic.effectiveMarks} marks{topic.hasMissingMarks ? "+" : ""}
                  {topic.rawMarks !== topic.effectiveMarks ? (
                    <span className="marks-raw">({topic.rawMarks} raw)</span>
                  ) : null}
                </div>
              </div>

              <div className="source-chips">
                {topic.questions.map((q) => {
                  const orBadge = formatOrChipLabel(q.eitherOrGroup, q.eitherOrBranch);
                  return (
                    <button
                      key={q.id}
                      type="button"
                      className="source-chip"
                      onClick={() => onJumpToQuestion(q.id)}
                    >
                      <FileText size={12} aria-hidden="true" />
                      <span>
                        {q.paperLabel} · {q.questionNumber ?? `p.${q.pageNumber}`}
                        {q.marks !== null ? ` · ${q.marks}m` : " · ?m"}
                        {orBadge ? ` [${orBadge}]` : ""}
                      </span>
                    </button>
                  );
                })}
              </div>
            </article>
          );
        })
      )}

      {result.unassignedQuestions.length > 0 ? (
        <section className="unassigned-section" aria-label="Unassigned questions">
          <div className="unassigned-header">
            <div>
              <h3 className="unassigned-title">
                Unassigned ({result.unassignedQuestions.length})
              </h3>
              <p className="unassigned-desc">
                Kept outside the rankings until a unit and topic are assigned.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!hasReadySyllabus || taggingDisabled}
              onClick={() => onAssignUnassignedTopics(result.unassignedQuestions)}
            >
              <Sparkles size={13} aria-hidden="true" /> Assign topics
            </button>
          </div>
          {!hasReadySyllabus ? (
            <p className="muted-note" style={{ margin: "0 0 10px" }}>
              Extract a syllabus in Step 1 first to auto-assign topics from the extracted question text.
            </p>
          ) : null}
          <div className="source-chips" style={{ marginTop: 0 }}>
            {result.unassignedQuestions.map((q) => {
              const orBadge = formatOrChipLabel(q.eitherOrGroup, q.eitherOrBranch);
              return (
                <button
                  key={q.id}
                  type="button"
                  className="source-chip"
                  onClick={() => onJumpToQuestion(q.id)}
                >
                  <FileText size={12} aria-hidden="true" />
                  <span>
                    {q.paperLabel} · {q.questionNumber ?? `p.${q.pageNumber}`}
                    {q.marks !== null ? ` · ${q.marks}m` : " · ?m"}
                    {orBadge ? ` [${orBadge}]` : ""}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ) : null}

      {result.excludedCount > 0 ? (
        <div className="muted-note" style={{ fontSize: "0.8rem", marginTop: 8 }}>
          {result.excludedCount} {result.excludedCount === 1 ? "question" : "questions"} hidden by your Mid-term topic checkboxes.
        </div>
      ) : null}
    </div>
  );
}
