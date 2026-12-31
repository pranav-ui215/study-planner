"use client";

import { AlertTriangle, CheckCircle2, Eye, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import type { PaperItem, QuestionRecord, Syllabus } from "@/lib/schemas";

interface QuestionsEditorProps {
  questions: QuestionRecord[];
  papers: PaperItem[];
  syllabus: Syllabus | null;
  highlightedQuestionId: string | null;
  onUpdateQuestion: (id: string, patch: Partial<QuestionRecord>) => void;
  onDeleteQuestion: (id: string) => void;
  onAddManualQuestion: () => void;
  onPreviewSource: (paperId: string, pageNumber: number, questionLabel: string) => void;
}

export function QuestionsEditor({
  questions,
  papers,
  syllabus,
  highlightedQuestionId,
  onUpdateQuestion,
  onDeleteQuestion,
  onAddManualQuestion,
  onPreviewSource,
}: QuestionsEditorProps) {
  const [filterUnclearOnly, setFilterUnclearOnly] = useState(false);

  const unclearCount = questions.filter((q) => q.status === "unclear").length;
  const visible = filterUnclearOnly ? questions.filter((q) => q.status === "unclear") : questions;

  function topicsForUnit(unitNumber: number | null): string[] {
    if (!syllabus || unitNumber === null) return [];
    const unit = syllabus.units.find((u) => u.unitNumber === unitNumber);
    return unit ? unit.topics.map((t) => t.name) : [];
  }

  return (
    <div>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 12 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <button
            type="button"
            className={`btn btn-sm ${!filterUnclearOnly ? "btn-primary" : ""}`}
            onClick={() => setFilterUnclearOnly(false)}
          >
            All ({questions.length})
          </button>
          <button
            type="button"
            className={`btn btn-sm ${filterUnclearOnly ? "btn-primary" : ""}`}
            onClick={() => setFilterUnclearOnly(true)}
          >
            <AlertTriangle size={13} /> Flagged / Unclear ({unclearCount})
          </button>
        </div>

        <button type="button" className="btn btn-sm" onClick={onAddManualQuestion} disabled={papers.length === 0}>
          <Plus size={14} /> Add question
        </button>
      </div>

      {visible.length === 0 ? (
        <div className="empty-state">
          {filterUnclearOnly ? "No flagged questions remaining." : "No extracted questions yet."}
        </div>
      ) : (
        visible.map((q) => {
          const isHighlighted = highlightedQuestionId === q.id;
          const unitOptions = syllabus?.units ?? [];
          const topicOptions = topicsForUnit(q.unit);
          const hasPagePreview = Boolean(
            papers.find((p) => p.id === q.paperId)?.pages.find((pg) => pg.pageNumber === q.pageNumber),
          );

          return (
            <div
              key={q.id}
              id={`question-${q.id}`}
              className={`q-item ${q.status === "unclear" ? "unclear" : ""} ${isHighlighted ? "highlighted" : ""}`}
            >
              <div className="q-top">
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                  <span className="badge badge-neutral">{q.paperLabel}</span>
                  <span className={`badge ${q.paperType === "mid-term" ? "badge-accent" : "badge-neutral"}`}>
                    {q.paperType === "mid-term" ? "Mid-term" : "Term-end"}
                  </span>
                  <span className="badge badge-neutral">Page {q.pageNumber}</span>
                  {q.eitherOrGroup ? (
                    <span className="badge badge-accent">OR group: {q.eitherOrGroup}</span>
                  ) : null}
                  {q.status === "unclear" ? (
                    <span className="badge badge-warn">
                      <AlertTriangle size={11} /> Unclear
                    </span>
                  ) : (
                    <span className="badge badge-ok">
                      <CheckCircle2 size={11} /> Clear
                    </span>
                  )}
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  {hasPagePreview ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        onPreviewSource(q.paperId, q.pageNumber, `${q.paperLabel} — ${q.questionNumber ?? "Question"}`)
                      }
                    >
                      <Eye size={13} /> View page
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      onUpdateQuestion(q.id, {
                        status: q.status === "unclear" ? "clear" : "unclear",
                        unclearReasons: q.status === "unclear" ? [] : q.unclearReasons,
                      })
                    }
                  >
                    {q.status === "unclear" ? "Mark clear" : "Flag unclear"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => onDeleteQuestion(q.id)}
                    aria-label="Delete question"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>

              {q.unclearReasons.length > 0 ? (
                <div style={{ fontSize: "0.8rem", color: "#92400e", marginBottom: 6 }}>
                  {q.unclearReasons.map((r, i) => (
                    <div key={i}>• {r}</div>
                  ))}
                </div>
              ) : null}

              <div className="q-fields">
                <label className="field-label">
                  Q #
                  <input
                    className="input"
                    value={q.questionNumber ?? ""}
                    placeholder="e.g. Q1(a)"
                    onChange={(e) => onUpdateQuestion(q.id, { questionNumber: e.target.value || null })}
                  />
                </label>

                <label className="field-label">
                  Question Text
                  <input
                    className="input"
                    value={q.text}
                    onChange={(e) => onUpdateQuestion(q.id, { text: e.target.value })}
                  />
                </label>

                <label className="field-label">
                  Marks
                  <input
                    className="input"
                    type="number"
                    min={0}
                    max={200}
                    step={0.5}
                    placeholder="?"
                    value={q.marks ?? ""}
                    onChange={(e) =>
                      onUpdateQuestion(q.id, {
                        marks: e.target.value === "" ? null : Number(e.target.value),
                      })
                    }
                  />
                </label>

                <label className="field-label">
                  Either/Or Pair
                  <input
                    className="input"
                    value={q.eitherOrGroup ?? ""}
                    placeholder="None"
                    onChange={(e) => onUpdateQuestion(q.id, { eitherOrGroup: e.target.value || null })}
                  />
                </label>

                <label className="field-label">
                  Unit
                  <select
                    className="input"
                    value={q.unit ?? ""}
                    onChange={(e) => {
                      const nextUnit = e.target.value === "" ? null : Number(e.target.value);
                      onUpdateQuestion(q.id, { unit: nextUnit, topic: null });
                    }}
                  >
                    <option value="">Unset</option>
                    {unitOptions.length > 0
                      ? unitOptions.map((u) => (
                          <option key={u.unitNumber} value={u.unitNumber}>
                            Unit {u.unitNumber}
                          </option>
                        ))
                      : [1, 2, 3, 4, 5, 6].map((n) => (
                          <option key={n} value={n}>
                            Unit {n}
                          </option>
                        ))}
                  </select>
                </label>

                <label className="field-label">
                  Topic
                  {topicOptions.length > 0 ? (
                    <select
                      className="input"
                      value={q.topic ?? ""}
                      onChange={(e) => onUpdateQuestion(q.id, { topic: e.target.value || null })}
                    >
                      <option value="">Unset / Needs review</option>
                      {topicOptions.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                      {q.topic && !topicOptions.includes(q.topic) ? (
                        <option value={q.topic}>{q.topic} (custom)</option>
                      ) : null}
                    </select>
                  ) : (
                    <input
                      className="input"
                      value={q.topic ?? ""}
                      placeholder="Topic name"
                      onChange={(e) => onUpdateQuestion(q.id, { topic: e.target.value || null })}
                    />
                  )}
                </label>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
