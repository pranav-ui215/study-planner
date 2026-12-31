"use client";

import { AlertTriangle, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { type ExamMode, type Syllabus, topicKey } from "@/lib/schemas";

interface SyllabusEditorProps {
  syllabus: Syllabus;
  examMode: ExamMode;
  coveredTopicKeys: Set<string>;
  onToggleTopic: (key: string) => void;
  onToggleUnit: (unitNumber: number, checked: boolean) => void;
  onChangeSyllabus: (next: Syllabus) => void;
}

export function SyllabusEditor({
  syllabus,
  examMode,
  coveredTopicKeys,
  onToggleTopic,
  onToggleUnit,
  onChangeSyllabus,
}: SyllabusEditorProps) {
  const [newTopics, setNewTopics] = useState<Record<number, string>>({});

  function addTopic(unitNumber: number) {
    const name = (newTopics[unitNumber] ?? "").trim();
    if (!name) return;
    onChangeSyllabus({
      ...syllabus,
      units: syllabus.units.map((u) =>
        u.unitNumber === unitNumber
          ? {
              ...u,
              topics: [...u.topics, { name, unclear: false, unclearReason: null }],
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
  }

  return (
    <div>
      {syllabus.subjectTitle ? (
        <div style={{ fontSize: "0.88rem", fontWeight: 600, marginBottom: 10 }}>
          Subject: {syllabus.subjectTitle}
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
        <p className="card-desc" style={{ marginBottom: 10 }}>
          Tick the topics covered in your Mid-term (Units 1 and 2 are ticked by default).
        </p>
      ) : null}

      {syllabus.units.map((unit) => {
        const unitKeys = unit.topics.map((t) => topicKey(unit.unitNumber, t.name));
        const allChecked = unitKeys.length > 0 && unitKeys.every((k) => coveredTopicKeys.has(k));
        return (
          <div className="unit-box" key={unit.unitNumber}>
            <div className="unit-header">
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: examMode === "mid-term" ? "pointer" : "default" }}>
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
              <span className="badge badge-neutral">{unit.topics.length} topics</span>
            </div>

            <ul className="topic-list">
              {unit.topics.map((t, idx) => {
                const key = topicKey(unit.unitNumber, t.name);
                return (
                  <li className="topic-row" key={`${key}-${idx}`}>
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
                          <AlertTriangle size={11} /> Unclear
                        </span>
                      ) : null}
                    </label>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => removeTopic(unit.unitNumber, idx)}
                      aria-label={`Remove ${t.name}`}
                    >
                      <Trash2 size={14} />
                    </button>
                  </li>
                );
              })}
            </ul>

            <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
              <input
                type="text"
                className="input"
                style={{ flex: 1, fontSize: "0.82rem", padding: "4px 8px" }}
                placeholder="Add topic..."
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
                <Plus size={13} /> Add
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
