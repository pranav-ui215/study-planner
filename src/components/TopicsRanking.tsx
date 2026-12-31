"use client";

import { AlertTriangle, FileText, Info } from "lucide-react";
import type { RankingResult } from "@/lib/ranking";
import type { ExamMode } from "@/lib/schemas";

interface IncompletePagesInfo {
  failedPaperPages: number;
  skippedPaperPages: number;
  failedSyllabusPages: number;
  skippedSyllabusPages: number;
}

interface TopicsRankingProps {
  result: RankingResult;
  examMode: ExamMode;
  sortBy: "papers" | "marks";
  includeMidTermInTermEnd: boolean;
  incompletePages: IncompletePagesInfo;
  onChangeSortBy: (sort: "papers" | "marks") => void;
  onToggleIncludeMidTermInTermEnd: (include: boolean) => void;
  onJumpToQuestion: (questionId: string) => void;
}

export function TopicsRanking({
  result,
  examMode,
  sortBy,
  includeMidTermInTermEnd,
  incompletePages,
  onChangeSortBy,
  onToggleIncludeMidTermInTermEnd,
  onJumpToQuestion,
}: TopicsRankingProps) {
  const hasIncomplete =
    incompletePages.failedPaperPages > 0 ||
    incompletePages.skippedPaperPages > 0 ||
    incompletePages.failedSyllabusPages > 0 ||
    incompletePages.skippedSyllabusPages > 0;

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
              incompletePages.skippedSyllabusPages > 0
                ? `${incompletePages.skippedSyllabusPages} syllabus ${incompletePages.skippedSyllabusPages === 1 ? "page" : "pages"} skipped`
                : null,
            ]
              .filter(Boolean)
              .join(", ")}
            . Retry or review those pages for complete rankings.
          </div>
        </div>
      ) : null}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 14 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <span className="badge badge-accent">
            Source:{" "}
            {result.sourceMode === "mid-term-papers"
              ? `Mid-term papers (${result.totalPapersInScope})`
              : result.sourceMode === "term-end-fallback"
                ? `Term-end papers filtered to ticked topics (${result.totalPapersInScope})`
                : result.sourceMode === "term-end-papers"
                  ? `Term-end papers (${result.totalPapersInScope})`
                  : result.sourceMode === "all-papers"
                    ? `All papers (${result.totalPapersInScope})`
                    : "No matching papers"}
          </span>

          {examMode === "term-end" ? (
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "0.82rem", color: "#475569", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={includeMidTermInTermEnd}
                onChange={(e) => onToggleIncludeMidTermInTermEnd(e.target.checked)}
              />
              Also include Mid-term papers
            </label>
          ) : null}
        </div>

        <div className="segmented" role="tablist" aria-label="Sort ranked topics">
          <button
            type="button"
            className={sortBy === "papers" ? "active" : ""}
            onClick={() => onChangeSortBy("papers")}
          >
            Sort by papers
          </button>
          <button
            type="button"
            className={sortBy === "marks" ? "active" : ""}
            onClick={() => onChangeSortBy("marks")}
          >
            Sort by marks
          </button>
        </div>
      </div>

      {result.fallbackNotice ? (
        <div className="banner banner-warn">
          <Info size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>Fallback ranking active:</strong> {result.fallbackNotice}
          </div>
        </div>
      ) : null}

      {result.topics.length === 0 ? (
        <div className="empty-state">
          <p style={{ margin: 0 }}>
            {result.sourceMode === "empty"
              ? `No ${examMode === "mid-term" ? "Mid-term or Term-end" : "Term-end"} papers have been added yet.`
              : "No questions match your current topic selection."}
          </p>
        </div>
      ) : (
        result.topics.map((topic, index) => (
          <div className="rank-item" key={topic.key}>
            <div className="rank-top">
              <div className="rank-title">
                <span className="rank-num">{index + 1}</span>
                <div>
                  <div>{topic.topic}</div>
                  <div style={{ fontSize: "0.78rem", color: "#64748b", fontWeight: 400 }}>
                    {topic.unit !== null ? `Unit ${topic.unit}` : "Unit unassigned"} • {topic.questionCount}{" "}
                    {topic.questionCount === 1 ? "question" : "questions"}
                  </div>
                </div>
              </div>

              <div className="rank-metrics">
                <span className="badge badge-accent">
                  {topic.paperCount} / {topic.totalPapersInScope} {topic.totalPapersInScope === 1 ? "paper" : "papers"}
                </span>
                <span className="badge badge-ok">
                  {topic.effectiveMarks} marks{topic.hasMissingMarks ? "+" : ""}
                </span>
                {topic.rawMarks !== topic.effectiveMarks ? (
                  <span className="badge badge-neutral" title="Sum of all printed questions before deduplicating either/or options">
                    {topic.rawMarks} raw
                  </span>
                ) : null}
                {topic.unclearCount > 0 ? (
                  <span className="badge badge-warn">
                    <AlertTriangle size={11} /> {topic.unclearCount} unclear
                  </span>
                ) : null}
              </div>
            </div>

            <div className="source-chips">
              {topic.questions.map((q) => (
                <button
                  key={q.id}
                  type="button"
                  className="source-chip"
                  onClick={() => onJumpToQuestion(q.id)}
                  title="Jump to source question & preview page"
                >
                  <FileText size={12} />
                  <span>
                    {q.paperLabel} • {q.questionNumber ?? `p.${q.pageNumber}`}
                    {q.marks !== null ? ` (${q.marks}m)` : " (?m)"}
                    {q.eitherOrGroup ? ` [${q.eitherOrGroup} OR]` : ""}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ))
      )}

      {result.excludedCount > 0 ? (
        <div style={{ fontSize: "0.8rem", color: "#64748b", marginTop: 8 }}>
          {result.excludedCount} {result.excludedCount === 1 ? "question" : "questions"} hidden by current Mid-term topic checkboxes.
        </div>
      ) : null}
    </div>
  );
}
