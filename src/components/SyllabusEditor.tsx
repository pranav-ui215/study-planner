"use client";

import { AlertTriangle, Check, GitMerge, Pencil, Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import { type ExamMode, type Syllabus, topicKey } from "@/lib/schemas";

interface SyllabusEditorProps {
  syllabus: Syllabus;
  examMode: ExamMode;
  coveredTopicKeys: Set<string>;
  onToggleTopic: (key: string) => void;
  onToggleUnit: (unitNumber: number, checked: boolean) => void;
  onChangeSyllabus: (next: Syllabus) => void;
  onRenameTopic: (unitNumber: number, oldName: string, newName: string) => void;
  onMergeTopics: (unitNumber: number, sourceName: string, targetName: string, mergedName: string) => void;
}

export function SyllabusEditor({
  syllabus,
  examMode,
  coveredTopicKeys,
  onToggleTopic,
  onToggleUnit,
  onChangeSyllabus,
  onRenameTopic,
  onMergeTopics,
}: SyllabusEditorProps) {
  const [editingUnits, setEditingUnits] = useState<Set<number>>(new Set());
  const [newTopics, setNewTopics] = useState<Record<number, string>>({});
  const [editing, setEditing] = useState<{ unitNumber: number; index: number; value: string } | null>(null);
  const [merging, setMerging] = useState<{
    unitNumber: number;
    sourceName: string;
    targetName: string;
    mergedName: string;
  } | null>(null);

  function toggleUnitEdit(unitNumber: number) {
    setEditingUnits((prev) => {
      const next = new Set(prev);
      if (next.has(unitNumber)) {
        next.delete(unitNumber);
        if (editing?.unitNumber === unitNumber) setEditing(null);
        if (merging?.unitNumber === unitNumber) setMerging(null);
      } else {
        next.add(unitNumber);
      }
      return next;
    });
  }

  function addTopic(unitNumber: number) {
    const name = (newTopics[unitNumber] ?? "").trim();
    if (!name) return;
    onChangeSyllabus({
      ...syllabus,
      units: syllabus.units.map((u) =>
        u.unitNumber === unitNumber
          ? {
              ...u,
              topics: [...u.topics, { name: name.slice(0, 80), unclear: false, unclearReason: null }],
            }
          : u,
      ),
    });
    setNewTopics((prev) => ({ ...prev, [unitNumber]: "" }));
  }

  function removeTopic(unitNumber: number, index: number) {
    onChangeSyllabus({
      ...syllabus,
      units: syllabus.units.map((u) =>
        u.unitNumber === unitNumber
          ? { ...u, topics: u.topics.filter((_, idx) => idx !== index) }
          : u,
      ),
    });
    if (editing?.unitNumber === unitNumber && editing.index === index) setEditing(null);
  }

  function commitRename(unitNumber: number, oldName: string) {
    const next = (editing?.value ?? "").trim().slice(0, 80);
    setEditing(null);
    if (!next || next === oldName) return;
    onRenameTopic(unitNumber, oldName, next);
  }

  function commitMerge() {
    if (!merging) return;
    const finalName = merging.mergedName.trim().slice(0, 80) || merging.targetName;
    if (!merging.targetName || merging.sourceName === merging.targetName) {
      setMerging(null);
      return;
    }
    onMergeTopics(merging.unitNumber, merging.sourceName, merging.targetName, finalName);
    setMerging(null);
  }

  return (
    <div>
      {syllabus.courseCode || syllabus.subjectTitle ? (
        <div style={{ fontSize: "0.9rem", fontWeight: 700, marginBottom: 10 }}>
          {syllabus.courseCode ? (
            <span className="badge badge-accent" style={{ marginRight: 8 }}>
              {syllabus.courseCode}
            </span>
          ) : null}
          {syllabus.subjectTitle ?? ""}
        </div>
      ) : null}

      {syllabus.unclearItems.length > 0 ? (
        <div className="banner banner-warn">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>Unclear syllabus items flagged:</strong>
            <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
              {syllabus.unclearItems.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {examMode === "mid-term" ? (
        <p className="card-desc" style={{ marginBottom: 12 }}>
          Tick the topics covered in your Mid-term (Units 1 and 2 are ticked by default).
        </p>
      ) : null}

      {syllabus.units.map((unit) => {
        const unitKeys = unit.topics.map((t) => topicKey(unit.unitNumber, t.name));
        const allChecked = unitKeys.length > 0 && unitKeys.every((k) => coveredTopicKeys.has(k));
        const isUnitEditing = editingUnits.has(unit.unitNumber);

        return (
          <div className="unit-box" key={unit.unitNumber}>
            <div className="unit-header">
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  cursor: examMode === "mid-term" ? "pointer" : "default",
                }}
              >
                {examMode === "mid-term" ? (
                  <input
                    type="checkbox"
                    checked={allChecked}
                    onChange={(e) => onToggleUnit(unit.unitNumber, e.target.checked)}
                  />
                ) : null}
                <span>
                  Unit {unit.unitNumber}: {unit.title}
                </span>
              </label>

              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="badge badge-neutral">{unit.topics.length} topics</span>
                <button
                  type="button"
                  className={`collapse-toggle ${isUnitEditing ? "active" : ""}`}
                  aria-expanded={isUnitEditing}
                  onClick={() => toggleUnitEdit(unit.unitNumber)}
                >
                  <Pencil size={12} aria-hidden="true" />
                  {isUnitEditing ? "Done" : "Edit topics"}
                </button>
              </div>
            </div>

            <ul className="topic-list">
              {unit.topics.map((t, idx) => {
                const key = topicKey(unit.unitNumber, t.name);
                const isEditing =
                  isUnitEditing && editing?.unitNumber === unit.unitNumber && editing.index === idx;
                const isMergingThis =
                  isUnitEditing && merging?.unitNumber === unit.unitNumber && merging.sourceName === t.name;
                const otherTopics = unit.topics.filter((x) => x.name !== t.name);

                return (
                  <li key={`${key}-${idx}`} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div className="topic-row">
                      {isEditing ? (
                        <div style={{ display: "flex", flex: 1, gap: 6, alignItems: "center" }}>
                          <input
                            className="input"
                            style={{ flex: 1, fontSize: "0.84rem", padding: "4px 8px" }}
                            value={editing.value}
                            maxLength={80}
                            autoFocus
                            onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                commitRename(unit.unitNumber, t.name);
                              } else if (e.key === "Escape") {
                                setEditing(null);
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => commitRename(unit.unitNumber, t.name)}
                            aria-label="Save topic name"
                          >
                            <Check size={13} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setEditing(null)}
                            aria-label="Cancel rename"
                          >
                            <X size={13} aria-hidden="true" />
                          </button>
                        </div>
                      ) : (
                        <>
                          <label>
                            {examMode === "mid-term" ? (
                              <input
                                type="checkbox"
                                checked={coveredTopicKeys.has(key)}
                                onChange={() => onToggleTopic(key)}
                              />
                            ) : null}
                            <span>{t.name}</span>
                            {t.unclear ? (
                              <span className="badge badge-warn" title={t.unclearReason ?? "Flagged for review"}>
                                <AlertTriangle size={11} aria-hidden="true" /> Unclear
                              </span>
                            ) : null}
                          </label>

                          {isUnitEditing ? (
                            <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() =>
                                  setEditing({ unitNumber: unit.unitNumber, index: idx, value: t.name })
                                }
                                title="Rename topic"
                                aria-label={`Rename ${t.name}`}
                              >
                                <Pencil size={13} aria-hidden="true" />
                              </button>
                              {otherTopics.length > 0 ? (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  onClick={() => {
                                    const firstTarget = otherTopics[0].name;
                                    const combined = `${firstTarget} and ${t.name}`;
                                    setMerging(
                                      isMergingThis
                                        ? null
                                        : {
                                            unitNumber: unit.unitNumber,
                                            sourceName: t.name,
                                            targetName: firstTarget,
                                            mergedName: combined.length <= 80 ? combined : firstTarget,
                                          },
                                    );
                                  }}
                                  title="Merge into another topic"
                                  aria-label={`Merge ${t.name}`}
                                >
                                  <GitMerge size={13} aria-hidden="true" />
                                </button>
                              ) : null}
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => removeTopic(unit.unitNumber, idx)}
                                aria-label={`Remove ${t.name}`}
                              >
                                <Trash2 size={14} aria-hidden="true" />
                              </button>
                            </div>
                          ) : null}
                        </>
                      )}
                    </div>

                    {isMergingThis ? (
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 6,
                          alignItems: "center",
                          padding: "8px 10px",
                          borderRadius: 6,
                          background: "var(--surface-subtle)",
                          border: "1px solid var(--border)",
                          fontSize: "0.82rem",
                        }}
                      >
                        <span className="muted-note">Merge into:</span>
                        <select
                          className="input"
                          style={{ fontSize: "0.82rem", padding: "4px 8px" }}
                          value={merging.targetName}
                          onChange={(e) =>
                            setMerging({
                              ...merging,
                              targetName: e.target.value,
                              mergedName: e.target.value,
                            })
                          }
                        >
                          {otherTopics.map((ot) => (
                            <option key={ot.name} value={ot.name}>
                              {ot.name}
                            </option>
                          ))}
                        </select>
                        <input
                          className="input"
                          style={{ flex: 1, minWidth: 160, fontSize: "0.82rem", padding: "4px 8px" }}
                          value={merging.mergedName}
                          maxLength={80}
                          placeholder="Merged topic name"
                          onChange={(e) => setMerging({ ...merging, mergedName: e.target.value })}
                        />
                        <button type="button" className="btn btn-primary btn-sm" onClick={commitMerge}>
                          Merge
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMerging(null)}>
                          Cancel
                        </button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>

            {isUnitEditing ? (
              <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
                <input
                  type="text"
                  className="input"
                  style={{ flex: 1, fontSize: "0.82rem", padding: "5px 8px" }}
                  placeholder="Add topic..."
                  maxLength={80}
                  value={newTopics[unit.unitNumber] ?? ""}
                  onChange={(e) => setNewTopics((prev) => ({ ...prev, [unit.unitNumber]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addTopic(unit.unitNumber);
                    }
                  }}
                />
                <button type="button" className="btn btn-sm" onClick={() => addTopic(unit.unitNumber)}>
                  <Plus size={13} aria-hidden="true" /> Add
                </button>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
