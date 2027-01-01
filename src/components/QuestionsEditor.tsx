"use client";

import { AlertTriangle, CheckCircle2, Eye, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { buildPaperKey, formatDisplayQuestionNumber } from "@/lib/chip-format";
import type { PaperItem, QuestionRecord, QuestionTable, Syllabus } from "@/lib/schemas";
import { QuestionContent } from "./QuestionContent";

interface QuestionsEditorProps {
  questions: QuestionRecord[];
  papers: PaperItem[];
  syllabus: Syllabus | null;
  highlightedQuestionId: string | null;
  openEditSignal?: { questionId: string; nonce: number } | null;
  onUpdateQuestion: (id: string, patch: Partial<QuestionRecord>) => void;
  onDeleteQuestion: (id: string) => void;
  onAddManualQuestion: () => string | null;
  onPreviewSource: (paperId: string, pageNumber: number, questionLabel: string) => void;
}

export function QuestionsEditor({
  questions,
  papers,
  syllabus,
  highlightedQuestionId,
  openEditSignal,
  onUpdateQuestion,
  onDeleteQuestion,
  onAddManualQuestion,
  onPreviewSource,
}: QuestionsEditorProps) {
  const [filterUnclearOnly, setFilterUnclearOnly] = useState(false);
  const [editingIds, setEditingIds] = useState<Set<string>>(new Set());

  const paperKeyById = new Map(buildPaperKey(papers).map((e) => [e.paperId, e]));

  useEffect(() => {
    if (!openEditSignal?.questionId) return;
    setFilterUnclearOnly(false);
    setEditingIds((prev) => new Set(prev).add(openEditSignal.questionId));
  }, [openEditSignal]);

  const unclearCount = questions.filter((q) => q.status === "unclear").length;
  const visible = filterUnclearOnly ? questions.filter((q) => q.status === "unclear") : questions;

  function toggleEdit(id: string) {
    setEditingIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleAdd() {
    const newId = onAddManualQuestion();
    if (newId) {
      setEditingIds((prev) => new Set(prev).add(newId));
    }
  }

  function topicsForUnit(unitNumber: number | null): string[] {
    if (!syllabus || unitNumber === null) return [];
    const unit = syllabus.units.find((u) => u.unitNumber === unitNumber);
    return unit ? unit.topics.map((t) => t.name) : [];
  }

  return (
    <div>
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
          <button
            type="button"
            className={`btn btn-sm ${!filterUnclearOnly ? "btn-primary" : ""}`}
            aria-pressed={!filterUnclearOnly}
            onClick={() => setFilterUnclearOnly(false)}
          >
            All ({questions.length})
          </button>
          <button
            type="button"
            className={`btn btn-sm ${filterUnclearOnly ? "btn-primary" : ""}`}
            aria-pressed={filterUnclearOnly}
            onClick={() => setFilterUnclearOnly(true)}
          >
            <AlertTriangle size={13} aria-hidden="true" /> Flagged ({unclearCount})
          </button>
        </div>

        <button type="button" className="btn btn-sm" onClick={handleAdd} disabled={papers.length === 0}>
          <Plus size={14} aria-hidden="true" /> Add question
        </button>
      </div>

      {visible.length === 0 ? (
        <div className="empty-state">
          {filterUnclearOnly ? "No flagged questions remaining." : "No extracted questions yet."}
        </div>
      ) : (
        visible.map((q) => {
          const isHighlighted = highlightedQuestionId === q.id;
          const isEditing = editingIds.has(q.id);
          const unitOptions = syllabus?.units ?? [];
          const topicOptions = topicsForUnit(q.unit);
          const hasPagePreview = Boolean(
            papers.find((p) => p.id === q.paperId)?.pages.find((pg) => pg.pageNumber === q.pageNumber),
          );

          return (
            <article
              key={q.id}
              id={`question-${q.id}`}
              className={`q-item ${q.status === "unclear" ? "unclear" : ""} ${isHighlighted ? "highlighted" : ""}`}
            >
              <div className="q-top">
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                  <span className="badge badge-neutral">
                    {paperKeyById.get(q.paperId)?.shortName ?? q.paperLabel} · p.{q.pageNumber}
                  </span>
                  {q.questionNumber ? (
                    <span className="badge badge-neutral">
                      {formatDisplayQuestionNumber(q.questionNumber, q.pageNumber)}
                    </span>
                  ) : null}
                  {q.marks !== null ? (
                    <span className="badge badge-accent">{q.marks}m</span>
                  ) : (
                    <span className="badge badge-warn">?m</span>
                  )}
                  {q.eitherOrGroup ? <span className="badge badge-neutral">Either/or</span> : null}
                  {q.status === "unclear" ? (
                    <span className="badge badge-warn">
                      <AlertTriangle size={11} aria-hidden="true" /> Unclear
                    </span>
                  ) : (
                    <span className="badge badge-ok">
                      <CheckCircle2 size={11} aria-hidden="true" /> Clear
                    </span>
                  )}
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                  {q.status === "unclear" && !isEditing ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        onUpdateQuestion(q.id, {
                          status: "clear",
                          unclearReasons: [],
                        })
                      }
                    >
                      Mark clear
                    </button>
                  ) : null}
                  {hasPagePreview ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        onPreviewSource(
                          q.paperId,
                          q.pageNumber,
                          `${paperKeyById.get(q.paperId)?.shortName ?? q.paperLabel} · ${formatDisplayQuestionNumber(q.questionNumber, q.pageNumber)}`,
                        )
                      }
                    >
                      <Eye size={13} aria-hidden="true" /> View page
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={`btn btn-sm ${isEditing ? "btn-primary" : ""}`}
                    aria-expanded={isEditing}
                    onClick={() => toggleEdit(q.id)}
                  >
                    <Pencil size={13} aria-hidden="true" /> {isEditing ? "Done" : "Edit"}
                  </button>
                </div>
              </div>

              <QuestionContent
                text={q.text}
                tables={q.tables}
                className="q-read-text"
              />

              <div className="q-read-meta">
                {q.unit !== null ? `Unit ${q.unit}` : "Unit unset"} · {q.topic || "Topic unset"} ·{" "}
                {q.paperType === "mid-term" ? "Mid-term" : "Term-end"}
              </div>

              {q.unclearReasons.length > 0 ? (
                <div className="q-reasons">
                  {q.unclearReasons.map((r, i) => (
                    <div key={i}>• {r}</div>
                  ))}
                </div>
              ) : null}

              {isEditing ? (
                <>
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

                    <label className="field-label field-label-wide">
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
                      Either/Or
                      <input
                        className="input"
                        value={q.eitherOrGroup ?? ""}
                        placeholder="e.g. Q3"
                        onChange={(e) => onUpdateQuestion(q.id, { eitherOrGroup: e.target.value || null })}
                      />
                    </label>

                    <label className="field-label">
                      Branch
                      <input
                        className="input"
                        value={q.eitherOrBranch ?? ""}
                        placeholder="A / B"
                        onChange={(e) =>
                          onUpdateQuestion(q.id, {
                            eitherOrBranch: e.target.value.trim() ? e.target.value.trim().toUpperCase() : null,
                          })
                        }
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

                    <label className="field-label field-label-wide">
                      Topic
                      {topicOptions.length > 0 ? (
                        <select
                          className="input"
                          value={q.topic ?? ""}
                          onChange={(e) => onUpdateQuestion(q.id, { topic: e.target.value || null })}
                        >
                          <option value="">Unset</option>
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

                  {q.tables && q.tables.length > 0 ? (
                    q.tables.map((table, tIdx) => {
                      const updateTable = (patch: Partial<QuestionTable>) => {
                        const nextTables = (q.tables ?? []).map((tb, idx) =>
                          idx === tIdx ? { ...tb, ...patch } : tb,
                        );
                        onUpdateQuestion(q.id, { tables: nextTables });
                      };
                      return (
                        <div className="q-table-edit-wrap" key={tIdx}>
                          <div style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--text-muted)" }}>
                            Table {tIdx + 1} (edit cells — blank cells stay flagged until filled)
                          </div>
                          <label className="field-label">
                            Text before table
                            <input
                              className="input"
                              value={table.beforeText ?? ""}
                              placeholder="Optional text before table"
                              onChange={(e) => updateTable({ beforeText: e.target.value || null })}
                            />
                          </label>
                          <div className="q-table-scroll">
                            <table className="q-data-table">
                              <thead>
                                <tr>
                                  {table.headers.map((header, cIdx) => (
                                    <th key={cIdx}>
                                      <input
                                        className="input q-table-edit-input"
                                        aria-label={`Table ${tIdx + 1} header ${cIdx + 1}`}
                                        placeholder="(blank)"
                                        value={header}
                                        onChange={(e) => {
                                          const nextHeaders = [...table.headers];
                                          nextHeaders[cIdx] = e.target.value;
                                          updateTable({ headers: nextHeaders });
                                        }}
                                      />
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {table.rows.map((row, rIdx) => (
                                  <tr key={rIdx}>
                                    {table.headers.map((_, cIdx) => (
                                      <td key={cIdx} className={!(row[cIdx] ?? "").trim() ? "q-cell-blank" : undefined}>
                                        <input
                                          className="input q-table-edit-input"
                                          aria-label={`Table ${tIdx + 1} row ${rIdx + 1} column ${cIdx + 1}`}
                                          placeholder="(blank)"
                                          value={row[cIdx] ?? ""}
                                          onChange={(e) => {
                                            const nextRows = table.rows.map((rw, ri) =>
                                              ri === rIdx
                                                ? table.headers.map((__, ci) =>
                                                    ci === cIdx ? e.target.value : rw[ci] ?? "",
                                                  )
                                                : rw,
                                            );
                                            updateTable({ rows: nextRows });
                                          }}
                                        />
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          <label className="field-label">
                            Text after table
                            <input
                              className="input"
                              value={table.afterText ?? ""}
                              placeholder="Optional text after table"
                              onChange={(e) => updateTable({ afterText: e.target.value || null })}
                            />
                          </label>
                        </div>
                      );
                    })
                  ) : null}

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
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
                      className="btn btn-danger btn-sm"
                      onClick={() => onDeleteQuestion(q.id)}
                    >
                      <Trash2 size={13} aria-hidden="true" /> Delete
                    </button>
                  </div>
                </>
              ) : null}
            </article>
          );
        })
      )}
    </div>
  );
}
