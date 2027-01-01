"use client";

import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  FileText,
  Info,
  Pencil,
  Printer,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  CHECKLIST_DISCLAIMER,
  buildChecklistText,
  formatActiveFiltersText,
} from "@/lib/checklist-export";
import {
  buildPaperKey,
  formatDisplayQuestionNumber,
  formatSourceChipText,
} from "@/lib/chip-format";
import { formatStudyMapSummary, type RankingResult } from "@/lib/ranking";
import type { ExamMode, PaperItem, QuestionRecord } from "@/lib/schemas";
import {
  QUICK_STUDY_HOURS,
  TIME_PLANNER_RULE_LINE,
  buildTimePlan,
  formatHoursEst,
} from "@/lib/time-planner";
import { QuestionContent } from "./QuestionContent";

interface IncompletePagesInfo {
  failedPaperPages: number;
  skippedPaperPages: number;
  failedSyllabusPages: number;
  skippedSyllabusPages: number;
  hasExtractedSyllabus: boolean;
}

interface MismatchedPaperNotice {
  paperId: string;
  paperLabel: string;
  reasons: string[];
}

interface TopicsRankingProps {
  result: RankingResult;
  papers: PaperItem[];
  examMode: ExamMode;
  sortBy: "papers" | "marks";
  includeMidTermInTermEnd: boolean;
  incompletePages: IncompletePagesInfo;
  hasReadySyllabus: boolean;
  taggingDisabled: boolean;
  doneTopicKeys: Set<string>;
  midTermPaperCount?: number;
  termEndPaperCount?: number;
  mismatchedPapers?: MismatchedPaperNotice[];
  studyHoursBudget: number | null;
  topicHoursOverrides: Record<string, number>;
  onChangeStudyHoursBudget: (hours: number | null) => void;
  onChangeTopicHoursOverride: (topicKey: string, hours: number | null) => void;
  onToggleDoneTopic: (topicKey: string) => void;
  onChangeSortBy: (sort: "papers" | "marks") => void;
  onToggleIncludeMidTermInTermEnd: (include: boolean) => void;
  onJumpToQuestion: (questionId: string, options?: { openEdit?: boolean }) => void;
  onRenamePaper: (paperId: string, nextLabel: string) => void;
  onPreviewSource: (paperId: string, pageNumber: number, title: string) => void;
  onGoToSyllabus: () => void;
  onOpenSyllabusTab: () => void;
  onAssignUnassignedTopics: (questions: QuestionRecord[]) => void;
  onRemoveMismatchedPaper?: (paperId: string) => void;
  onKeepMismatchedPaper?: (paperId: string) => void;
}

export function TopicsRanking({
  result,
  papers,
  examMode,
  sortBy,
  includeMidTermInTermEnd,
  incompletePages,
  hasReadySyllabus,
  taggingDisabled,
  doneTopicKeys,
  midTermPaperCount,
  termEndPaperCount,
  mismatchedPapers = [],
  studyHoursBudget,
  topicHoursOverrides,
  onChangeStudyHoursBudget,
  onChangeTopicHoursOverride,
  onToggleDoneTopic,
  onChangeSortBy,
  onToggleIncludeMidTermInTermEnd,
  onJumpToQuestion,
  onRenamePaper,
  onPreviewSource,
  onGoToSyllabus,
  onOpenSyllabusTab,
  onAssignUnassignedTopics,
  onRemoveMismatchedPaper,
  onKeepMismatchedPaper,
}: TopicsRankingProps) {
  const [editingPaperId, setEditingPaperId] = useState<string | null>(null);
  const [editingPaperName, setEditingPaperName] = useState("");
  const [selectedQuestion, setSelectedQuestion] = useState<QuestionRecord | null>(null);
  const [selectedUnits, setSelectedUnits] = useState<Set<number>>(new Set());
  const [minTwoPapersOnly, setMinTwoPapersOnly] = useState(false);
  const [expandedTopics, setExpandedTopics] = useState<Set<string>>(new Set());
  const [copyFeedback, setCopyFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const warnSkippedSyllabus =
    incompletePages.skippedSyllabusPages > 0 && !incompletePages.hasExtractedSyllabus;
  const hasIncomplete =
    incompletePages.failedPaperPages > 0 ||
    incompletePages.skippedPaperPages > 0 ||
    incompletePages.failedSyllabusPages > 0 ||
    warnSkippedSyllabus;

  const maxMarks = Math.max(1, ...result.topics.map((t) => t.effectiveMarks));
  const isSingleMidTermPaper = examMode === "mid-term" && result.totalPapersInScope === 1;

  // Progress bar across ALL scoped topics (keeps either/or math identical to topic cards)
  const totalTopicsCount = result.topics.length;
  const doneTopicsCount = result.topics.filter((t) => doneTopicKeys.has(t.key)).length;
  const totalPastPaperMarks = result.topics.reduce((sum, t) => sum + t.effectiveMarks, 0);
  const donePastPaperMarks = result.topics
    .filter((t) => doneTopicKeys.has(t.key))
    .reduce((sum, t) => sum + t.effectiveMarks, 0);
  const doneMarksPct =
    totalPastPaperMarks > 0 ? Math.round((donePastPaperMarks / totalPastPaperMarks) * 100) : 0;
  const anyEitherOrInScope = result.topics.some((t) =>
    t.questions.some((q) => Boolean(q.eitherOrGroup?.trim())),
  );

  // Unit filter chips derived from current scoped topics
  const availableUnits = useMemo(() => {
    const unitSet = new Set<number>();
    for (const t of result.topics) {
      if (t.unit !== null && t.unit > 0) unitSet.add(t.unit);
    }
    return Array.from(unitSet).sort((a, b) => a - b);
  }, [result.topics]);

  // Apply unit & "Asked in 2+ papers" filters
  const effectiveMinTwo = minTwoPapersOnly && result.totalPapersInScope >= 2;
  const hasActiveFilters = selectedUnits.size > 0 || effectiveMinTwo;
  const filteredTopics = useMemo(
    () =>
      result.topics.filter((t) => {
        if (selectedUnits.size > 0 && (t.unit === null || !selectedUnits.has(t.unit))) {
          return false;
        }
        if (effectiveMinTwo && t.paperCount < 2) {
          return false;
        }
        return true;
      }),
    [result.topics, selectedUnits, effectiveMinTwo],
  );

  // "Time left" plan respects done checkboxes, Mid-term ticks, unit filters, and OR marks math.
  const timePlan = useMemo(
    () =>
      studyHoursBudget && studyHoursBudget > 0
        ? buildTimePlan({
            topics: filteredTopics,
            doneTopicKeys,
            budgetHours: studyHoursBudget,
            topicHoursOverrides,
          })
        : null,
    [filteredTopics, doneTopicKeys, studyHoursBudget, topicHoursOverrides],
  );

  const paperKeyAll = useMemo(() => buildPaperKey(papers), [papers]);
  const paperKeyById = useMemo(
    () => new Map(paperKeyAll.map((entry) => [entry.paperId, entry])),
    [paperKeyAll],
  );
  const scopedPaperIds = useMemo(() => {
    const ids = new Set<string>();
    for (const t of result.topics) {
      for (const q of t.questions) ids.add(q.paperId);
    }
    for (const q of result.unassignedQuestions) ids.add(q.paperId);
    return ids;
  }, [result.topics, result.unassignedQuestions]);
  const visiblePaperKey = useMemo(
    () => paperKeyAll.filter((entry) => scopedPaperIds.has(entry.paperId)),
    [paperKeyAll, scopedPaperIds],
  );

  // Close chip preview modal on Escape
  useEffect(() => {
    if (!selectedQuestion) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedQuestion(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedQuestion]);

  function getShortName(paperId: string): string {
    return paperKeyById.get(paperId)?.shortName ?? "Paper";
  }

  function hasPageImage(paperId: string, pageNumber: number): boolean {
    const paper = papers.find((p) => p.id === paperId);
    return Boolean(paper?.pages.find((pg) => pg.pageNumber === pageNumber));
  }

  function toggleUnitFilter(unitNumber: number) {
    setSelectedUnits((prev) => {
      const next = new Set(prev);
      if (next.has(unitNumber)) next.delete(unitNumber);
      else next.add(unitNumber);
      return next;
    });
  }

  function toggleTopicExpanded(topicKey: string) {
    setExpandedTopics((prev) => {
      const next = new Set(prev);
      if (next.has(topicKey)) next.delete(topicKey);
      else next.add(topicKey);
      return next;
    });
  }

  function startRename(paperId: string, currentLabel: string) {
    setEditingPaperId(paperId);
    setEditingPaperName(currentLabel);
  }

  function commitRename(paperId: string) {
    const trimmed = editingPaperName.trim();
    if (trimmed) onRenamePaper(paperId, trimmed);
    setEditingPaperId(null);
    setEditingPaperName("");
  }

  function renderChip(q: QuestionRecord) {
    const shortPaperName = getShortName(q.paperId);
    const chipText = formatSourceChipText({
      shortPaperName,
      questionNumber: q.questionNumber,
      pageNumber: q.pageNumber,
      marks: q.marks,
    });
    return (
      <button
        key={q.id}
        type="button"
        className="source-chip"
        aria-label={`${chipText} — view question text`}
        onClick={() => setSelectedQuestion(q)}
      >
        <FileText size={12} aria-hidden="true" />
        <span>{chipText}</span>
      </button>
    );
  }

  function groupQuestionsByPaper(qs: QuestionRecord[]) {
    const groups = new Map<string, { paperId: string; shortName: string; fullName: string; items: QuestionRecord[] }>();
    for (const q of qs) {
      let g = groups.get(q.paperId);
      if (!g) {
        const entry = paperKeyById.get(q.paperId);
        g = {
          paperId: q.paperId,
          shortName: entry?.shortName ?? "Paper",
          fullName: entry?.fullName ?? q.paperLabel,
          items: [],
        };
        groups.set(q.paperId, g);
      }
      g.items.push(q);
    }
    const orderMap = new Map(paperKeyAll.map((e, idx) => [e.paperId, idx]));
    return Array.from(groups.values()).sort(
      (a, b) => (orderMap.get(a.paperId) ?? 999) - (orderMap.get(b.paperId) ?? 999),
    );
  }

  const selectedPaper = selectedQuestion
    ? papers.find((p) => p.id === selectedQuestion.paperId)
    : undefined;
  const selectedHasPagePreview = Boolean(
    selectedQuestion && hasPageImage(selectedQuestion.paperId, selectedQuestion.pageNumber),
  );
  const selectedShortTitle = selectedQuestion
    ? formatSourceChipText({
        shortPaperName: getShortName(selectedQuestion.paperId),
        questionNumber: selectedQuestion.questionNumber,
        pageNumber: selectedQuestion.pageNumber,
        marks: selectedQuestion.marks,
      })
    : "";

  async function handleCopyChecklist() {
    const text = buildChecklistText({
      examMode,
      result,
      topics: filteredTopics,
      doneTopicKeys,
      selectedUnits: Array.from(selectedUnits),
      minTwoPapersOnly: effectiveMinTwo,
      sortBy,
      midTermPaperCount,
      termEndPaperCount,
      timePlan,
    });

    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
        setCopyFeedback({ kind: "ok", text: "Checklist copied to clipboard." });
        window.setTimeout(() => {
          setCopyFeedback((curr) => (curr?.kind === "ok" ? null : curr));
        }, 3000);
        return;
      }
      throw new Error("Clipboard unavailable");
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        if (!ok) throw new Error("Copy failed");
        setCopyFeedback({ kind: "ok", text: "Checklist copied to clipboard." });
        window.setTimeout(() => {
          setCopyFeedback((curr) => (curr?.kind === "ok" ? null : curr));
        }, 3000);
      } catch {
        setCopyFeedback({
          kind: "err",
          text: "Could not copy checklist — your browser blocked clipboard access. Use Print / Save as PDF instead.",
        });
      }
    }
  }

  function handlePrintChecklist() {
    try {
      window.print();
    } catch {
      setCopyFeedback({
        kind: "err",
        text: "Could not open print dialog in this browser.",
      });
    }
  }

  const activeFiltersLabel = formatActiveFiltersText({
    selectedUnits: Array.from(selectedUnits),
    minTwoPapersOnly: effectiveMinTwo,
    sortBy,
  });
  const printSummary = formatStudyMapSummary({
    examMode,
    sourceMode: result.sourceMode,
    totalPapersInScope: result.totalPapersInScope,
    midTermPaperCount,
    termEndPaperCount,
  });
  const filteredDoneCount = filteredTopics.filter((t) => doneTopicKeys.has(t.key)).length;
  const filteredTotalMarks = filteredTopics.reduce((sum, t) => sum + t.effectiveMarks, 0);
  const filteredDoneMarks = filteredTopics
    .filter((t) => doneTopicKeys.has(t.key))
    .reduce((sum, t) => sum + t.effectiveMarks, 0);

  return (
    <div>
      <div className="no-print">
      {mismatchedPapers.length > 0 ? (
        <div className="banner banner-warn" role="alert">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <div style={{ flex: 1 }}>
            <strong>
              {mismatchedPapers.length}{" "}
              {mismatchedPapers.length === 1 ? "paper excluded" : "papers excluded"} (possible wrong subject):
            </strong>{" "}
            Excluded from rankings, paper counts, progress, and export until you choose Keep anyway.
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
              {mismatchedPapers.map((mp) => (
                <div
                  key={mp.paperId}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "6px 10px",
                    borderRadius: 6,
                    background: "var(--surface)",
                    border: "1px solid var(--warn-border)",
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1, fontSize: "0.82rem" }}>
                    <strong>{mp.paperLabel}</strong>: {mp.reasons.join(" ")}
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {onRemoveMismatchedPaper ? (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => onRemoveMismatchedPaper(mp.paperId)}
                      >
                        Remove paper
                      </button>
                    ) : null}
                    {onKeepMismatchedPaper ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onKeepMismatchedPaper(mp.paperId)}
                      >
                        Keep anyway
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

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

      {/* Progress bar (topics done & share of past-paper marks) */}
      {totalTopicsCount > 0 ? (
        <div className="study-progress-card" role="region" aria-label="Study progress">
          <div className="study-progress-top">
            <span className="study-progress-title">Study progress</span>
            <span className="study-progress-stats">
              {doneTopicsCount} of {totalTopicsCount} topics done · {donePastPaperMarks} /{" "}
              {totalPastPaperMarks} past-paper marks ({doneMarksPct}%)
            </span>
          </div>
          <div
            className="study-progress-track"
            role="progressbar"
            aria-valuenow={doneMarksPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`${doneMarksPct}% share of past-paper marks marked done`}
          >
            <div className="study-progress-fill" style={{ width: `${doneMarksPct}%` }} />
          </div>
          <div className="export-actions-row">
            <button
              type="button"
              className="btn btn-sm"
              disabled={filteredTopics.length === 0}
              onClick={() => void handleCopyChecklist()}
            >
              {copyFeedback?.kind === "ok" ? (
                <Check size={13} aria-hidden="true" />
              ) : (
                <Copy size={13} aria-hidden="true" />
              )}
              {copyFeedback?.kind === "ok" ? "Copied" : "Copy as checklist"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={filteredTopics.length === 0}
              onClick={handlePrintChecklist}
            >
              <Printer size={13} aria-hidden="true" /> Print / Save as PDF
            </button>
          </div>
          {copyFeedback ? (
            <div
              className={`export-feedback ${copyFeedback.kind === "err" ? "err" : "ok"}`}
              role={copyFeedback.kind === "err" ? "alert" : "status"}
            >
              <span>{copyFeedback.text}</span>
              {copyFeedback.kind === "err" ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ padding: "1px 6px" }}
                  aria-label="Dismiss copy error"
                  onClick={() => setCopyFeedback(null)}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ) : null}
          {anyEitherOrInScope ? (
            <p className="study-progress-note">
              Share of past-paper marks counts either/or choices consistently with topic cards (grouped branches summed, max branch once per OR group).
            </p>
          ) : null}
        </div>
      ) : null}

      {visiblePaperKey.length > 0 ? (
        <div className="paper-key" aria-label="Paper key">
          {visiblePaperKey.map((entry) => {
            const isEditing = editingPaperId === entry.paperId;
            return (
              <div className="paper-key-item" key={entry.paperId}>
                <span className="paper-key-code">{entry.shortName}:</span>
                {isEditing ? (
                  <>
                    <input
                      className="input"
                      style={{ padding: "3px 7px", fontSize: "0.82rem", minWidth: 160 }}
                      value={editingPaperName}
                      aria-label={`Rename ${entry.shortName}`}
                      autoFocus
                      onChange={(e) => setEditingPaperName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitRename(entry.paperId);
                        } else if (e.key === "Escape") {
                          setEditingPaperId(null);
                          setEditingPaperName("");
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ padding: "3px 7px" }}
                      aria-label={`Save name for ${entry.shortName}`}
                      onClick={() => commitRename(entry.paperId)}
                    >
                      <Check size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ padding: "3px 6px" }}
                      aria-label={`Cancel renaming ${entry.shortName}`}
                      onClick={() => {
                        setEditingPaperId(null);
                        setEditingPaperName("");
                      }}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </>
                ) : (
                  <>
                    <span className="paper-key-name">{entry.fullName}</span>
                    <button
                      type="button"
                      className="paper-key-edit-btn"
                      title={`Rename ${entry.shortName}`}
                      aria-label={`Rename ${entry.shortName} (${entry.fullName})`}
                      onClick={() => startRename(entry.paperId, entry.fullName)}
                    >
                      <Pencil size={12} aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            );
          })}
        </div>
      ) : null}

      {/* Time left planner (pure deterministic, no AI calls) */}
      {totalTopicsCount > 0 ? (
        <section className="time-planner-card" aria-label="Time left planner">
          <div className="time-planner-header">
            <div className="time-planner-title">
              <Clock size={16} aria-hidden="true" />
              <span>Time left</span>
              <span className="badge badge-neutral">Estimates only</span>
            </div>

            <div className="time-planner-controls">
              {QUICK_STUDY_HOURS.map((hrs) => (
                <button
                  key={hrs}
                  type="button"
                  className={`btn btn-sm ${studyHoursBudget === hrs ? "btn-primary" : ""}`}
                  aria-pressed={studyHoursBudget === hrs}
                  onClick={() => onChangeStudyHoursBudget(hrs)}
                >
                  {hrs}h
                </button>
              ))}
              <input
                type="number"
                className="input time-hours-input"
                min={0.5}
                max={200}
                step={0.5}
                placeholder="Hours"
                aria-label="Hours you can actually study"
                value={studyHoursBudget ?? ""}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "") {
                    onChangeStudyHoursBudget(null);
                    return;
                  }
                  const parsed = Number(val);
                  if (Number.isFinite(parsed) && parsed > 0) {
                    onChangeStudyHoursBudget(Math.min(200, parsed));
                  }
                }}
              />
              {studyHoursBudget !== null ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => onChangeStudyHoursBudget(null)}
                >
                  Clear
                </button>
              ) : null}
            </div>
          </div>

          <p className="time-planner-rule">{TIME_PLANNER_RULE_LINE}</p>

          {timePlan ? (
            timePlan.studyNow.length === 0 && timePlan.ifTimeRemains.length === 0 ? (
              <p className="time-plan-summary" style={{ marginBottom: 0 }}>
                All visible topics are already marked done.
              </p>
            ) : (
              <>
                <div className="time-plan-summary" role="status" aria-live="polite">
                  Study now: {timePlan.studyNow.length}{" "}
                  {timePlan.studyNow.length === 1 ? "topic" : "topics"} · ~
                  {formatHoursEst(timePlan.plannedHours)} of {formatHoursEst(timePlan.budgetHours)} ·{" "}
                  {timePlan.studyNowMarks} past-paper marks
                  {timePlan.remainingHours > 0
                    ? ` (~${formatHoursEst(timePlan.remainingHours)} buffer)`
                    : ""}
                </div>

                {timePlan.studyNow.length > 0 ? (
                  <div className="time-plan-group">
                    <h4 className="time-plan-group-title">Study now</h4>
                    <ul className="time-plan-list">
                      {timePlan.studyNow.map((item, idx) => {
                        const unitTone =
                          item.topic.unit !== null && item.topic.unit > 0
                            ? `unit-tone-${((item.topic.unit - 1) % 5) + 1}`
                            : "unit-tone-0";
                        const paperWord = item.topic.totalPapersInScope === 1 ? "paper" : "papers";
                        return (
                          <li className={`time-plan-row ${unitTone}`} key={`now-${item.topic.key}`}>
                            <div className="time-plan-info">
                              <div className="time-plan-name">
                                {idx + 1}. {item.topic.topic}
                              </div>
                              <div className="time-plan-meta">
                                <span className="unit-pill">
                                  {item.topic.unit !== null ? `Unit ${item.topic.unit}` : "Unassigned"}
                                </span>
                                <span>
                                  asked in {item.topic.paperCount} of {item.topic.totalPapersInScope}{" "}
                                  {paperWord}
                                </span>
                                <span>· {item.topic.effectiveMarks}m</span>
                                <span>· {item.marksPerHour} m/h est.</span>
                              </div>
                            </div>
                            <div className="time-plan-est">
                              <span>est.</span>
                              <input
                                type="number"
                                className="input time-plan-est-input"
                                min={0.5}
                                max={40}
                                step={0.5}
                                aria-label={`Estimated study hours for ${item.topic.topic}`}
                                value={item.estimatedHours}
                                onChange={(e) => {
                                  const parsed = Number(e.target.value);
                                  if (Number.isFinite(parsed) && parsed > 0) {
                                    onChangeTopicHoursOverride(item.topic.key, parsed);
                                  }
                                }}
                              />
                              <span>h</span>
                              {item.isCustomEstimate ? (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  style={{ padding: "2px 4px" }}
                                  title={`Reset to default (${formatHoursEst(item.defaultHours)})`}
                                  aria-label={`Reset estimate for ${item.topic.topic}`}
                                  onClick={() => onChangeTopicHoursOverride(item.topic.key, null)}
                                >
                                  <RotateCcw size={12} aria-hidden="true" />
                                </button>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : (
                  <p className="muted-note" style={{ margin: "6px 0 0" }}>
                    No unfinished topics fit within {formatHoursEst(timePlan.budgetHours)}. Raise the time budget or lower a topic&apos;s estimate below.
                  </p>
                )}

                {timePlan.ifTimeRemains.length > 0 ? (
                  <div className="time-plan-group">
                    <h4 className="time-plan-group-title muted">
                      If time remains ({timePlan.ifTimeRemains.length} · ~
                      {formatHoursEst(timePlan.ifTimeRemainsHours)} est.)
                    </h4>
                    <ul className="time-plan-list">
                      {timePlan.ifTimeRemains.map((item, idx) => {
                        const unitTone =
                          item.topic.unit !== null && item.topic.unit > 0
                            ? `unit-tone-${((item.topic.unit - 1) % 5) + 1}`
                            : "unit-tone-0";
                        const paperWord = item.topic.totalPapersInScope === 1 ? "paper" : "papers";
                        return (
                          <li
                            className={`time-plan-row later ${unitTone}`}
                            key={`later-${item.topic.key}`}
                          >
                            <div className="time-plan-info">
                              <div className="time-plan-name">
                                {idx + 1}. {item.topic.topic}
                              </div>
                              <div className="time-plan-meta">
                                <span className="unit-pill">
                                  {item.topic.unit !== null ? `Unit ${item.topic.unit}` : "Unassigned"}
                                </span>
                                <span>
                                  asked in {item.topic.paperCount} of {item.topic.totalPapersInScope}{" "}
                                  {paperWord}
                                </span>
                                <span>· {item.topic.effectiveMarks}m</span>
                                <span>· {item.marksPerHour} m/h est.</span>
                              </div>
                            </div>
                            <div className="time-plan-est">
                              <span>est.</span>
                              <input
                                type="number"
                                className="input time-plan-est-input"
                                min={0.5}
                                max={40}
                                step={0.5}
                                aria-label={`Estimated study hours for ${item.topic.topic}`}
                                value={item.estimatedHours}
                                onChange={(e) => {
                                  const parsed = Number(e.target.value);
                                  if (Number.isFinite(parsed) && parsed > 0) {
                                    onChangeTopicHoursOverride(item.topic.key, parsed);
                                  }
                                }}
                              />
                              <span>h</span>
                              {item.isCustomEstimate ? (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  style={{ padding: "2px 4px" }}
                                  title={`Reset to default (${formatHoursEst(item.defaultHours)})`}
                                  aria-label={`Reset estimate for ${item.topic.topic}`}
                                  onClick={() => onChangeTopicHoursOverride(item.topic.key, null)}
                                >
                                  <RotateCcw size={12} aria-hidden="true" />
                                </button>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}
              </>
            )
          ) : null}
        </section>
      ) : null}

      {/* Unit filters & Asked in 2+ papers toggle */}
      {totalTopicsCount > 0 ? (
        <div className="filter-bar">
          <div className="filter-chips" role="group" aria-label="Filter topics by unit">
            <button
              type="button"
              className={`filter-chip ${selectedUnits.size === 0 ? "active" : ""}`}
              aria-pressed={selectedUnits.size === 0}
              onClick={() => setSelectedUnits(new Set())}
            >
              All units
            </button>
            {availableUnits.map((unitNum) => {
              const toneClass = `unit-tone-${((unitNum - 1) % 5) + 1}`;
              const isSelected = selectedUnits.has(unitNum);
              return (
                <button
                  key={unitNum}
                  type="button"
                  className={`filter-chip ${toneClass} ${isSelected ? "active" : ""}`}
                  aria-pressed={isSelected}
                  onClick={() => toggleUnitFilter(unitNum)}
                >
                  Unit {unitNum}
                </button>
              );
            })}
            <button
              type="button"
              className={`filter-chip ${effectiveMinTwo ? "active" : ""}`}
              aria-pressed={effectiveMinTwo}
              disabled={result.totalPapersInScope < 2}
              title={
                result.totalPapersInScope < 2
                  ? "Add at least 2 papers to filter recurring topics"
                  : "Show only topics asked in 2 or more papers"
              }
              onClick={() => setMinTwoPapersOnly((v) => !v)}
            >
              Asked in 2+ papers
            </button>
          </div>

          {hasActiveFilters ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="muted-note">
                Showing {filteredTopics.length} of {totalTopicsCount}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setSelectedUnits(new Set());
                  setMinTwoPapersOnly(false);
                }}
              >
                Clear filters
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {result.topics.length === 0 ? (
        <div className="empty-state">
          <p style={{ margin: 0 }}>
            {result.sourceMode === "empty"
              ? `No ${examMode === "mid-term" ? "Mid-term or Term-end" : "Term-end"} papers added yet. Click Try sample above or add a paper in Step 2.`
              : result.hiddenTopicCount > 0
                ? "All matching topics are unticked for your Mid-term."
                : result.unassignedQuestions.length > 0
                  ? "No ranked topics yet — see Unassigned below."
                  : "No questions match your current Mid-term topic checkboxes."}
          </p>
        </div>
      ) : filteredTopics.length === 0 ? (
        <div className="empty-state">
          <p style={{ margin: "0 0 10px" }}>No topics match the selected filters.</p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setSelectedUnits(new Set());
              setMinTwoPapersOnly(false);
            }}
          >
            Clear filters
          </button>
        </div>
      ) : (
        filteredTopics.map((topic, index) => {
          const pct = Math.max(4, Math.round((topic.effectiveMarks / maxMarks) * 100));
          const hasEitherOr = topic.questions.some((q) => Boolean(q.eitherOrGroup?.trim()));
          const totalPapersWord = topic.totalPapersInScope === 1 ? "paper" : "papers";
          const unitToneClass =
            topic.unit !== null && topic.unit > 0
              ? `unit-tone-${((topic.unit - 1) % 5) + 1}`
              : "unit-tone-0";
          const firstFlagged = topic.questions.find((q) => q.status === "unclear");
          const isDone = doneTopicKeys.has(topic.key);
          const isExpanded = expandedTopics.has(topic.key);
          const groupedByPaper = isExpanded ? groupQuestionsByPaper(topic.questions) : [];

          return (
            <article
              className={`rank-card ${unitToneClass} ${isDone ? "topic-done" : ""}`}
              key={topic.key}
            >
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
                  {topic.unclearCount > 0 && firstFlagged ? (
                    <button
                      type="button"
                      className="badge badge-warn badge-btn"
                      aria-label={`Review ${topic.unclearCount} unclear ${topic.unclearCount === 1 ? "question" : "questions"} in ${topic.topic}`}
                      onClick={() => onJumpToQuestion(firstFlagged.id, { openEdit: true })}
                    >
                      <AlertTriangle size={11} aria-hidden="true" /> {topic.unclearCount} unclear
                    </button>
                  ) : null}
                  <label className={`topic-done-label ${isDone ? "checked" : ""}`}>
                    <input
                      type="checkbox"
                      checked={isDone}
                      onChange={() => onToggleDoneTopic(topic.key)}
                      aria-label={`Mark ${topic.topic} done`}
                    />
                    <span>Done</span>
                  </label>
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

              <div className="topic-expand-row">
                <div className="source-chips" style={{ marginTop: 0 }}>
                  {topic.questions.map((q) => renderChip(q))}
                </div>
                <button
                  type="button"
                  className="collapse-toggle"
                  aria-expanded={isExpanded}
                  onClick={() => toggleTopicExpanded(topic.key)}
                >
                  {isExpanded ? (
                    <ChevronDown size={14} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={14} aria-hidden="true" />
                  )}
                  {isExpanded
                    ? "Hide questions"
                    : `Show questions (${topic.questions.length})`}
                </button>
              </div>

              {isExpanded ? (
                <div className="topic-expanded-questions">
                  {groupedByPaper.map((group) => (
                    <div className="paper-group-box" key={group.paperId}>
                      <h4 className="paper-group-heading">
                        {group.shortName} — {group.fullName}
                      </h4>
                      {group.items.map((q) => {
                        const qNum = formatDisplayQuestionNumber(q.questionNumber, q.pageNumber);
                        const canPreview = hasPageImage(q.paperId, q.pageNumber);
                        return (
                          <div className="paper-group-q" key={q.id}>
                            <div className="paper-group-q-top">
                              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                                <span className="badge badge-neutral">{qNum}</span>
                                <span className="badge badge-accent">
                                  {q.marks !== null ? `${q.marks}m` : "?m"}
                                </span>
                                {q.eitherOrGroup ? (
                                  <span className="badge badge-neutral">Either/or</span>
                                ) : null}
                                {q.status === "unclear" ? (
                                  <button
                                    type="button"
                                    className="badge badge-warn badge-btn"
                                    onClick={() => onJumpToQuestion(q.id, { openEdit: true })}
                                  >
                                    <AlertTriangle size={11} aria-hidden="true" /> Unclear
                                  </button>
                                ) : null}
                              </div>
                              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                                {canPreview ? (
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() =>
                                      onPreviewSource(q.paperId, q.pageNumber, `${group.shortName} · ${qNum}`)
                                    }
                                  >
                                    <Eye size={13} aria-hidden="true" /> View page
                                  </button>
                                ) : (
                                  <span className="muted-note" style={{ fontSize: "0.73rem" }}>
                                    Re-upload to view page
                                  </span>
                                )}
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  onClick={() => onJumpToQuestion(q.id, { openEdit: true })}
                                >
                                  <Pencil size={12} aria-hidden="true" /> Edit
                                </button>
                              </div>
                            </div>
                            <QuestionContent
                              text={q.text}
                              tables={q.tables}
                              className="paper-group-q-text"
                            />
                            {q.unclearReasons.length > 0 ? (
                              <div className="q-reasons">
                                {q.unclearReasons.map((r, i) => (
                                  <div key={i}>• {r}</div>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              ) : null}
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
                {hasReadySyllabus
                  ? "These questions don't have a syllabus unit or topic yet. Tag them from the extracted text (no re-upload needed)."
                  : "These questions don't have a syllabus unit or topic yet. Add and extract your syllabus in Step 1 to tag them."}
              </p>
            </div>
            {hasReadySyllabus ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={taggingDisabled}
                onClick={() => onAssignUnassignedTopics(result.unassignedQuestions)}
              >
                <Sparkles size={13} aria-hidden="true" /> Tag questions
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={onGoToSyllabus}
              >
                Go to Syllabus
              </button>
            )}
          </div>
          <div className="source-chips" style={{ marginTop: 0 }}>
            {result.unassignedQuestions.map((q) => renderChip(q))}
          </div>
        </section>
      ) : null}

      {result.hiddenTopicCount > 0 ? (
        <div
          className="muted-note"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 8,
            fontSize: "0.82rem",
            marginTop: 12,
          }}
        >
          <span>
            {result.hiddenTopicCount}{" "}
            {result.hiddenTopicCount === 1
              ? "topic hidden because it's unticked"
              : "topics hidden because they're unticked"}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ padding: "2px 8px", textDecoration: "underline", color: "var(--accent-text)" }}
            onClick={onOpenSyllabusTab}
          >
            Open Syllabus tab
          </button>
        </div>
      ) : null}

      {selectedQuestion ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Question details for ${selectedShortTitle}`}
          onClick={() => setSelectedQuestion(null)}
        >
          <div
            className="modal-box"
            style={{ maxWidth: 560 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div style={{ minWidth: 0 }}>
                <strong style={{ display: "block" }}>{selectedShortTitle}</strong>
                <span className="muted-note" style={{ fontSize: "0.8rem" }}>
                  {selectedPaper?.label ?? selectedQuestion.paperLabel} · Page{" "}
                  {selectedQuestion.pageNumber}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                autoFocus
                onClick={() => setSelectedQuestion(null)}
                aria-label="Close question preview"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="chip-modal-body">
              <QuestionContent
                text={selectedQuestion.text}
                tables={selectedQuestion.tables}
                className="chip-modal-text"
              />
              <div className="chip-modal-meta">
                <span>
                  {selectedQuestion.unit !== null
                    ? `Unit ${selectedQuestion.unit}`
                    : "Unit unset"}{" "}
                  · {selectedQuestion.topic || "Topic unset"}
                </span>
                {selectedQuestion.eitherOrGroup ? (
                  <span className="badge badge-neutral">Either/or alternative</span>
                ) : null}
                {selectedQuestion.status === "unclear" ? (
                  <span className="badge badge-warn">
                    <AlertTriangle size={11} aria-hidden="true" /> Unclear
                  </span>
                ) : null}
              </div>
              {selectedQuestion.unclearReasons.length > 0 ? (
                <div className="q-reasons" style={{ marginTop: 0 }}>
                  {selectedQuestion.unclearReasons.map((reason, i) => (
                    <div key={i}>• {reason}</div>
                  ))}
                </div>
              ) : null}
              <div className="chip-modal-actions">
                {selectedHasPagePreview ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      const q = selectedQuestion;
                      setSelectedQuestion(null);
                      onPreviewSource(
                        q.paperId,
                        q.pageNumber,
                        `${getShortName(q.paperId)} · ${formatDisplayQuestionNumber(q.questionNumber, q.pageNumber)}`,
                      );
                    }}
                  >
                    <Eye size={14} aria-hidden="true" /> View page
                  </button>
                ) : (
                  <span className="muted-note" style={{ fontSize: "0.78rem", marginRight: "auto" }}>
                    Page image not stored — re-upload to view scan.
                  </span>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    const id = selectedQuestion.id;
                    setSelectedQuestion(null);
                    onJumpToQuestion(id, { openEdit: true });
                  }}
                >
                  <Pencil size={13} aria-hidden="true" /> Edit question
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setSelectedQuestion(null)}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
      </div>

      {/* Dedicated light-mode printable checklist (no question text, images, or filenames) */}
      <section className="print-checklist" aria-hidden="true">
        <h1 className="print-title">
          Study Planner — {examMode === "mid-term" ? "Mid-term" : "Term-end"} Checklist
        </h1>
        <p className="print-meta">{printSummary}</p>
        <p className="print-meta">Filters: {activeFiltersLabel}</p>
        <p className="print-meta">
          Progress: {filteredDoneCount} of {filteredTopics.length} topics done ·{" "}
          {filteredDoneMarks} / {filteredTotalMarks} past-paper marks
        </p>

        <ul className="print-list">
          {filteredTopics.map((topic, idx) => {
            const isDone = doneTopicKeys.has(topic.key);
            const unitLabel = topic.unit !== null ? `Unit ${topic.unit}` : "Unit unassigned";
            const paperWord = topic.totalPapersInScope === 1 ? "paper" : "papers";
            return (
              <li className="print-item" key={`print-${topic.key}`}>
                <span className="print-box">{isDone ? "☑" : "☐"}</span>
                <div className="print-item-body">
                  <div className="print-item-title">
                    {idx + 1}. {topic.topic}
                  </div>
                  <div className="print-item-sub">
                    {unitLabel} · asked in {topic.paperCount} of {topic.totalPapersInScope}{" "}
                    {paperWord} · {topic.effectiveMarks}
                    {topic.hasMissingMarks ? "+" : ""} marks
                  </div>
                </div>
              </li>
            );
          })}
        </ul>

        {timePlan && timePlan.budgetHours > 0 ? (
          <div>
            <h2 className="print-subheading">
              Time left plan — {formatHoursEst(timePlan.budgetHours)} available (estimates only)
            </h2>
            <p className="print-meta">{TIME_PLANNER_RULE_LINE}</p>

            <div className="print-group-label">
              Study now (~{formatHoursEst(timePlan.plannedHours)} est.)
            </div>
            <ul className="print-list">
              {timePlan.studyNow.map((item, idx) => {
                const unitLabel =
                  item.topic.unit !== null ? `Unit ${item.topic.unit}` : "Unit unassigned";
                const paperWord = item.topic.totalPapersInScope === 1 ? "paper" : "papers";
                return (
                  <li className="print-item" key={`print-now-${item.topic.key}`}>
                    <span className="print-box">☐</span>
                    <div className="print-item-body">
                      <div className="print-item-title">
                        {idx + 1}. {item.topic.topic}
                      </div>
                      <div className="print-item-sub">
                        {unitLabel} · asked in {item.topic.paperCount} of{" "}
                        {item.topic.totalPapersInScope} {paperWord} · {item.topic.effectiveMarks}
                        {item.topic.hasMissingMarks ? "+" : ""} marks · ~
                        {formatHoursEst(item.estimatedHours)} est. ({item.marksPerHour} m/h)
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>

            {timePlan.ifTimeRemains.length > 0 ? (
              <>
                <div className="print-group-label">If time remains</div>
                <ul className="print-list">
                  {timePlan.ifTimeRemains.map((item, idx) => {
                    const unitLabel =
                      item.topic.unit !== null ? `Unit ${item.topic.unit}` : "Unit unassigned";
                    const paperWord = item.topic.totalPapersInScope === 1 ? "paper" : "papers";
                    return (
                      <li className="print-item" key={`print-later-${item.topic.key}`}>
                        <span className="print-box">☐</span>
                        <div className="print-item-body">
                          <div className="print-item-title">
                            {idx + 1}. {item.topic.topic}
                          </div>
                          <div className="print-item-sub">
                            {unitLabel} · asked in {item.topic.paperCount} of{" "}
                            {item.topic.totalPapersInScope} {paperWord} ·{" "}
                            {item.topic.effectiveMarks}
                            {item.topic.hasMissingMarks ? "+" : ""} marks · ~
                            {formatHoursEst(item.estimatedHours)} est. ({item.marksPerHour} m/h)
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : null}
          </div>
        ) : null}

        <p className="print-disclaimer">{CHECKLIST_DISCLAIMER}</p>
      </section>
    </div>
  );
}
