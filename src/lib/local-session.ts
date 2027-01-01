import type { ExamMode, PaperItem, PaperType, QuestionRecord, Syllabus } from "./schemas";

export const LOCAL_SESSION_STORAGE_KEY = "study-planner.session.v1";

export interface SavedPaperMeta {
  id: string;
  label: string;
  paperType: PaperType;
  pageCount: number;
  detectedPaperType?: PaperType | null;
  detectedHeaderText?: string | null;
  headerMismatchDismissed?: boolean;
  detectedCourseCode?: string | null;
  detectedSubjectName?: string | null;
  subjectMismatchChoice?: "keep" | null;
}

export interface SavedStudySession {
  version: 1;
  savedAt: string;
  examMode: ExamMode;
  hasManualExamMode: boolean;
  syllabus: Syllabus | null;
  papers: SavedPaperMeta[];
  questions: QuestionRecord[];
  coveredTopicKeys: string[];
  doneTopicKeys: string[];
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Strips all image data URLs and page blobs so uploaded images are NEVER persisted in browser storage.
 */
export function buildSavedSessionPayload(params: {
  examMode: ExamMode;
  hasManualExamMode: boolean;
  syllabus: Syllabus | null;
  papers: PaperItem[];
  questions: QuestionRecord[];
  coveredTopicKeys: Set<string>;
  doneTopicKeys: Set<string>;
}): SavedStudySession {
  return {
    version: 1,
    savedAt: new Date().toISOString(),
    examMode: params.examMode,
    hasManualExamMode: params.hasManualExamMode,
    syllabus: params.syllabus,
    papers: params.papers.map((p) => ({
      id: p.id,
      label: p.label,
      paperType: p.paperType,
      pageCount: p.pages.length,
      ...(p.detectedPaperType !== undefined ? { detectedPaperType: p.detectedPaperType } : {}),
      ...(p.detectedHeaderText !== undefined ? { detectedHeaderText: p.detectedHeaderText } : {}),
      ...(p.headerMismatchDismissed !== undefined
        ? { headerMismatchDismissed: p.headerMismatchDismissed }
        : {}),
      ...(p.detectedCourseCode !== undefined ? { detectedCourseCode: p.detectedCourseCode } : {}),
      ...(p.detectedSubjectName !== undefined ? { detectedSubjectName: p.detectedSubjectName } : {}),
      ...(p.subjectMismatchChoice !== undefined ? { subjectMismatchChoice: p.subjectMismatchChoice } : {}),
    })),
    questions: params.questions,
    coveredTopicKeys: Array.from(params.coveredTopicKeys),
    doneTopicKeys: Array.from(params.doneTopicKeys),
  };
}

/**
 * Restores papers from saved metadata with empty in-memory pages (no images stored).
 */
export function restorePapersFromMeta(saved: SavedPaperMeta[]): PaperItem[] {
  return saved.map((m) => ({
    id: m.id,
    label: m.label,
    paperType: m.paperType,
    pages: [],
    ...(m.detectedPaperType !== undefined ? { detectedPaperType: m.detectedPaperType } : {}),
    ...(m.detectedHeaderText !== undefined ? { detectedHeaderText: m.detectedHeaderText } : {}),
    ...(m.headerMismatchDismissed !== undefined
      ? { headerMismatchDismissed: m.headerMismatchDismissed }
      : {}),
    ...(m.detectedCourseCode !== undefined ? { detectedCourseCode: m.detectedCourseCode } : {}),
    ...(m.detectedSubjectName !== undefined ? { detectedSubjectName: m.detectedSubjectName } : {}),
    ...(m.subjectMismatchChoice !== undefined ? { subjectMismatchChoice: m.subjectMismatchChoice } : {}),
  }));
}

export function saveStudySession(
  payload: SavedStudySession,
  storage: StorageLike | null = getDefaultStorage(),
): { ok: boolean; unavailable: boolean } {
  if (!storage) return { ok: false, unavailable: true };
  try {
    const serialized = JSON.stringify(payload);
    // Double safety guard: never write base64 image data URLs
    if (serialized.includes("data:image/")) {
      return { ok: false, unavailable: false };
    }
    storage.setItem(LOCAL_SESSION_STORAGE_KEY, serialized);
    return { ok: true, unavailable: false };
  } catch {
    return { ok: false, unavailable: true };
  }
}

export function loadStudySession(
  storage: StorageLike | null = getDefaultStorage(),
): { session: SavedStudySession | null; unavailable: boolean } {
  if (!storage) return { session: null, unavailable: true };
  try {
    const raw = storage.getItem(LOCAL_SESSION_STORAGE_KEY);
    if (!raw) return { session: null, unavailable: false };
    const parsed = JSON.parse(raw) as Partial<SavedStudySession> | null;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.papers) || !Array.isArray(parsed.questions)) {
      return { session: null, unavailable: false };
    }
    if (parsed.examMode !== "mid-term" && parsed.examMode !== "term-end") {
      return { session: null, unavailable: false };
    }
    // Strip any stray data URL if someone tampered with storage
    const safePapers: SavedPaperMeta[] = parsed.papers
      .filter((p): p is SavedPaperMeta => Boolean(p && typeof p.id === "string" && typeof p.label === "string"))
      .map((p) => ({
        id: p.id,
        label: p.label,
        paperType: p.paperType === "term-end" ? "term-end" : "mid-term",
        pageCount: typeof p.pageCount === "number" && p.pageCount >= 0 ? p.pageCount : 0,
        detectedPaperType:
          p.detectedPaperType === "mid-term" || p.detectedPaperType === "term-end"
            ? p.detectedPaperType
            : null,
        detectedHeaderText: typeof p.detectedHeaderText === "string" ? p.detectedHeaderText : null,
        headerMismatchDismissed: Boolean(p.headerMismatchDismissed),
        detectedCourseCode: typeof p.detectedCourseCode === "string" ? p.detectedCourseCode : null,
        detectedSubjectName: typeof p.detectedSubjectName === "string" ? p.detectedSubjectName : null,
        subjectMismatchChoice: p.subjectMismatchChoice === "keep" ? "keep" : null,
      }));

    return {
      session: {
        version: 1,
        savedAt: typeof parsed.savedAt === "string" ? parsed.savedAt : new Date().toISOString(),
        examMode: parsed.examMode,
        hasManualExamMode: Boolean(parsed.hasManualExamMode),
        syllabus:
          parsed.syllabus && typeof parsed.syllabus === "object" && Array.isArray(parsed.syllabus.units)
            ? parsed.syllabus
            : null,
        papers: safePapers,
        questions: parsed.questions.filter(
          (q): q is QuestionRecord =>
            Boolean(q && typeof q.id === "string" && typeof q.paperId === "string" && typeof q.text === "string"),
        ),
        coveredTopicKeys: Array.isArray(parsed.coveredTopicKeys)
          ? parsed.coveredTopicKeys.filter((k): k is string => typeof k === "string")
          : [],
        doneTopicKeys: Array.isArray(parsed.doneTopicKeys)
          ? parsed.doneTopicKeys.filter((k): k is string => typeof k === "string")
          : [],
      },
      unavailable: false,
    };
  } catch {
    return { session: null, unavailable: true };
  }
}

export function clearStudySession(
  storage: StorageLike | null = getDefaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(LOCAL_SESSION_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}
