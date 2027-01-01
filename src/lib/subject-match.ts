import type { PaperItem, QuestionRecord, Syllabus } from "./schemas";

export type SubjectMismatchKind =
  | "header-code"
  | "header-subject"
  | "mostly-unmatched"
  | "multiple"
  | null;

export interface SubjectMismatchResult {
  isMismatch: boolean;
  excluded: boolean;
  reasons: string[];
  kind: SubjectMismatchKind;
}

const SUBJECT_STOPWORDS = new Set([
  "course",
  "subject",
  "paper",
  "exam",
  "examination",
  "test",
  "sample",
  "made",
  "up",
  "practice",
  "original",
  "synthetic",
  "mid",
  "term",
  "end",
  "final",
  "finals",
  "sem",
  "semester",
  "sessional",
  "internal",
  "assessment",
  "cat",
  "fat",
  "tee",
  "see",
  "question",
  "questions",
  "introduction",
  "intro",
  "fundamentals",
  "basics",
  "principles",
  "concepts",
  "department",
  "school",
  "university",
  "college",
  "engineering",
  "science",
  "btech",
  "bsc",
  "msc",
  "mtech",
  "system",
  "systems",
  "design",
  "analysis",
  "applications",
  "application",
  "computer",
  "lab",
  "laboratory",
  "of",
  "and",
  "the",
  "to",
  "for",
  "in",
  "with",
  "on",
  "at",
  "by",
]);

export function normalizeCourseCode(raw: string | null | undefined): string | null {
  const cleaned = (raw ?? "").trim().toUpperCase().replace(/[\s_\-/:.]+/g, "");
  // Must contain at least one letter and one digit to look like a real course code
  if (!cleaned || cleaned.length < 3 || cleaned.length > 20) return null;
  if (!/[A-Z]/.test(cleaned) || !/\d/.test(cleaned)) return null;
  return cleaned;
}

export function tokenizeSubjectName(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  const words = raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !SUBJECT_STOPWORDS.has(w));
  return Array.from(new Set(words));
}

function buildAcronym(tokens: string[]): string {
  return tokens.map((t) => t[0] ?? "").join("");
}

function extractParenAcronyms(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const matches = raw.match(/\(([A-Za-z]{2,8})\)/g) ?? [];
  return matches.map((m) => m.slice(1, -1).toLowerCase());
}

const KNOWN_ACRONYMS: Record<string, string[]> = {
  dbms: ["database", "management"],
  os: ["operating", "system"],
  cn: ["computer", "network"],
  dsa: ["data", "structure"],
  ai: ["artificial", "intelligence"],
  ml: ["machine", "learning"],
  se: ["software", "engineering"],
  toc: ["theory", "computation"],
  coa: ["computer", "organization"],
  cd: ["compiler", "design"],
};

function matchesKnownAcronym(rawA: string | null | undefined, rawB: string | null | undefined): boolean {
  const wordsOf = (s: string | null | undefined) =>
    (s ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ")
      .split(/\s+/)
      .filter(Boolean);
  const aWords = wordsOf(rawA);
  const bWords = wordsOf(rawB);
  const check = (shortWords: string[], longWords: string[]) => {
    for (const s of shortWords) {
      const keywords = KNOWN_ACRONYMS[s];
      if (!keywords) continue;
      if (keywords.every((kw) => longWords.some((lw) => lw.startsWith(kw)))) {
        return true;
      }
    }
    return false;
  };
  return check(aWords, bWords) || check(bWords, aWords);
}

/**
 * Checks whether two visible subject names clearly refer to the same subject.
 * Returns true if they share significant words or matching acronyms (e.g. DBMS <-> Database Management Systems).
 */
export function subjectNamesLikelyMatch(
  syllabusTitle: string | null | undefined,
  paperSubject: string | null | undefined,
): boolean {
  if (matchesKnownAcronym(syllabusTitle, paperSubject)) return true;

  const aTokens = tokenizeSubjectName(syllabusTitle);
  const bTokens = tokenizeSubjectName(paperSubject);
  if (aTokens.length === 0 || bTokens.length === 0) return true; // not enough info to conflict

  const aSet = new Set(aTokens);
  for (const w of bTokens) {
    if (aSet.has(w)) return true;
  }

  // Acronym check: e.g. "DBMS" <-> "Database Management Systems"
  const aAcronym = buildAcronym(aTokens);
  const bAcronym = buildAcronym(bTokens);
  const aParens = extractParenAcronyms(syllabusTitle);
  const bParens = extractParenAcronyms(paperSubject);

  const aAllShort = new Set([...aTokens.filter((w) => w.length <= 6), aAcronym, ...aParens]);
  const bAllShort = new Set([...bTokens.filter((w) => w.length <= 6), bAcronym, ...bParens]);

  for (const s of bAllShort) {
    if (s.length >= 2 && aAllShort.has(s)) return true;
  }

  // Prefix stem match for singular/plural or derived words (e.g. "database" vs "databases", "network" vs "networks")
  for (const wa of aTokens) {
    for (const wb of bTokens) {
      if (wa.length >= 5 && wb.length >= 5) {
        const minPref = Math.min(wa.length, wb.length, 6);
        if (wa.slice(0, minPref) === wb.slice(0, minPref)) return true;
      }
    }
  }

  return false;
}

/**
 * Evaluates whether a paper appears to belong to a different subject than the syllabus.
 * - Never blocks a paper just because its header is missing or unreadable.
 * - Flags course code mismatch, subject name mismatch (unless codes match), or when
 *   most extracted questions (strictly > 50%, minimum 3 questions extracted WITH a syllabus)
 *   match no syllabus topic.
 */
export function evaluatePaperSubjectMismatch(params: {
  paper: Pick<
    PaperItem,
    "id" | "detectedCourseCode" | "detectedSubjectName" | "subjectMismatchChoice"
  >;
  syllabus: Pick<Syllabus, "subjectTitle" | "courseCode" | "units"> | null;
  paperQuestions: Array<
    Pick<QuestionRecord, "unit" | "topic" | "extractedWithoutSyllabus">
  >;
}): SubjectMismatchResult {
  const { paper, syllabus, paperQuestions } = params;
  if (!syllabus) {
    return { isMismatch: false, excluded: false, reasons: [], kind: null };
  }

  const reasons: string[] = [];
  const kinds: Array<"header-code" | "header-subject" | "mostly-unmatched"> = [];

  const sylCode = normalizeCourseCode(syllabus.courseCode);
  const paperCode = normalizeCourseCode(paper.detectedCourseCode);
  const codesBothPresent = Boolean(sylCode && paperCode);
  const codesMatch = codesBothPresent && sylCode === paperCode;

  if (codesBothPresent && !codesMatch) {
    kinds.push("header-code");
    reasons.push(
      `Course code differs: syllabus is ${syllabus.courseCode?.trim()}, paper header says ${paper.detectedCourseCode?.trim()}.`,
    );
  }

  // Only compare subject names when both are visible AND course codes don't already match
  if (
    !codesMatch &&
    syllabus.subjectTitle?.trim() &&
    paper.detectedSubjectName?.trim() &&
    !subjectNamesLikelyMatch(syllabus.subjectTitle, paper.detectedSubjectName)
  ) {
    kinds.push("header-subject");
    reasons.push(
      `Subject name differs: syllabus is "${syllabus.subjectTitle.trim()}", paper header says "${paper.detectedSubjectName.trim()}".`,
    );
  }

  // Unmatched-questions majority check (only for questions extracted WITH a syllabus)
  const hasSyllabusUnits = syllabus.units.length > 0;
  const eligibleQs = hasSyllabusUnits
    ? paperQuestions.filter((q) => !q.extractedWithoutSyllabus)
    : [];
  if (eligibleQs.length >= 3) {
    const unmatchedCount = eligibleQs.filter((q) => q.unit === null || !q.topic?.trim()).length;
    if (unmatchedCount > eligibleQs.length / 2) {
      kinds.push("mostly-unmatched");
      reasons.push(
        `${unmatchedCount} of ${eligibleQs.length} extracted questions matched no syllabus topic.`,
      );
    }
  }

  const isMismatch = reasons.length > 0;
  const kind: SubjectMismatchKind =
    kinds.length === 0 ? null : kinds.length === 1 ? kinds[0] : "multiple";
  const excluded = isMismatch && paper.subjectMismatchChoice !== "keep";

  return { isMismatch, excluded, reasons, kind };
}
