import type { Syllabus } from "./schemas";

export const MAX_TOPIC_LENGTH = 80;
export const MAX_UNIT_TITLE_LENGTH = 120;
export const MAX_SUBJECT_TITLE_LENGTH = 150;
export const MAX_QUESTION_NUMBER_LENGTH = 40;
export const MAX_EITHER_OR_LENGTH = 40;
export const MAX_QUESTION_TEXT_LENGTH = 2000;
export const MAX_REASON_LENGTH = 300;
export const MAX_TOPICS_PER_UNIT = 60;
export const MAX_UNITS_PER_PAGE = 30;
export const MAX_QUESTIONS_PER_PAGE = 40;

export class ModelOutputParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelOutputParseError";
  }
}

export function shortenText(value: string, maxLen: number): { text: string; shortened: boolean } {
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return { text: cleaned, shortened: false };
  const budget = Math.max(1, maxLen - 3);
  const sliced = cleaned.slice(0, budget);
  const lastSpace = sliced.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(budget * 0.55) ? sliced.slice(0, lastSpace) : sliced;
  return { text: `${cut.replace(/[\s,;:.]+$/, "")}...`, shortened: true };
}

export function splitLongTopicName(rawName: string): Array<{
  name: string;
  wasModified: boolean;
  reason: string | null;
}> {
  const cleaned = rawName.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  if (cleaned.length <= MAX_TOPIC_LENGTH) {
    return [{ name: cleaned, wasModified: false, reason: null }];
  }

  // First pass: split on semicolons, newlines, bullets, or sentence breaks
  let parts = cleaned
    .split(/\s*[;\n•|]+\s*|\.\s+(?=[A-Z0-9])/)
    .map((s) => s.replace(/^[-–—*\s]+/, "").replace(/[.,;:\s]+$/, "").trim())
    .filter(Boolean);

  // Second pass: split any still-long chunk on commas / " and " only if it produces meaningful pieces
  const expanded: string[] = [];
  for (const part of parts) {
    if (part.length <= MAX_TOPIC_LENGTH) {
      expanded.push(part);
      continue;
    }
    const subParts = part
      .split(/\s*,\s*/)
      .map((s) => s.replace(/^and\s+/i, "").trim())
      .filter((s) => s.length >= 3);
    if (subParts.length >= 2) {
      expanded.push(...subParts);
    } else {
      expanded.push(part);
    }
  }

  parts = expanded.slice(0, MAX_TOPICS_PER_UNIT);

  const results: Array<{ name: string; wasModified: boolean; reason: string | null }> = [];
  const didSplit = parts.length > 1;

  for (const part of parts) {
    const { text, shortened } = shortenText(part, MAX_TOPIC_LENGTH);
    if (!text) continue;
    const reason =
      didSplit && shortened
        ? "Long syllabus paragraph was split and shortened — please review."
        : didSplit
          ? "Long syllabus paragraph was split into separate topics — please review."
          : "Topic name exceeded 80 characters and was shortened — please review.";
    results.push({ name: text, wasModified: true, reason });
  }

  return results;
}

export function normalizeSyllabusOutput(raw: unknown): Syllabus {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ModelOutputParseError(
      "Could not read structured syllabus data from this page. Please retry or check image clarity/rotation.",
    );
  }

  const obj = raw as Record<string, unknown>;
  const rawUnits = obj.units;
  if (!Array.isArray(rawUnits)) {
    throw new ModelOutputParseError(
      "Could not find syllabus units in the model response. Please retry or check image clarity/rotation.",
    );
  }

  const unclearItems: string[] = [];
  const addUnclearItem = (msg: string) => {
    const { text } = shortenText(msg, MAX_REASON_LENGTH);
    if (text && unclearItems.length < 50 && !unclearItems.includes(text)) {
      unclearItems.push(text);
    }
  };

  if (Array.isArray(obj.unclearItems)) {
    for (const item of obj.unclearItems) {
      if (typeof item === "string" && item.trim()) addUnclearItem(item);
    }
  }

  let subjectTitle: string | null = null;
  if (typeof obj.subjectTitle === "string" && obj.subjectTitle.trim()) {
    const s = shortenText(obj.subjectTitle, MAX_SUBJECT_TITLE_LENGTH);
    subjectTitle = s.text;
    if (s.shortened) addUnclearItem("Subject title was long and shortened — please review.");
  }

  const units: Syllabus["units"] = [];

  for (const entry of rawUnits.slice(0, MAX_UNITS_PER_PAGE)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      addUnclearItem("One unreadable unit entry was skipped — please verify.");
      continue;
    }

    const u = entry as Record<string, unknown>;
    const unitNum = Number(u.unitNumber);
    if (!Number.isInteger(unitNum) || unitNum < 1 || unitNum > 30) {
      addUnclearItem("A unit with an invalid unit number was skipped — please verify.");
      continue;
    }

    const rawTitle = typeof u.title === "string" && u.title.trim() ? u.title : `Unit ${unitNum}`;
    const titleResult = shortenText(rawTitle, MAX_UNIT_TITLE_LENGTH);
    if (titleResult.shortened) {
      addUnclearItem(`Unit ${unitNum} title was long and shortened — please review.`);
    }

    const rawTopics = Array.isArray(u.topics) ? u.topics : [];
    const normalizedTopics: Syllabus["units"][number]["topics"] = [];
    const seenNames = new Set<string>();

    for (const tEntry of rawTopics) {
      if (normalizedTopics.length >= MAX_TOPICS_PER_UNIT) {
        addUnclearItem(`Unit ${unitNum} had more than ${MAX_TOPICS_PER_UNIT} topics — extras were trimmed.`);
        break;
      }

      let rawTopicName = "";
      let modelUnclear = false;
      let modelReason: string | null = null;

      if (typeof tEntry === "string") {
        rawTopicName = tEntry;
      } else if (tEntry && typeof tEntry === "object" && !Array.isArray(tEntry)) {
        const t = tEntry as Record<string, unknown>;
        if (typeof t.name === "string") rawTopicName = t.name;
        modelUnclear = Boolean(t.unclear);
        if (typeof t.unclearReason === "string" && t.unclearReason.trim()) {
          modelReason = shortenText(t.unclearReason, MAX_REASON_LENGTH).text;
        }
      }

      if (!rawTopicName.trim()) continue;

      const splitItems = splitLongTopicName(rawTopicName);
      for (const piece of splitItems) {
        if (normalizedTopics.length >= MAX_TOPICS_PER_UNIT) break;
        const dedupeKey = piece.name.toLowerCase();
        if (seenNames.has(dedupeKey)) continue;
        seenNames.add(dedupeKey);

        const isUnclear = modelUnclear || piece.wasModified;
        const reason = piece.reason ?? modelReason;
        normalizedTopics.push({
          name: piece.name,
          unclear: isUnclear,
          unclearReason: isUnclear ? reason : null,
        });

        if (piece.wasModified) {
          addUnclearItem(`Unit ${unitNum}: "${piece.name}" was split/shortened from a long entry — please review.`);
        }
      }
    }

    units.push({
      unitNumber: unitNum,
      title: titleResult.text,
      topics: normalizedTopics,
    });
  }

  return { subjectTitle, units, unclearItems };
}

export interface NormalizedPaperQuestion {
  questionNumber: string | null;
  text: string;
  marks: number | null;
  eitherOrGroup: string | null;
  unit: number | null;
  topic: string | null;
  status: "clear" | "unclear";
  unclearReasons: string[];
}

export function normalizePaperPageOutput(raw: unknown): {
  questions: NormalizedPaperQuestion[];
  pageWarnings: string[];
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ModelOutputParseError(
      "Could not read structured questions from this page. Please retry or check image clarity/rotation.",
    );
  }

  const obj = raw as Record<string, unknown>;
  const rawQuestions = obj.questions;
  if (!Array.isArray(rawQuestions)) {
    throw new ModelOutputParseError(
      "Could not find extracted questions in the model response. Please retry or check image clarity/rotation.",
    );
  }

  const pageWarnings: string[] = [];
  const addWarning = (msg: string) => {
    const { text } = shortenText(msg, MAX_REASON_LENGTH);
    if (text && pageWarnings.length < 20 && !pageWarnings.includes(text)) {
      pageWarnings.push(text);
    }
  };

  if (Array.isArray(obj.pageWarnings)) {
    for (const w of obj.pageWarnings) {
      if (typeof w === "string" && w.trim()) addWarning(w);
    }
  }

  const questions: NormalizedPaperQuestion[] = [];

  for (const entry of rawQuestions.slice(0, MAX_QUESTIONS_PER_PAGE)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      addWarning("One unreadable question entry was skipped — please verify on the page.");
      continue;
    }

    const q = entry as Record<string, unknown>;
    const rawText = typeof q.text === "string" ? q.text : "";
    if (!rawText.trim()) {
      addWarning("One empty question entry was skipped — please verify on the page.");
      continue;
    }

    const reasons: string[] = [];
    const addReason = (msg: string) => {
      const { text } = shortenText(msg, MAX_REASON_LENGTH);
      if (text && reasons.length < 10 && !reasons.includes(text)) reasons.push(text);
    };

    if (Array.isArray(q.unclearReasons)) {
      for (const r of q.unclearReasons) {
        if (typeof r === "string" && r.trim()) addReason(r);
      }
    }

    const textRes = shortenText(rawText, MAX_QUESTION_TEXT_LENGTH);
    if (textRes.shortened) {
      addReason("Question text was very long and shortened — please check the page.");
    }

    let questionNumber: string | null = null;
    if (typeof q.questionNumber === "string" && q.questionNumber.trim()) {
      const res = shortenText(q.questionNumber, MAX_QUESTION_NUMBER_LENGTH);
      questionNumber = res.text;
      if (res.shortened) addReason("Question number label was shortened — please review.");
    }

    let marks: number | null = null;
    if (q.marks !== null && q.marks !== undefined && q.marks !== "") {
      const parsed = Number(q.marks);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 200) {
        marks = parsed;
      } else {
        addReason("Returned marks value was invalid — please check the page.");
      }
    }

    let eitherOrGroup: string | null = null;
    if (typeof q.eitherOrGroup === "string" && q.eitherOrGroup.trim()) {
      const res = shortenText(q.eitherOrGroup, MAX_EITHER_OR_LENGTH);
      eitherOrGroup = res.text;
      if (res.shortened) addReason("Either/or group label was shortened — please review.");
    }

    let unit: number | null = null;
    if (q.unit !== null && q.unit !== undefined && q.unit !== "") {
      const parsed = Number(q.unit);
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 30) {
        unit = parsed;
      } else {
        addReason("Returned unit number was invalid — please verify.");
      }
    }

    let topic: string | null = null;
    if (typeof q.topic === "string" && q.topic.trim()) {
      const pieces = splitLongTopicName(q.topic);
      if (pieces.length > 0) {
        topic = pieces[0].name;
        if (pieces[0].wasModified) {
          addReason("Topic name exceeded 80 characters and was shortened — please review.");
        }
      }
    }

    const hasNullCritical = marks === null || unit === null || !topic;
    const status: "clear" | "unclear" =
      q.status === "unclear" || hasNullCritical || reasons.length > 0 ? "unclear" : "clear";

    questions.push({
      questionNumber,
      text: textRes.text,
      marks,
      eitherOrGroup,
      unit,
      topic,
      status,
      unclearReasons: reasons,
    });
  }

  return { questions, pageWarnings };
}
