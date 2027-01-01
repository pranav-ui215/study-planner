import type { QuestionTable, Syllabus } from "./schemas";

export const MAX_TOPIC_LENGTH = 80;
export const MAX_UNIT_TITLE_LENGTH = 120;
export const MAX_SUBJECT_TITLE_LENGTH = 150;
export const MAX_COURSE_CODE_LENGTH = 32;
export const MAX_QUESTION_NUMBER_LENGTH = 40;
export const MAX_EITHER_OR_LENGTH = 40;
export const MAX_EITHER_OR_BRANCH_LENGTH = 20;
export const MAX_QUESTION_TEXT_LENGTH = 2000;
export const MAX_REASON_LENGTH = 300;
export const MAX_EXAM_HEADER_LENGTH = 120;
export const MAX_TOPICS_PER_UNIT = 60;
export const MAX_UNITS_PER_PAGE = 30;
export const MAX_QUESTIONS_PER_PAGE = 40;
export const MAX_TABLES_PER_QUESTION = 3;
export const MAX_TABLE_COLS = 10;
export const MAX_TABLE_ROWS = 25;
export const MAX_TABLE_CELL_LENGTH = 200;
export const MAX_TABLE_CONTEXT_LENGTH = 1200;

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

const VAGUE_TOPIC_RE =
  /^(overview|levels?|importance|introduction|intro|basics?|types?|features?|concepts?|applications?|examples?|need|summary|fundamentals?|objectives?|outcomes?|scope|purpose|significance|characteristics|advantages?|disadvantages?|benefits?|limitations?)$/i;

const EXCLUDED_ROW_RE =
  /\b(guest\s+lecture|invited\s+talk|industry\s+lecture|seminar|workshop|lab\s+experiment|practical\s+list|assignment\s+\d*|text\s*book|reference\s+book|evaluation\s+scheme|assessment\s+rubric|grading\s+scheme|continuous\s+internal\s+assessment|course\s+outcome)\b/i;

const NON_SYLLABUS_UNCLEAR_RE =
  /\b(lab|experiment|practical|assignment|guest\s+lecture|text\s*book|reference|assessment|grading|evaluation|rubric|no\s+syllabus|non-syllabus|no\s+theory)\b/i;

export function isVagueTopicName(name: string): boolean {
  return VAGUE_TOPIC_RE.test(name.replace(/[:.,;!?]+$/g, "").trim());
}

export function isExcludedNonSyllabusTopic(name: string): boolean {
  return EXCLUDED_ROW_RE.test(name);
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

  // Second pass: split any still-long chunk on commas, then merge tiny remnants back with neighbors
  const expanded: string[] = [];
  for (const part of parts) {
    if (part.length <= MAX_TOPIC_LENGTH) {
      expanded.push(part);
      continue;
    }
    const subParts = part
      .split(/\s*,\s*/)
      .map((s) => s.replace(/^and\s+/i, "").trim())
      .filter((s) => s.length >= 2);
    if (subParts.length >= 2) {
      // Merge short fragments (like "2NF", "3NF", "BCNF") back onto the preceding phrase while <= MAX_TOPIC_LENGTH
      const coalesced: string[] = [];
      for (const sp of subParts) {
        const last = coalesced[coalesced.length - 1];
        if (last && (sp.length <= 12 || isVagueTopicName(sp)) && `${last}, ${sp}`.length <= MAX_TOPIC_LENGTH) {
          coalesced[coalesced.length - 1] = `${last}, ${sp}`;
        } else {
          coalesced.push(sp);
        }
      }
      expanded.push(...coalesced);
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
      if (typeof item === "string" && item.trim() && !NON_SYLLABUS_UNCLEAR_RE.test(item)) {
        addUnclearItem(item);
      }
    }
  }

  let subjectTitle: string | null = null;
  if (typeof obj.subjectTitle === "string" && obj.subjectTitle.trim()) {
    const s = shortenText(obj.subjectTitle, MAX_SUBJECT_TITLE_LENGTH);
    subjectTitle = s.text;
    if (s.shortened) addUnclearItem("Subject title was long and shortened — please review.");
  }

  let courseCode: string | null = null;
  if (typeof obj.courseCode === "string" && obj.courseCode.trim()) {
    courseCode = shortenText(obj.courseCode.toUpperCase(), MAX_COURSE_CODE_LENGTH).text;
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
    // Skip any unit that is purely a guest lecture, lab, assignment, textbook, or assessment section
    if (isExcludedNonSyllabusTopic(rawTitle) && !/\bunit\s*\d+/i.test(rawTitle)) {
      continue;
    }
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
      // Drop standalone guest lecture / lab / assignment / textbook rows
      if (isExcludedNonSyllabusTopic(rawTopicName)) continue;

      const splitItems = splitLongTopicName(rawTopicName);
      for (const piece of splitItems) {
        if (normalizedTopics.length >= MAX_TOPICS_PER_UNIT) break;
        if (isExcludedNonSyllabusTopic(piece.name)) continue;
        // Skip bare vague standalone words like "Overview", "Levels", "Importance"
        if (isVagueTopicName(piece.name)) continue;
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

  return { subjectTitle, courseCode, units, unclearItems };
}

export function normalizeQuestionTables(rawTables: unknown): {
  tables: QuestionTable[];
  reasons: string[];
} {
  if (!Array.isArray(rawTables) || rawTables.length === 0) {
    return { tables: [], reasons: [] };
  }

  const tables: QuestionTable[] = [];
  const reasons: string[] = [];
  const addReason = (msg: string) => {
    if (!reasons.includes(msg)) reasons.push(msg);
  };

  if (rawTables.length > MAX_TABLES_PER_QUESTION) {
    addReason(`Only the first ${MAX_TABLES_PER_QUESTION} tables were kept — please check the page.`);
  }

  for (const rawEntry of rawTables.slice(0, MAX_TABLES_PER_QUESTION)) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      addReason("One unreadable table entry was skipped — please check the page.");
      continue;
    }

    const entry = rawEntry as Record<string, unknown>;
    const rawHeaders = Array.isArray(entry.headers) ? entry.headers : [];
    const rawRows = Array.isArray(entry.rows) ? entry.rows : [];

    // Determine column count (capped strictly to MAX_TABLE_COLS)
    let maxRowLen = 0;
    for (const r of rawRows) {
      if (Array.isArray(r) && r.length > maxRowLen) maxRowLen = r.length;
    }
    const desiredCols = Math.max(rawHeaders.length, maxRowLen);
    if (desiredCols === 0) continue;

    if (desiredCols > MAX_TABLE_COLS) {
      addReason(`Table had more than ${MAX_TABLE_COLS} columns and was trimmed — please review.`);
    }
    const colCount = Math.min(desiredCols, MAX_TABLE_COLS);

    let hasBlankOrMissingCell = false;
    let hasShortenedCell = false;

    const headers: string[] = [];
    for (let c = 0; c < colCount; c += 1) {
      const val = rawHeaders[c];
      const textVal = typeof val === "string" ? val : val === null || val === undefined ? "" : String(val);
      const shortened = shortenText(textVal, MAX_TABLE_CELL_LENGTH);
      if (shortened.shortened) hasShortenedCell = true;
      if (!shortened.text) hasBlankOrMissingCell = true;
      headers.push(shortened.text);
    }

    if (rawRows.length > MAX_TABLE_ROWS) {
      addReason(`Table had more than ${MAX_TABLE_ROWS} rows and was trimmed — please review.`);
    }

    const rows: string[][] = [];
    for (const r of rawRows.slice(0, MAX_TABLE_ROWS)) {
      if (!Array.isArray(r)) {
        hasBlankOrMissingCell = true;
        continue;
      }
      if (r.length !== colCount && r.length < colCount) {
        hasBlankOrMissingCell = true;
      }
      const rowCells: string[] = [];
      for (let c = 0; c < colCount; c += 1) {
        const val = r[c];
        const textVal = typeof val === "string" ? val : val === null || val === undefined ? "" : String(val);
        const shortened = shortenText(textVal, MAX_TABLE_CELL_LENGTH);
        if (shortened.shortened) hasShortenedCell = true;
        if (!shortened.text) hasBlankOrMissingCell = true;
        rowCells.push(shortened.text);
      }
      rows.push(rowCells);
    }

    if (hasBlankOrMissingCell) {
      addReason("Table has blank or unreadable cell(s) — verify on the page before trusting.");
    }
    if (hasShortenedCell) {
      addReason("One or more long table cells were shortened — please check the page.");
    }

    const beforeText =
      typeof entry.beforeText === "string" && entry.beforeText.trim()
        ? shortenText(entry.beforeText, MAX_TABLE_CONTEXT_LENGTH).text
        : null;
    const afterText =
      typeof entry.afterText === "string" && entry.afterText.trim()
        ? shortenText(entry.afterText, MAX_TABLE_CONTEXT_LENGTH).text
        : null;

    tables.push({ beforeText, headers, rows, afterText });
  }

  return { tables, reasons };
}

export interface NormalizedPaperQuestion {
  questionNumber: string | null;
  text: string;
  marks: number | null;
  eitherOrGroup: string | null;
  eitherOrBranch: string | null;
  unit: number | null;
  topic: string | null;
  status: "clear" | "unclear";
  unclearReasons: string[];
  tables?: QuestionTable[];
}

export function normalizePaperPageOutput(raw: unknown): {
  questions: NormalizedPaperQuestion[];
  pageWarnings: string[];
  detectedExamType: "mid-term" | "term-end" | null;
  detectedExamHeader: string | null;
  detectedCourseCode: string | null;
  detectedSubjectName: string | null;
  trailingOrPending: boolean;
  startsWithOr: boolean;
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

    let eitherOrBranch: string | null = null;
    if (eitherOrGroup && typeof q.eitherOrBranch === "string" && q.eitherOrBranch.trim()) {
      const res = shortenText(q.eitherOrBranch, MAX_EITHER_OR_BRANCH_LENGTH);
      eitherOrBranch = res.text.toUpperCase();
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

    const { tables, reasons: tableReasons } = normalizeQuestionTables(q.tables);
    for (const tr of tableReasons) addReason(tr);

    const hasNullCritical = marks === null || unit === null || !topic;
    const status: "clear" | "unclear" =
      q.status === "unclear" || hasNullCritical || reasons.length > 0 ? "unclear" : "clear";

    questions.push({
      questionNumber,
      text: textRes.text,
      marks,
      eitherOrGroup,
      eitherOrBranch,
      unit,
      topic,
      status,
      unclearReasons: reasons,
      ...(tables.length > 0 ? { tables } : {}),
    });
  }

  let detectedExamType: "mid-term" | "term-end" | null = null;
  if (typeof obj.detectedExamType === "string") {
    const norm = obj.detectedExamType.trim().toLowerCase();
    if (norm === "mid-term" || norm === "term-end") {
      detectedExamType = norm;
    }
  }

  let detectedExamHeader: string | null = null;
  if (detectedExamType && typeof obj.detectedExamHeader === "string" && obj.detectedExamHeader.trim()) {
    detectedExamHeader = shortenText(obj.detectedExamHeader, MAX_EXAM_HEADER_LENGTH).text;
  }

  let detectedCourseCode: string | null = null;
  if (typeof obj.detectedCourseCode === "string" && obj.detectedCourseCode.trim()) {
    detectedCourseCode = shortenText(obj.detectedCourseCode.toUpperCase(), MAX_COURSE_CODE_LENGTH).text;
  }

  let detectedSubjectName: string | null = null;
  if (typeof obj.detectedSubjectName === "string" && obj.detectedSubjectName.trim()) {
    detectedSubjectName = shortenText(obj.detectedSubjectName, MAX_SUBJECT_TITLE_LENGTH).text;
  }

  const trailingOrPending = Boolean(obj.trailingOrPending);
  const startsWithOr = Boolean(obj.startsWithOr);

  return {
    questions,
    pageWarnings,
    detectedExamType,
    detectedExamHeader,
    detectedCourseCode,
    detectedSubjectName,
    trailingOrPending,
    startsWithOr,
  };
}

export interface NormalizedQuestionTag {
  id: string;
  unit: number | null;
  topic: string | null;
  reason: string | null;
}

export function normalizeQuestionTagsOutput(
  raw: unknown,
  allowedIds: Set<string>,
): NormalizedQuestionTag[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ModelOutputParseError(
      "Could not read topic tags from the model response. Please retry.",
    );
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.tags)) {
    throw new ModelOutputParseError(
      "Could not find topic tag entries in the model response. Please retry.",
    );
  }

  const results: NormalizedQuestionTag[] = [];
  const seen = new Set<string>();

  for (const entry of obj.tags) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const t = entry as Record<string, unknown>;
    const id = typeof t.id === "string" ? t.id.trim() : "";
    if (!id || !allowedIds.has(id) || seen.has(id)) continue;
    seen.add(id);

    let unit: number | null = null;
    if (t.unit !== null && t.unit !== undefined && t.unit !== "") {
      const parsed = Number(t.unit);
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 30) {
        unit = parsed;
      }
    }

    let topic: string | null = null;
    if (typeof t.topic === "string" && t.topic.trim()) {
      const pieces = splitLongTopicName(t.topic);
      if (pieces.length > 0) topic = pieces[0].name;
    }

    let reason: string | null = null;
    if (typeof t.reason === "string" && t.reason.trim()) {
      reason = shortenText(t.reason, MAX_REASON_LENGTH).text;
    }

    results.push({ id, unit, topic, reason });
  }

  return results;
}
