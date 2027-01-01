"use client";

import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  FileUp,
  Info,
  Loader2,
  RotateCcw,
  RotateCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { addUsage, estimateCostUsd, formatUsd } from "@/lib/cost";
import {
  type QueuedBlockedReason,
  type SyllabusExitKind,
  computePacingDelayMs,
  formatQueuedBlockedMessage,
  resolvePostSyllabusAction,
} from "@/lib/extraction-queue";
import { runWithPageRetry } from "@/lib/extraction-retry";
import {
  buildSavedSessionPayload,
  clearStudySession,
  loadStudySession,
  restorePapersFromMeta,
  saveStudySession,
} from "@/lib/local-session";
import {
  buildPreviousPageHint,
  linkCrossPageOrAlternatives,
} from "@/lib/or-grouping";
import {
  dataUrlToBlob,
  renderPdfToJpegs,
  resizeImageFileToJpeg,
  rotateImageDataUrl,
} from "@/lib/pdf-client";
import {
  computeTopicRankings,
  formatStudyMapSummary,
  resolveAutoExamMode,
} from "@/lib/ranking";
import { evaluatePaperSubjectMismatch } from "@/lib/subject-match";
import {
  type SkippedFile,
  detectPaperTypeFromFilename,
  detectPaperTypeFromFilenames,
  partitionSelectedFiles,
  planPaperBatches,
} from "@/lib/paper-upload";
import { createSampleBundle } from "@/lib/sample-data";
import {
  type ExamMode,
  type PaperItem,
  type PaperType,
  type QuestionRecord,
  type Syllabus,
  type TokenUsage,
  UPLOAD_LIMITS,
  topicKey,
} from "@/lib/schemas";
import { PagePreviewModal } from "./PagePreviewModal";
import { QuestionsEditor } from "./QuestionsEditor";
import { SyllabusEditor } from "./SyllabusEditor";
import { TopicsRanking } from "./TopicsRanking";
import { ThemeToggle } from "./ThemeToggle";

interface ServerConfig {
  uploadsEnabled: boolean;
  modelConfigured: boolean;
  provider: "gemini" | "bedrock";
  modelLabel: string;
  recommendedDelayMs: number;
}

interface SyllabusPageItem {
  pageNumber: number;
  dataUrl: string;
  rotation: number;
  extracted: boolean;
  skipped?: boolean;
  unitsFound?: number;
  error: string | null;
}

type ActiveTab = "rankings" | "questions" | "syllabus";

function defaultCoveredKeys(syllabus: Syllabus): Set<string> {
  const next = new Set<string>();
  for (const unit of syllabus.units) {
    if (unit.unitNumber === 1 || unit.unitNumber === 2) {
      for (const topic of unit.topics) {
        next.add(topicKey(unit.unitNumber, topic.name));
      }
    }
  }
  return next;
}

function mergeSyllabus(existing: Syllabus | null, incoming: Syllabus): Syllabus {
  const unitMap = new Map(
    (existing?.units ?? []).map((u) => [u.unitNumber, { ...u, topics: [...u.topics] }]),
  );

  for (const u of incoming.units) {
    const prev = unitMap.get(u.unitNumber);
    if (!prev) {
      unitMap.set(u.unitNumber, { ...u, topics: [...u.topics] });
    } else {
      // Keep the more descriptive title when a unit continues across pages
      const prevGeneric = /^unit\s+\d+$/i.test(prev.title.trim());
      const incomingGeneric = /^unit\s+\d+$/i.test(u.title.trim());
      if ((prevGeneric && !incomingGeneric) || (!incomingGeneric && u.title.length > prev.title.length && prev.title.length < 15)) {
        prev.title = u.title;
      }

      const seen = new Set(prev.topics.map((t) => t.name.trim().toLowerCase()));
      for (const t of u.topics) {
        const key = t.name.trim().toLowerCase();
        if (!seen.has(key)) {
          prev.topics.push(t);
          seen.add(key);
        }
      }
    }
  }

  const unclearSet = new Set([...(existing?.unclearItems ?? []), ...(incoming.unclearItems ?? [])]);
  return {
    subjectTitle: existing?.subjectTitle ?? incoming.subjectTitle ?? null,
    courseCode: existing?.courseCode ?? incoming.courseCode ?? null,
    units: Array.from(unitMap.values()).sort((a, b) => a.unitNumber - b.unitNumber),
    unclearItems: Array.from(unclearSet),
  };
}

export function StudyPlannerApp() {
  const [config, setConfig] = useState<ServerConfig>({
    uploadsEnabled: true,
    modelConfigured: false,
    provider: "gemini",
    modelLabel: "Google Gemini",
    recommendedDelayMs: 4500,
  });
  const [examMode, setExamMode] = useState<ExamMode>("mid-term");
  const [activeTab, setActiveTab] = useState<ActiveTab>("rankings");
  const [sortBy, setSortBy] = useState<"papers" | "marks">("papers");
  const [includeMidTermInTermEnd, setIncludeMidTermInTermEnd] = useState(false);

  const [syllabus, setSyllabus] = useState<Syllabus | null>(null);
  const [syllabusPages, setSyllabusPages] = useState<SyllabusPageItem[]>([]);
  const [coveredTopicKeys, setCoveredTopicKeys] = useState<Set<string>>(new Set());
  const [doneTopicKeys, setDoneTopicKeys] = useState<Set<string>>(new Set());
  const [studyHoursBudget, setStudyHoursBudget] = useState<number | null>(null);
  const [topicHoursOverrides, setTopicHoursOverrides] = useState<Record<string, number>>({});
  const [hasHydratedSession, setHasHydratedSession] = useState(false);
  const [restoredFromBrowser, setRestoredFromBrowser] = useState(false);
  const [storageUnavailable, setStorageUnavailable] = useState(false);

  const [papers, setPapers] = useState<PaperItem[]>([]);
  const [questions, setQuestions] = useState<QuestionRecord[]>([]);
  const [isSampleMode, setIsSampleMode] = useState(false);

  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [extractingKind, setExtractingKind] = useState<"syllabus" | "papers" | "tagging" | null>(null);
  const [preparingSyllabus, setPreparingSyllabus] = useState(false);
  const [preparingPapers, setPreparingPapers] = useState(false);
  const [papersQueued, setPapersQueued] = useState(false);
  const [queuedBlockedReason, setQueuedBlockedReason] = useState<QueuedBlockedReason>(null);
  const [queuedBlockedFailedCount, setQueuedBlockedFailedCount] = useState(0);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [quotaBanner, setQuotaBanner] = useState<string | null>(null);
  const [skippedFiles, setSkippedFiles] = useState<SkippedFile[]>([]);
  const [pendingUpload, setPendingUpload] = useState<{
    pdfs: File[];
    images: File[];
    initialSkipped: SkippedFile[];
    imageGrouping: "combined" | "separate";
    pdfTypes: Array<PaperType | null>;
    imageTypes: Array<PaperType | null>;
    combinedImageType: PaperType | null;
  } | null>(null);
  const [usage, setUsage] = useState<TokenUsage>({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });

  const [highlightedQuestionId, setHighlightedQuestionId] = useState<string | null>(null);
  const [openEditSignal, setOpenEditSignal] = useState<{ questionId: string; nonce: number } | null>(null);
  const [preview, setPreview] = useState<{ title: string; subtitle?: string; dataUrl: string } | null>(null);
  const [inFlightSyllabusPage, setInFlightSyllabusPage] = useState<number | null>(null);
  const [inFlightPaperPage, setInFlightPaperPage] = useState<{ paperId: string; pageNumber: number } | null>(null);
  const [showSyllabusThumbs, setShowSyllabusThumbs] = useState(false);
  const [expandedPaperThumbs, setExpandedPaperThumbs] = useState<Set<string>>(new Set());

  const abortRef = useRef<AbortController | null>(null);
  const manualExamModeRef = useRef(false);
  const examModeRef = useRef<ExamMode>("mid-term");
  const extractingKindRef = useRef<"syllabus" | "papers" | "tagging" | null>(null);
  const papersQueuedRef = useRef(false);
  const lastRequestFinishedAtRef = useRef<number | null>(null);
  const activeRunIdRef = useRef(0);
  const syllabusDataRef = useRef<Syllabus | null>(null);
  const syllabusPagesRef = useRef<SyllabusPageItem[]>([]);
  const papersDataRef = useRef<PaperItem[]>([]);
  const syllabusRef = useRef<HTMLElement | null>(null);
  const papersRef = useRef<HTMLElement | null>(null);
  const resultsRef = useRef<HTMLElement | null>(null);
  const syllabusSkippedRef = useRef<Set<number>>(new Set());
  const paperSkippedRef = useRef<Set<string>>(new Set());
  const syllabusInputRef = useRef<HTMLInputElement | null>(null);
  const paperInputRef = useRef<HTMLInputElement | null>(null);

  const paperPageKey = (paperId: string, pageNumber: number) => `${paperId}::${pageNumber}`;

  function updateSyllabus(next: Syllabus | null | ((prev: Syllabus | null) => Syllabus | null)) {
    const resolved = typeof next === "function" ? next(syllabusDataRef.current) : next;
    syllabusDataRef.current = resolved;
    setSyllabus(resolved);
  }

  function updateSyllabusPages(updater: (prev: SyllabusPageItem[]) => SyllabusPageItem[]) {
    const resolved = updater(syllabusPagesRef.current);
    syllabusPagesRef.current = resolved;
    setSyllabusPages(resolved);
  }

  function updatePapers(updater: (prev: PaperItem[]) => PaperItem[]) {
    const resolved = updater(papersDataRef.current);
    papersDataRef.current = resolved;
    setPapers(resolved);
  }

  function countPendingPaperPages(list: PaperItem[]): number {
    return list.reduce(
      (sum, p) =>
        sum +
        p.pages.filter((pg) => !pg.extracted && !paperSkippedRef.current.has(paperPageKey(p.id, pg.pageNumber))).length,
      0,
    );
  }

  function clearQueueState() {
    papersQueuedRef.current = false;
    setPapersQueued(false);
    setQueuedBlockedReason(null);
    setQueuedBlockedFailedCount(0);
  }

  useEffect(() => {
    fetch("/api/config")
      .then((res) => res.json())
      .then((data: ServerConfig) => setConfig(data))
      .catch(() => {
        // Keep safe defaults
      });
  }, []);

  // Restore saved study map and progress ticks from this browser only (never uploaded images)
  useEffect(() => {
    const { session, unavailable } = loadStudySession();
    if (unavailable) {
      setStorageUnavailable(true);
    } else if (session) {
      const hasData =
        Boolean(session.syllabus) ||
        session.papers.length > 0 ||
        session.questions.length > 0 ||
        session.doneTopicKeys.length > 0;
      if (hasData) {
        setExamMode(session.examMode);
        examModeRef.current = session.examMode;
        manualExamModeRef.current = session.hasManualExamMode;
        updateSyllabus(session.syllabus);
        updatePapers(() => restorePapersFromMeta(session.papers));
        setQuestions(session.questions);
        setCoveredTopicKeys(new Set(session.coveredTopicKeys));
        setDoneTopicKeys(new Set(session.doneTopicKeys));
        setStudyHoursBudget(session.studyHoursBudget ?? null);
        setTopicHoursOverrides(session.topicHoursOverrides ?? {});
        setRestoredFromBrowser(true);
      }
    }
    setHasHydratedSession(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist study map & progress ticks to this browser only (skipping sample mode and empty sessions)
  useEffect(() => {
    if (!hasHydratedSession || isSampleMode) return;
    const hasData =
      Boolean(syllabus) ||
      papers.length > 0 ||
      questions.length > 0 ||
      doneTopicKeys.size > 0;
    if (!hasData) return;

    const payload = buildSavedSessionPayload({
      examMode,
      hasManualExamMode: manualExamModeRef.current,
      syllabus,
      papers,
      questions,
      coveredTopicKeys,
      doneTopicKeys,
      studyHoursBudget,
      topicHoursOverrides,
    });
    const res = saveStudySession(payload);
    if (res.unavailable) {
      setStorageUnavailable(true);
    }
  }, [hasHydratedSession, isSampleMode, examMode, syllabus, papers, questions, coveredTopicKeys, doneTopicKeys, studyHoursBudget, topicHoursOverrides]);

  useEffect(() => {
    if (!pendingUpload) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPendingUpload(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pendingUpload]);

  const totalPaperPages = papers.reduce((sum, p) => sum + p.pages.length, 0);
  const unclearCount = questions.filter((q) => q.status === "unclear").length;
  const hasReadySyllabus = Boolean(syllabus && syllabus.units.length > 0);

  const paperMismatchMap = useMemo(() => {
    const byPaperId = new Map<string, QuestionRecord[]>();
    for (const q of questions) {
      let list = byPaperId.get(q.paperId);
      if (!list) {
        list = [];
        byPaperId.set(q.paperId, list);
      }
      list.push(q);
    }
    const map = new Map<string, ReturnType<typeof evaluatePaperSubjectMismatch>>();
    for (const p of papers) {
      map.set(
        p.id,
        evaluatePaperSubjectMismatch({
          paper: p,
          syllabus,
          paperQuestions: byPaperId.get(p.id) ?? [],
        }),
      );
    }
    return map;
  }, [papers, syllabus, questions]);

  const mismatchedPapers = useMemo(
    () =>
      papers
        .map((p) => ({
          paperId: p.id,
          paperLabel: p.label,
          check: paperMismatchMap.get(p.id),
        }))
        .filter((x) => Boolean(x.check?.excluded))
        .map((x) => ({
          paperId: x.paperId,
          paperLabel: x.paperLabel,
          reasons: x.check!.reasons,
        })),
    [papers, paperMismatchMap],
  );

  const includedPapers = papers.filter((p) => !paperMismatchMap.get(p.id)?.excluded);
  const midTermPaperCount = includedPapers.filter((p) => p.paperType === "mid-term").length;
  const termEndPaperCount = includedPapers.filter((p) => p.paperType === "term-end").length;
  const uploadsBlocked = !config.uploadsEnabled || !config.modelConfigured;

  const rankingResult = useMemo(
    () =>
      computeTopicRankings({
        syllabus,
        papers,
        questions,
        examMode,
        coveredTopicKeys,
        includeMidTermInTermEnd,
        sortBy,
      }),
    [syllabus, papers, questions, examMode, coveredTopicKeys, includeMidTermInTermEnd, sortBy],
  );

  function handleLoadSample() {
    activeRunIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    extractingKindRef.current = null;
    setExtractingKind(null);
    setPreparingSyllabus(false);
    setPreparingPapers(false);
    clearQueueState();
    lastRequestFinishedAtRef.current = null;

    const sample = createSampleBundle();
    setErrorBanner(null);
    setQuotaBanner(null);
    setSkippedFiles([]);
    setPendingUpload(null);
    setBusyMessage(null);
    setIsSampleMode(true);
    setRestoredFromBrowser(false);
    setDoneTopicKeys(new Set());
    setStudyHoursBudget(null);
    setTopicHoursOverrides({});
    syllabusSkippedRef.current.clear();
    paperSkippedRef.current.clear();
    updateSyllabus(sample.syllabus);
    updateSyllabusPages(() => []);
    setCoveredTopicKeys(defaultCoveredKeys(sample.syllabus));
    updatePapers(() => sample.papers);
    setQuestions(sample.questions);
    setUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    setActiveTab("rankings");
    window.setTimeout(() => {
      resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  }

  function handleReset() {
    activeRunIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    extractingKindRef.current = null;
    setExtractingKind(null);
    setPreparingSyllabus(false);
    setPreparingPapers(false);
    clearQueueState();
    lastRequestFinishedAtRef.current = null;

    setIsSampleMode(false);
    setRestoredFromBrowser(false);
    clearStudySession();
    manualExamModeRef.current = false;
    examModeRef.current = "mid-term";
    setExamMode("mid-term");
    syllabusSkippedRef.current.clear();
    paperSkippedRef.current.clear();
    setInFlightSyllabusPage(null);
    setInFlightPaperPage(null);
    setShowSyllabusThumbs(false);
    setExpandedPaperThumbs(new Set());
    updateSyllabus(null);
    updateSyllabusPages(() => []);
    setCoveredTopicKeys(new Set());
    setDoneTopicKeys(new Set());
    setStudyHoursBudget(null);
    setTopicHoursOverrides({});
    updatePapers(() => []);
    setQuestions([]);
    setUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    setErrorBanner(null);
    setSkippedFiles([]);
    setPendingUpload(null);
    setBusyMessage(null);
    setHighlightedQuestionId(null);
  }

  async function handleSyllabusUpload(file: File | undefined) {
    if (!file) return;
    setErrorBanner(null);
    if (file.type !== "application/pdf") {
      setErrorBanner("Syllabus must be a PDF file.");
      return;
    }
    if (file.size > UPLOAD_LIMITS.syllabusMaxFileBytes) {
      setErrorBanner(`Syllabus PDF exceeds ${Math.round(UPLOAD_LIMITS.syllabusMaxFileBytes / (1024 * 1024))} MB limit.`);
      return;
    }

    try {
      setPreparingSyllabus(true);
      const rendered = await renderPdfToJpegs(file, UPLOAD_LIMITS.syllabusMaxPages);
      setIsSampleMode(false);
      syllabusSkippedRef.current.clear();
      setQueuedBlockedReason(null);
      setQueuedBlockedFailedCount(0);
      updateSyllabusPages(() =>
        rendered.map((p) => ({ ...p, rotation: 0, extracted: false, error: null })),
      );
      setPreparingSyllabus(false);
    } catch (err) {
      setPreparingSyllabus(false);
      setErrorBanner(err instanceof Error ? err.message : "Could not read syllabus PDF.");
    }
  }

  async function handleRotateSyllabusPage(pageNumber: number, delta: 90 | -90) {
    try {
      const target = syllabusPagesRef.current.find((p) => p.pageNumber === pageNumber);
      if (!target) return;
      const rotated = await rotateImageDataUrl(target.dataUrl, delta);
      updateSyllabusPages((prev) =>
        prev.map((p) =>
          p.pageNumber === pageNumber
            ? { ...p, dataUrl: rotated, rotation: (p.rotation + delta + 360) % 360 }
            : p,
        ),
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Could not rotate syllabus page.");
    }
  }

  async function waitWithCountdown(
    ms: number,
    nextLabel: string,
    signal: AbortSignal,
    shouldCancelWait?: () => boolean,
  ) {
    if (ms <= 0) return;
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (signal.aborted) {
        const err = new Error("Cancelled");
        err.name = "AbortError";
        throw err;
      }
      if (shouldCancelWait?.()) {
        return;
      }
      const remainingSec = Math.ceil((end - Date.now()) / 1000);
      setBusyMessage(`Pacing rate limit: waiting ${remainingSec}s before ${nextLabel}...`);
      const step = Math.min(300, end - Date.now());
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(resolve, step);
        const onAbort = () => {
          window.clearTimeout(timer);
          const err = new Error("Cancelled");
          err.name = "AbortError";
          reject(err);
        };
        signal.addEventListener("abort", onAbort, { once: true });
      });
    }
  }

  async function handleExtractSyllabus(
    onlyFailed = false,
    options?: { requeuePapers?: boolean },
  ) {
    if (extractingKindRef.current !== null) return;
    const currentPages = syllabusPagesRef.current;
    const pendingPages = currentPages.filter((p) =>
      onlyFailed
        ? !p.extracted && !syllabusSkippedRef.current.has(p.pageNumber) && Boolean(p.error)
        : !p.extracted && !syllabusSkippedRef.current.has(p.pageNumber),
    );
    if (pendingPages.length === 0) return;

    setErrorBanner(null);
    setQueuedBlockedReason(null);
    setQueuedBlockedFailedCount(0);
    if (options?.requeuePapers) {
      papersQueuedRef.current = true;
      setPapersQueued(true);
    }

    const controller = new AbortController();
    const runId = ++activeRunIdRef.current;
    abortRef.current = controller;
    extractingKindRef.current = "syllabus";
    setExtractingKind("syllabus");

    let merged: Syllabus | null = syllabusDataRef.current;
    let done = 0;
    let failedCount = 0;
    let exitKind: SyllabusExitKind = "completed";
    let shouldAutoStartPapers = false;

    try {
      for (const page of pendingPages) {
        // Check live skip ref before waiting or sending
        if (syllabusSkippedRef.current.has(page.pageNumber)) continue;

        const pacingDelay = computePacingDelayMs(
          lastRequestFinishedAtRef.current,
          config.recommendedDelayMs,
        );
        if (pacingDelay > 0) {
          await waitWithCountdown(
            pacingDelay,
            `syllabus page ${page.pageNumber} (${done + 1}/${pendingPages.length})`,
            controller.signal,
            () => syllabusSkippedRef.current.has(page.pageNumber),
          );
        }

        // Re-check live skip ref after pacing countdown
        if (syllabusSkippedRef.current.has(page.pageNumber)) continue;

        done += 1;
        setBusyMessage(`Extracting syllabus page ${page.pageNumber} (${done}/${pendingPages.length})...`);
        const latestPage = syllabusPagesRef.current.find((p) => p.pageNumber === page.pageNumber) ?? page;
        const blob = await dataUrlToBlob(latestPage.dataUrl);

        const outcome = await runWithPageRetry<{
          skippedByUser?: boolean;
          data?: Syllabus;
          usage?: TokenUsage;
        }>({
          maxRetries: 2,
          delaysMs: [4000, 8000],
          signal: controller.signal,
          waitFn: async (ms, nextAttempt, isOverloaded, sig) => {
            if (!sig) return;
            await waitWithCountdown(
              ms,
              isOverloaded
                ? `retrying syllabus page ${page.pageNumber} on fallback model (attempt ${nextAttempt}/3)`
                : `retrying syllabus page ${page.pageNumber} (attempt ${nextAttempt}/3)`,
              sig,
              () => syllabusSkippedRef.current.has(page.pageNumber),
            );
          },
          execute: async (_attempt, preferFallback) => {
            // Final live skip check right before every fetch (initial or retry)
            if (syllabusSkippedRef.current.has(page.pageNumber)) {
              return { ok: true, value: { skippedByUser: true } };
            }

            const form = new FormData();
            form.append("file", new File([blob], `syllabus-p${page.pageNumber}.jpg`, { type: "image/jpeg" }));
            form.append("pageNumber", String(page.pageNumber));
            form.append("totalPages", String(syllabusPagesRef.current.length));
            if (preferFallback) form.append("preferFallback", "1");
            if (merged && merged.units.length > 0) {
              const summary = merged.units
                .map((u) => {
                  const tail = u.topics.slice(-2).map((t) => t.name).join("; ");
                  return `Unit ${u.unitNumber}: ${u.title}${tail ? ` (latest topics: ${tail})` : ""}`;
                })
                .join("\n");
              form.append("existingUnitsSummary", summary.slice(0, 3800));
            }

            setInFlightSyllabusPage(page.pageNumber);
            try {
              const res = await fetch("/api/extract-syllabus", {
                method: "POST",
                body: form,
                signal: controller.signal,
              });
              const payload = await res.json().catch(() => ({}));
              if (!res.ok) {
                return {
                  ok: false,
                  status: res.status,
                  code: typeof payload.code === "string" ? payload.code : null,
                  error: typeof payload.error === "string" ? payload.error : null,
                };
              }
              return { ok: true, value: payload as { data: Syllabus; usage?: TokenUsage } };
            } finally {
              lastRequestFinishedAtRef.current = Date.now();
              setInFlightSyllabusPage(null);
            }
          },
        });

        if (!outcome.ok) {
          updateSyllabusPages((prev) =>
            prev.map((x) =>
              x.pageNumber === page.pageNumber ? { ...x, error: outcome.error } : x,
            ),
          );
          if (outcome.isQuota) {
            setQuotaBanner(outcome.error);
            exitKind = "quota";
            break;
          }
          failedCount += 1;
          exitKind = "failed";
          continue;
        }

        if (outcome.value.skippedByUser || !outcome.value.data) {
          continue;
        }

        const incoming = outcome.value.data;
        merged = mergeSyllabus(merged, incoming);
        updateSyllabus(merged);
        setCoveredTopicKeys((prev) => {
          const next = new Set(prev);
          if (merged) {
            for (const unit of merged.units) {
              if (unit.unitNumber === 1 || unit.unitNumber === 2) {
                for (const topic of unit.topics) {
                  next.add(topicKey(unit.unitNumber, topic.name));
                }
              }
            }
          }
          return next;
        });
        updateSyllabusPages((prev) =>
          prev.map((x) =>
            x.pageNumber === page.pageNumber
              ? { ...x, extracted: true, unitsFound: incoming.units.length, error: null }
              : x,
          ),
        );
        if (outcome.value.usage) {
          setUsage((prev) => addUsage(prev, outcome.value.usage as TokenUsage));
        }
      }

      if (failedCount > 0 && exitKind !== "quota") {
        setErrorBanner(
          `${failedCount} syllabus ${failedCount === 1 ? "page" : "pages"} failed after retries. Completed pages were kept — see the Failed Pages panel below to retry or skip.`,
        );
      }
      if (activeRunIdRef.current === runId) {
        setBusyMessage(null);
      }
    } catch (err) {
      if (activeRunIdRef.current === runId) {
        setBusyMessage(null);
      }
      if ((err as { name?: string })?.name === "AbortError") {
        exitKind = "cancelled";
      } else {
        exitKind = "failed";
        if (activeRunIdRef.current === runId) {
          setErrorBanner("Syllabus extraction stopped unexpectedly. Your completed pages are kept.");
        }
      }
    } finally {
      if (activeRunIdRef.current === runId) {
        setInFlightSyllabusPage(null);
        abortRef.current = null;
        extractingKindRef.current = null;
        setExtractingKind(null);

        const decision = resolvePostSyllabusAction({
          papersQueued: papersQueuedRef.current,
          pendingPaperPages: countPendingPaperPages(papersDataRef.current),
          exitKind,
        });
        papersQueuedRef.current = false;
        setPapersQueued(false);

        if (decision.action === "start_papers") {
          shouldAutoStartPapers = true;
        } else if (decision.action === "block") {
          setQueuedBlockedReason(decision.blockedReason);
          setQueuedBlockedFailedCount(failedCount);
        }
      }
    }

    if (shouldAutoStartPapers && activeRunIdRef.current === runId) {
      void handleExtractAllPapers(false);
    }
  }

  function handleToggleSkipSyllabusPage(pageNumber: number) {
    // Update ref synchronously BEFORE React re-renders so the running loop sees it immediately
    const wasSkipped = syllabusSkippedRef.current.has(pageNumber);
    if (wasSkipped) syllabusSkippedRef.current.delete(pageNumber);
    else syllabusSkippedRef.current.add(pageNumber);

    updateSyllabusPages((prev) =>
      prev.map((pg) =>
        pg.pageNumber === pageNumber ? { ...pg, skipped: !wasSkipped, error: null } : pg,
      ),
    );
  }

  function handleToggleSkipPaperPage(paperId: string, pageNumber: number) {
    const key = paperPageKey(paperId, pageNumber);
    const wasSkipped = paperSkippedRef.current.has(key);
    if (wasSkipped) paperSkippedRef.current.delete(key);
    else paperSkippedRef.current.add(key);

    updatePapers((prev) =>
      prev.map((p) =>
        p.id !== paperId
          ? p
          : {
              ...p,
              pages: p.pages.map((pg) =>
                pg.pageNumber === pageNumber ? { ...pg, skipped: !wasSkipped, error: null } : pg,
              ),
            },
      ),
    );
  }

  async function processPaperSelection(params: {
    pdfs: File[];
    images: File[];
    imageGrouping: "combined" | "separate";
    initialSkipped: SkippedFile[];
    pdfTypes: PaperType[];
    imageTypes: PaperType[];
    combinedImageType: PaperType | null;
  }) {
    const {
      pdfs,
      images,
      imageGrouping,
      initialSkipped,
      pdfTypes,
      imageTypes,
      combinedImageType,
    } = params;
    const skipped: SkippedFile[] = [...initialSkipped];
    const currentPapers = papersDataRef.current;
    const currentTotalPages = currentPapers.reduce((sum, p) => sum + p.pages.length, 0);
    const batches = planPaperBatches({
      pdfs,
      images,
      imageGrouping,
      fallbackType: examMode,
      existingPaperCount: currentPapers.length,
    });

    let remainingPapers = UPLOAD_LIMITS.maxPapers - currentPapers.length;
    let remainingPages = UPLOAD_LIMITS.maxTotalPaperPages - currentTotalPages;
    const createdPapers: PaperItem[] = [];
    let pdfIdx = 0;
    let imgIdx = 0;

    try {
      setPreparingPapers(true);
      for (const batch of batches) {
        const chosenPaperType: PaperType =
          batch.kind === "pdf"
            ? pdfTypes[pdfIdx++] ?? batch.paperType
            : imageGrouping === "combined" && images.length >= 2
              ? combinedImageType ?? batch.paperType
              : imageTypes[imgIdx++] ?? batch.paperType;

        if (remainingPapers <= 0) {
          for (const f of batch.files) {
            skipped.push({
              name: f.name,
              reason: `Skipped — already at the ${UPLOAD_LIMITS.maxPapers}-paper limit.`,
            });
          }
          continue;
        }
        if (remainingPages <= 0) {
          for (const f of batch.files) {
            skipped.push({
              name: f.name,
              reason: `Skipped — already at the ${UPLOAD_LIMITS.maxTotalPaperPages}-page total limit.`,
            });
          }
          continue;
        }

        if (batch.kind === "pdf") {
          const pdf = batch.files[0];
          try {
            const rendered = await renderPdfToJpegs(pdf, remainingPages);
            createdPapers.push({
              id: `paper-${crypto.randomUUID()}`,
              label: batch.label,
              paperType: chosenPaperType,
              pages: rendered.map((pg, idx) => ({
                pageNumber: idx + 1,
                dataUrl: pg.dataUrl,
                rotation: 0,
                fileName: `${pdf.name} (p.${pg.pageNumber})`,
                extracted: false,
                error: null,
              })),
            });
            remainingPapers -= 1;
            remainingPages -= rendered.length;
          } catch (err) {
            skipped.push({
              name: pdf.name,
              reason: err instanceof Error ? err.message : "Could not read PDF.",
            });
          }
        } else {
          const pagesForPaper: PaperItem["pages"] = [];
          for (const img of batch.files) {
            if (remainingPages <= 0) {
              skipped.push({
                name: img.name,
                reason: `Skipped — exceeds the ${UPLOAD_LIMITS.maxTotalPaperPages}-page total limit.`,
              });
              continue;
            }
            try {
              const dataUrl = await resizeImageFileToJpeg(img);
              pagesForPaper.push({
                pageNumber: pagesForPaper.length + 1,
                dataUrl,
                rotation: 0,
                fileName: img.name,
                extracted: false,
                error: null,
              });
              remainingPages -= 1;
            } catch (err) {
              skipped.push({
                name: img.name,
                reason: err instanceof Error ? err.message : "Could not decode image.",
              });
            }
          }

          if (pagesForPaper.length > 0) {
            createdPapers.push({
              id: `paper-${crypto.randomUUID()}`,
              label: batch.label,
              paperType: chosenPaperType,
              pages: pagesForPaper,
            });
            remainingPapers -= 1;
          }
        }
      }

      if (createdPapers.length > 0) {
        setIsSampleMode(false);
        const nextPapers = [...papersDataRef.current, ...createdPapers];
        papersDataRef.current = nextPapers;
        setPapers(nextPapers);
        const nextMode = resolveAutoExamMode({
          papers: nextPapers,
          currentMode: examModeRef.current,
          hasManualChoice: manualExamModeRef.current,
        });
        if (nextMode !== examModeRef.current) {
          examModeRef.current = nextMode;
          setExamMode(nextMode);
        }
      }
      setSkippedFiles(skipped);
      if (createdPapers.length === 0 && skipped.length > 0) {
        setErrorBanner("No files were added. Check the skipped files list below.");
      }
      setPreparingPapers(false);
    } catch (err) {
      setPreparingPapers(false);
      setSkippedFiles(skipped);
      setErrorBanner(err instanceof Error ? err.message : "Could not load past paper files.");
    }
  }

  async function handlePaperFilesUpload(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setErrorBanner(null);
    setSkippedFiles([]);

    const files = Array.from(fileList);
    if (paperInputRef.current) paperInputRef.current.value = "";

    const { pdfs, images, skipped } = partitionSelectedFiles(files);
    const currentPapers = papersDataRef.current;
    const currentTotalPages = currentPapers.reduce((sum, p) => sum + p.pages.length, 0);

    if (pdfs.length + images.length === 0) {
      setSkippedFiles(skipped);
      if (skipped.length > 0) {
        setErrorBanner("No files were added. Check the skipped files list below.");
      }
      return;
    }

    if (
      currentPapers.length >= UPLOAD_LIMITS.maxPapers ||
      currentTotalPages >= UPLOAD_LIMITS.maxTotalPaperPages
    ) {
      const reason =
        currentPapers.length >= UPLOAD_LIMITS.maxPapers
          ? `Skipped — already at the ${UPLOAD_LIMITS.maxPapers}-paper limit.`
          : `Skipped — already at the ${UPLOAD_LIMITS.maxTotalPaperPages}-page total limit.`;
      setSkippedFiles([
        ...skipped,
        ...[...pdfs, ...images].map((f) => ({ name: f.name, reason })),
      ]);
      setErrorBanner("No files were added. Check the skipped files list below.");
      return;
    }

    setPendingUpload({
      pdfs,
      images,
      initialSkipped: skipped,
      imageGrouping: images.length >= 2 ? "combined" : "separate",
      pdfTypes: pdfs.map((f) => detectPaperTypeFromFilename(f.name)),
      imageTypes: images.map((f) => detectPaperTypeFromFilename(f.name)),
      combinedImageType:
        images.length >= 2 ? detectPaperTypeFromFilenames(images.map((f) => f.name)) : null,
    });
  }

  async function handleRotatePaperPage(paperId: string, pageNumber: number, delta: 90 | -90) {
    const paper = papersDataRef.current.find((p) => p.id === paperId);
    const page = paper?.pages.find((pg) => pg.pageNumber === pageNumber);
    if (!page) return;
    try {
      const rotated = await rotateImageDataUrl(page.dataUrl, delta);
      updatePapers((prev) =>
        prev.map((p) =>
          p.id !== paperId
            ? p
            : {
                ...p,
                pages: p.pages.map((pg) =>
                  pg.pageNumber !== pageNumber
                    ? pg
                    : { ...pg, dataUrl: rotated, rotation: (pg.rotation + delta + 360) % 360 },
                ),
              },
        ),
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Could not rotate page image.");
    }
  }

  function handleRemovePaperPage(paperId: string, pageNumber: number) {
    const target = papersDataRef.current.find((p) => p.id === paperId);
    if (target) {
      for (const pg of target.pages) {
        paperSkippedRef.current.delete(paperPageKey(paperId, pg.pageNumber));
      }
      target.pages
        .filter((pg) => pg.pageNumber !== pageNumber)
        .forEach((pg, idx) => {
          if (pg.skipped) {
            paperSkippedRef.current.add(paperPageKey(paperId, idx + 1));
          }
        });
    }
    updatePapers((prev) =>
      prev
        .map((p) =>
          p.id !== paperId
            ? p
            : {
                ...p,
                pages: p.pages
                  .filter((pg) => pg.pageNumber !== pageNumber)
                  .map((pg, idx) => ({ ...pg, pageNumber: idx + 1 })),
              },
        )
        .filter((p) => p.pages.length > 0),
    );
    setQuestions((prev) => prev.filter((q) => !(q.paperId === paperId && q.pageNumber === pageNumber)));
  }

  function handleUpdatePaperMeta(paperId: string, patch: Partial<Pick<PaperItem, "label" | "paperType">>) {
    updatePapers((prev) =>
      prev.map((p) => {
        if (p.id !== paperId) return p;
        const nextType = patch.paperType ?? p.paperType;
        const matchesDetected = p.detectedPaperType && nextType === p.detectedPaperType;
        return {
          ...p,
          ...patch,
          ...(matchesDetected ? { headerMismatchDismissed: false } : {}),
        };
      }),
    );
    setQuestions((prev) =>
      prev.map((q) =>
        q.paperId === paperId
          ? {
              ...q,
              paperLabel: patch.label ?? q.paperLabel,
              paperType: patch.paperType ?? q.paperType,
            }
          : q,
      ),
    );
  }

  function handleDismissHeaderMismatch(paperId: string) {
    updatePapers((prev) =>
      prev.map((p) => (p.id === paperId ? { ...p, headerMismatchDismissed: true } : p)),
    );
  }

  function handleKeepMismatchedPaper(paperId: string) {
    updatePapers((prev) =>
      prev.map((p) => (p.id === paperId ? { ...p, subjectMismatchChoice: "keep" } : p)),
    );
  }

  function handleDeletePaper(paperId: string) {
    const target = papersDataRef.current.find((p) => p.id === paperId);
    if (target) {
      for (const pg of target.pages) {
        paperSkippedRef.current.delete(paperPageKey(paperId, pg.pageNumber));
      }
    }
    updatePapers((prev) => prev.filter((p) => p.id !== paperId));
    setQuestions((prev) => prev.filter((q) => q.paperId !== paperId));
  }

  async function handleExtractAllPapers(
    onlyFailed = false,
    options?: { ignoreSyllabus?: boolean },
  ) {
    if (extractingKindRef.current === "syllabus") {
      papersQueuedRef.current = true;
      setPapersQueued(true);
      setQueuedBlockedReason(null);
      setQueuedBlockedFailedCount(0);
      return;
    }
    if (extractingKindRef.current !== null) return;

    const papersSnapshot = papersDataRef.current;
    const pendingTotal = papersSnapshot.reduce(
      (sum, p) =>
        sum +
        p.pages.filter((pg) => {
          const pKey = paperPageKey(p.id, pg.pageNumber);
          return onlyFailed
            ? !pg.extracted && !paperSkippedRef.current.has(pKey) && Boolean(pg.error)
            : !pg.extracted && !paperSkippedRef.current.has(pKey);
        }).length,
      0,
    );
    if (pendingTotal === 0) return;

    const syllabusForRun = options?.ignoreSyllabus
      ? { units: [], unclearItems: [] }
      : syllabusDataRef.current ?? { units: [], unclearItems: [] };

    setErrorBanner(null);
    clearQueueState();
    const controller = new AbortController();
    const runId = ++activeRunIdRef.current;
    abortRef.current = controller;
    extractingKindRef.current = "papers";
    setExtractingKind("papers");

    let done = 0;
    let failedCount = 0;
    let stoppedForQuota = false;
    try {
      for (const paper of papersSnapshot) {
        if (stoppedForQuota) break;
        let prevHint = "";
        let prevPageQuestions: QuestionRecord[] = [];
        let prevTrailingOrPending = false;
        for (const pg of paper.pages) {
          const pKey = paperPageKey(paper.id, pg.pageNumber);
          const shouldProcess = onlyFailed
            ? !pg.extracted && !paperSkippedRef.current.has(pKey) && Boolean(pg.error)
            : !pg.extracted && !paperSkippedRef.current.has(pKey);
          if (!shouldProcess) continue;

          const pacingDelay = computePacingDelayMs(
            lastRequestFinishedAtRef.current,
            config.recommendedDelayMs,
          );
          if (pacingDelay > 0) {
            await waitWithCountdown(
              pacingDelay,
              `${paper.label} page ${pg.pageNumber} (${done + 1}/${pendingTotal})`,
              controller.signal,
              () => paperSkippedRef.current.has(pKey),
            );
          }

          // Re-check live skip ref after pacing countdown
          if (paperSkippedRef.current.has(pKey)) continue;

          done += 1;
          setBusyMessage(`Extracting ${paper.label} — page ${pg.pageNumber} (${done}/${pendingTotal})...`);

          const latestPaper = papersDataRef.current.find((p) => p.id === paper.id) ?? paper;
          const latestPg = latestPaper.pages.find((x) => x.pageNumber === pg.pageNumber) ?? pg;
          const blob = await dataUrlToBlob(latestPg.dataUrl);
          const outcome = await runWithPageRetry<{
            skippedByUser?: boolean;
            data?: {
              questions?: Array<
                Omit<QuestionRecord, "id" | "paperId" | "paperLabel" | "paperType" | "pageNumber">
              >;
              detectedExamType?: PaperType | null;
              detectedExamHeader?: string | null;
              detectedCourseCode?: string | null;
              detectedSubjectName?: string | null;
              trailingOrPending?: boolean;
              startsWithOr?: boolean;
            };
            usage?: TokenUsage;
          }>({
            maxRetries: 2,
            delaysMs: [4000, 8000],
            signal: controller.signal,
            waitFn: async (ms, nextAttempt, isOverloaded, sig) => {
              if (!sig) return;
              await waitWithCountdown(
                ms,
                isOverloaded
                  ? `retrying ${latestPaper.label} p.${pg.pageNumber} on fallback model (attempt ${nextAttempt}/3)`
                  : `retrying ${latestPaper.label} p.${pg.pageNumber} (attempt ${nextAttempt}/3)`,
                sig,
                () => paperSkippedRef.current.has(pKey),
              );
            },
            execute: async (_attempt, preferFallback) => {
              // Final live skip check right before every fetch (initial or retry)
              if (paperSkippedRef.current.has(pKey)) {
                return { ok: true, value: { skippedByUser: true } };
              }

              const activePaper = papersDataRef.current.find((p) => p.id === paper.id) ?? latestPaper;
              const form = new FormData();
              form.append("file", new File([blob], `${paper.id}-p${pg.pageNumber}.jpg`, { type: "image/jpeg" }));
              form.append("paperLabel", activePaper.label);
              form.append("paperType", activePaper.paperType);
              form.append("pageNumber", String(pg.pageNumber));
              form.append("totalPages", String(activePaper.pages.length));
              form.append("syllabusJson", JSON.stringify(syllabusForRun));
              if (preferFallback) form.append("preferFallback", "1");
              if (prevHint) form.append("previousQuestionHint", prevHint);

              setInFlightPaperPage({ paperId: paper.id, pageNumber: pg.pageNumber });
              try {
                const res = await fetch("/api/extract-paper-page", {
                  method: "POST",
                  body: form,
                  signal: controller.signal,
                });
                const payload = await res.json().catch(() => ({}));
                if (!res.ok) {
                  return {
                    ok: false,
                    status: res.status,
                    code: typeof payload.code === "string" ? payload.code : null,
                    error: typeof payload.error === "string" ? payload.error : null,
                  };
                }
                return { ok: true, value: payload };
              } finally {
                lastRequestFinishedAtRef.current = Date.now();
                setInFlightPaperPage(null);
              }
            },
          });

          if (!outcome.ok) {
            updatePapers((prev) =>
              prev.map((p) =>
                p.id !== paper.id
                  ? p
                  : {
                      ...p,
                      pages: p.pages.map((x) =>
                        x.pageNumber === pg.pageNumber ? { ...x, error: outcome.error } : x,
                      ),
                    },
              ),
            );
            if (outcome.isQuota) {
              setQuotaBanner(outcome.error);
              stoppedForQuota = true;
              break;
            }
            failedCount += 1;
            prevHint = "";
            prevPageQuestions = [];
            prevTrailingOrPending = false;
            continue;
          }

          if (outcome.value.skippedByUser) {
            prevHint = "";
            prevPageQuestions = [];
            prevTrailingOrPending = false;
            continue;
          }

          const activePaper = papersDataRef.current.find((p) => p.id === paper.id) ?? latestPaper;
          const extractedQuestions = outcome.value.data?.questions ?? [];
          const detectedType = outcome.value.data?.detectedExamType ?? null;
          const detectedHeader = outcome.value.data?.detectedExamHeader ?? null;
          const detectedCourseCode = outcome.value.data?.detectedCourseCode ?? null;
          const detectedSubjectName = outcome.value.data?.detectedSubjectName ?? null;
          const trailingOrPending = Boolean(outcome.value.data?.trailingOrPending);
          const startsWithOr = Boolean(outcome.value.data?.startsWithOr);
          const extractedWithoutSyllabus = syllabusForRun.units.length === 0;
          const rawNewRecords: QuestionRecord[] = extractedQuestions.map((q) => ({
            ...q,
            id: `q-${crypto.randomUUID()}`,
            paperId: paper.id,
            paperLabel: activePaper.label,
            paperType: activePaper.paperType,
            pageNumber: pg.pageNumber,
            ...(extractedWithoutSyllabus ? { extractedWithoutSyllabus: true } : {}),
          }));

          // Deterministically link OR alternatives that span a page break (e.g. Q3(a)+(b) on p.1, OR Q3(c) on p.2)
          const linked = linkCrossPageOrAlternatives({
            previousPageQuestions: prevPageQuestions,
            newPageQuestions: rawNewRecords,
            prevTrailingOrPending,
            newPageStartsWithOr: startsWithOr,
          });
          const newRecords = linked.updatedNew;
          const updatedPrevMap = new Map(linked.updatedPrevious.map((q) => [q.id, q]));

          setQuestions((prev) => [
            ...prev.map((q) => updatedPrevMap.get(q.id) ?? q),
            ...newRecords,
          ]);
          updatePapers((prev) =>
            prev.map((p) => {
              if (p.id !== paper.id) return p;
              const shouldUpdateDetected =
                detectedType !== null &&
                (!p.detectedPaperType ||
                  (detectedType !== p.paperType && p.detectedPaperType === p.paperType));
              const isNewMismatch =
                shouldUpdateDetected && detectedType !== p.detectedPaperType;
              return {
                ...p,
                ...(shouldUpdateDetected
                  ? {
                      detectedPaperType: detectedType,
                      detectedHeaderText: detectedHeader,
                      headerMismatchDismissed: isNewMismatch ? false : p.headerMismatchDismissed,
                    }
                  : {}),
                ...(!p.detectedCourseCode && detectedCourseCode
                  ? { detectedCourseCode }
                  : {}),
                ...(!p.detectedSubjectName && detectedSubjectName
                  ? { detectedSubjectName }
                  : {}),
                pages: p.pages.map((x) =>
                  x.pageNumber === pg.pageNumber ? { ...x, extracted: true, error: null } : x,
                ),
              };
            }),
          );

          if (outcome.value.usage) {
            setUsage((prev) => addUsage(prev, outcome.value.usage as TokenUsage));
          }

          prevPageQuestions = newRecords;
          prevTrailingOrPending = trailingOrPending;
          prevHint = buildPreviousPageHint(newRecords, trailingOrPending);
        }
      }

      if (!stoppedForQuota && failedCount > 0 && activeRunIdRef.current === runId) {
        setErrorBanner(
          `${failedCount} past-paper ${failedCount === 1 ? "page" : "pages"} failed after retries. Completed pages were kept — rankings may be incomplete until failed pages are retried or reviewed.`,
        );
      }
      if (activeRunIdRef.current === runId) {
        setBusyMessage(null);
        setActiveTab("rankings");
      }
    } catch (err) {
      if (activeRunIdRef.current === runId) {
        setBusyMessage(null);
        if ((err as { name?: string })?.name !== "AbortError") {
          setErrorBanner("Past-paper extraction stopped unexpectedly. Your completed pages are kept.");
        }
      }
    } finally {
      if (activeRunIdRef.current === runId) {
        setInFlightPaperPage(null);
        abortRef.current = null;
        extractingKindRef.current = null;
        setExtractingKind(null);
      }
    }
  }

  async function handleTagUntaggedQuestions(overrideTargets?: QuestionRecord[]) {
    const activeSyllabus = syllabusDataRef.current;
    if (!activeSyllabus || activeSyllabus.units.length === 0) return;
    if (extractingKindRef.current !== null) return;

    const toTag =
      overrideTargets && overrideTargets.length > 0
        ? overrideTargets
        : questions.filter((q) => Boolean(q.extractedWithoutSyllabus));
    if (toTag.length === 0) return;

    setErrorBanner(null);
    const controller = new AbortController();
    const runId = ++activeRunIdRef.current;
    abortRef.current = controller;
    extractingKindRef.current = "tagging";
    setExtractingKind("tagging");

    const batchSize = 25;
    const batches: Array<typeof toTag> = [];
    for (let i = 0; i < toTag.length; i += batchSize) {
      batches.push(toTag.slice(i, i + batchSize));
    }

    let failedBatches = 0;
    try {
      for (let b = 0; b < batches.length; b += 1) {
        const batch = batches[b];
        const pacingDelay = computePacingDelayMs(
          lastRequestFinishedAtRef.current,
          config.recommendedDelayMs,
        );
        if (pacingDelay > 0) {
          await waitWithCountdown(
            pacingDelay,
            `tagging questions (${b + 1}/${batches.length})`,
            controller.signal,
          );
        }

        setBusyMessage(
          batches.length === 1
            ? `Tagging ${batch.length} ${batch.length === 1 ? "question" : "questions"} with syllabus topics...`
            : `Tagging questions batch ${b + 1}/${batches.length} (${batch.length} items)...`,
        );

        const outcome = await runWithPageRetry<{
          data?: {
            tags?: Array<{
              id: string;
              unit: number | null;
              topic: string | null;
              reason: string | null;
            }>;
          };
          usage?: TokenUsage;
        }>({
          maxRetries: 2,
          delaysMs: [4000, 8000],
          signal: controller.signal,
          waitFn: async (ms, nextAttempt, isOverloaded, sig) => {
            if (!sig) return;
            await waitWithCountdown(
              ms,
              isOverloaded
                ? `retrying question tagging on fallback model (attempt ${nextAttempt}/3)`
                : `retrying question tagging (attempt ${nextAttempt}/3)`,
              sig,
            );
          },
          execute: async (_attempt, preferFallback) => {
            try {
              const res = await fetch("/api/tag-questions", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  syllabus: activeSyllabus,
                  questions: batch.map((q) => ({ id: q.id, text: q.text })),
                  ...(preferFallback ? { preferFallback: true } : {}),
                }),
                signal: controller.signal,
              });
              const payload = await res.json().catch(() => ({}));
              if (!res.ok) {
                return {
                  ok: false,
                  status: res.status,
                  code: typeof payload.code === "string" ? payload.code : null,
                  error: typeof payload.error === "string" ? payload.error : null,
                };
              }
              return { ok: true, value: payload };
            } finally {
              lastRequestFinishedAtRef.current = Date.now();
            }
          },
        });

        if (!outcome.ok) {
          if (outcome.isQuota) {
            setQuotaBanner(outcome.error);
            break;
          }
          failedBatches += 1;
          continue;
        }

        const tagMap = new Map(
          (outcome.value.data?.tags ?? []).map((t) => [t.id, t]),
        );
        const batchIds = new Set(batch.map((q) => q.id));

        setQuestions((prev) =>
          prev.map((q) => {
            if (!batchIds.has(q.id)) return q;
            const matched = tagMap.get(q.id);
            const nextUnit = matched?.unit ?? q.unit;
            const nextTopic = matched?.topic ?? q.topic;
            const hasFullTag = nextUnit !== null && Boolean(nextTopic);

            const filteredReasons = q.unclearReasons.filter(
              (r) => !/no syllabus|unit.*topic|topic.*syllabus/i.test(r),
            );
            if (!hasFullTag) {
              const reason =
                matched?.reason ??
                "Could not confidently match this question to a syllabus topic.";
              if (!filteredReasons.includes(reason)) {
                filteredReasons.push(reason);
              }
            }
            const nextStatus: "clear" | "unclear" =
              hasFullTag && q.marks !== null && filteredReasons.length === 0
                ? "clear"
                : "unclear";

            return {
              ...q,
              unit: nextUnit,
              topic: nextTopic,
              status: nextStatus,
              unclearReasons: filteredReasons,
              extractedWithoutSyllabus: false,
            };
          }),
        );

        if (outcome.value.usage) {
          setUsage((prev) => addUsage(prev, outcome.value.usage as TokenUsage));
        }
      }

      if (failedBatches > 0 && activeRunIdRef.current === runId) {
        setErrorBanner(
          "Could not finish tagging some questions. You can retry tagging in a moment or edit topics manually.",
        );
      }
      if (activeRunIdRef.current === runId) {
        setBusyMessage(null);
      }
    } catch (err) {
      if (activeRunIdRef.current === runId) {
        setBusyMessage(null);
        if ((err as { name?: string })?.name !== "AbortError") {
          setErrorBanner("Question tagging stopped unexpectedly. Completed tags were kept.");
        }
      }
    } finally {
      if (activeRunIdRef.current === runId) {
        abortRef.current = null;
        extractingKindRef.current = null;
        setExtractingKind(null);
      }
    }
  }

  function handleSkipAllFailed() {
    for (const pg of syllabusPagesRef.current) {
      if (!pg.extracted && pg.error) syllabusSkippedRef.current.add(pg.pageNumber);
    }
    for (const p of papersDataRef.current) {
      for (const pg of p.pages) {
        if (!pg.extracted && pg.error) paperSkippedRef.current.add(paperPageKey(p.id, pg.pageNumber));
      }
    }
    setQueuedBlockedReason(null);
    setQueuedBlockedFailedCount(0);
    updateSyllabusPages((prev) =>
      prev.map((pg) => (!pg.extracted && pg.error ? { ...pg, skipped: true, error: null } : pg)),
    );
    updatePapers((prev) =>
      prev.map((p) => ({
        ...p,
        pages: p.pages.map((pg) =>
          !pg.extracted && pg.error ? { ...pg, skipped: true, error: null } : pg,
        ),
      })),
    );
  }

  async function handleRetryFailedPages() {
    setQueuedBlockedReason(null);
    setQueuedBlockedFailedCount(0);
    const hasFailedSyllabus = syllabusPagesRef.current.some((pg) => !pg.extracted && !pg.skipped && Boolean(pg.error));
    if (hasFailedSyllabus) {
      await handleExtractSyllabus(true);
    }
    const hasFailedPapers = papersDataRef.current.some((p) =>
      p.pages.some((pg) => !pg.extracted && !pg.skipped && Boolean(pg.error)),
    );
    if (hasFailedPapers) {
      await handleExtractAllPapers(true);
    }
  }

  function handleToggleDoneTopic(key: string) {
    setDoneTopicKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function handleToggleTopic(key: string) {
    setCoveredTopicKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function handleToggleUnit(unitNumber: number, checked: boolean) {
    if (!syllabus) return;
    const unit = syllabus.units.find((u) => u.unitNumber === unitNumber);
    if (!unit) return;
    setCoveredTopicKeys((prev) => {
      const next = new Set(prev);
      for (const topic of unit.topics) {
        const key = topicKey(unitNumber, topic.name);
        if (checked) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  }

  function handleJumpToQuestion(questionId: string, options?: { openEdit?: boolean }) {
    setActiveTab("questions");
    setHighlightedQuestionId(questionId);
    if (options?.openEdit) {
      setOpenEditSignal((prev) => ({ questionId, nonce: (prev?.nonce ?? 0) + 1 }));
    }
    window.setTimeout(() => {
      document.getElementById(`question-${questionId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
  }

  function handlePreviewSource(paperId: string, pageNumber: number, title: string) {
    const paper = papers.find((p) => p.id === paperId);
    const pg = paper?.pages.find((x) => x.pageNumber === pageNumber);
    if (!pg) return;
    setPreview({
      title,
      subtitle: `${paper?.label} • Page ${pageNumber}`,
      dataUrl: pg.dataUrl,
    });
  }

  function handleRenameTopic(unitNumber: number, oldName: string, newName: string) {
    updateSyllabus((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        units: prev.units.map((u) =>
          u.unitNumber !== unitNumber
            ? u
            : {
                ...u,
                topics: u.topics.map((t) =>
                  t.name === oldName ? { ...t, name: newName, unclear: false, unclearReason: null } : t,
                ),
              },
        ),
      };
    });
    const oldKey = topicKey(unitNumber, oldName);
    const newKey = topicKey(unitNumber, newName);
    setCoveredTopicKeys((prev) => {
      if (!prev.has(oldKey)) return prev;
      const next = new Set(prev);
      next.delete(oldKey);
      next.add(newKey);
      return next;
    });
    setDoneTopicKeys((prev) => {
      if (!prev.has(oldKey)) return prev;
      const next = new Set(prev);
      next.delete(oldKey);
      next.add(newKey);
      return next;
    });
    setTopicHoursOverrides((prev) => {
      if (!(oldKey in prev)) return prev;
      const next = { ...prev, [newKey]: prev[oldKey] };
      delete next[oldKey];
      return next;
    });
    setQuestions((prev) =>
      prev.map((q) => (q.unit === unitNumber && q.topic === oldName ? { ...q, topic: newName } : q)),
    );
  }

  function handleMergeTopics(unitNumber: number, sourceName: string, targetName: string, mergedName: string) {
    updateSyllabus((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        units: prev.units.map((u) => {
          if (u.unitNumber !== unitNumber) return u;
          const nextTopics = u.topics
            .filter((t) => t.name !== sourceName)
            .map((t) =>
              t.name === targetName
                ? { ...t, name: mergedName, unclear: false, unclearReason: null }
                : t,
            );
          return { ...u, topics: nextTopics };
        }),
      };
    });
    const srcKey = topicKey(unitNumber, sourceName);
    const tgtKey = topicKey(unitNumber, targetName);
    const newKey = topicKey(unitNumber, mergedName);
    setCoveredTopicKeys((prev) => {
      const wasCovered = prev.has(srcKey) || prev.has(tgtKey);
      const next = new Set(prev);
      next.delete(srcKey);
      next.delete(tgtKey);
      if (wasCovered) next.add(newKey);
      return next;
    });
    setDoneTopicKeys((prev) => {
      const wasDone = prev.has(srcKey) || prev.has(tgtKey);
      const next = new Set(prev);
      next.delete(srcKey);
      next.delete(tgtKey);
      if (wasDone) next.add(newKey);
      return next;
    });
    setTopicHoursOverrides((prev) => {
      if (!(srcKey in prev) && !(tgtKey in prev)) return prev;
      const mergedVal = prev[tgtKey] ?? prev[srcKey];
      const next = { ...prev, [newKey]: mergedVal };
      delete next[srcKey];
      delete next[tgtKey];
      return next;
    });
    setQuestions((prev) =>
      prev.map((q) =>
        q.unit === unitNumber && (q.topic === sourceName || q.topic === targetName)
          ? { ...q, topic: mergedName }
          : q,
      ),
    );
  }

  function handleAddManualQuestion(): string | null {
    const firstPaper = papers[0];
    if (!firstPaper) return null;
    const id = `q-${crypto.randomUUID()}`;
    setQuestions((prev) => [
      {
        id,
        paperId: firstPaper.id,
        paperLabel: firstPaper.label,
        paperType: firstPaper.paperType,
        pageNumber: 1,
        questionNumber: null,
        text: "New question",
        marks: null,
        eitherOrGroup: null,
        unit: null,
        topic: null,
        status: "unclear",
        unclearReasons: ["Added manually — fill in marks, unit, and topic."],
      },
      ...prev,
    ]);
    setHighlightedQuestionId(id);
    return id;
  }

  function togglePaperThumbs(paperId: string) {
    setExpandedPaperThumbs((prev) => {
      const next = new Set(prev);
      if (next.has(paperId)) next.delete(paperId);
      else next.add(paperId);
      return next;
    });
  }

  function expandFailedThumbs() {
    if (failedSyllabusPages.length > 0) setShowSyllabusThumbs(true);
    if (failedPaperPages.length > 0) {
      setExpandedPaperThumbs((prev) => {
        const next = new Set(prev);
        for (const fp of failedPaperPages) next.add(fp.paperId);
        return next;
      });
    }
  }

  const pendingSyllabusPages = syllabusPages.filter((pg) => !pg.extracted && !pg.skipped).length;
  const extractedSyllabusPages = syllabusPages.filter((pg) => pg.extracted).length;
  const pendingPaperPages = papers.reduce(
    (sum, p) => sum + p.pages.filter((pg) => !pg.extracted && !pg.skipped).length,
    0,
  );
  const extractedPaperPages = papers.reduce((sum, p) => sum + p.pages.filter((pg) => pg.extracted).length, 0);
  const failedSyllabusPages = syllabusPages.filter((pg) => !pg.extracted && !pg.skipped && Boolean(pg.error));
  const skippedSyllabusCount = syllabusPages.filter((pg) => pg.skipped).length;
  const failedPaperPages = papers.flatMap((p) =>
    p.pages
      .filter((pg) => !pg.extracted && !pg.skipped && Boolean(pg.error))
      .map((pg) => ({ paperId: p.id, paperLabel: p.label, pageNumber: pg.pageNumber, error: pg.error! })),
  );
  const skippedPaperCount = papers.reduce((sum, p) => sum + p.pages.filter((pg) => pg.skipped).length, 0);
  const hasFailedPages = failedSyllabusPages.length > 0 || failedPaperPages.length > 0;

  const hasAnyData = isSampleMode || Boolean(syllabus) || papers.length > 0 || syllabusPages.length > 0;
  const step1Done = Boolean(syllabus && syllabus.units.length > 0);
  const step2Done = questions.length > 0;
  const step3Done = rankingResult.topics.length > 0;

  return (
    <div className="app-shell">
      <header className="header no-print">
        <div className="brand">
          <BookOpen size={22} className="brand-icon" aria-hidden="true" />
          <h1>Study Planner</h1>
        </div>

        <div className="header-actions">
          <div className="preparing-switch">
            <span className="preparing-label" id="preparing-for-label">
              Preparing for:
            </span>
            <div className="segmented" role="group" aria-labelledby="preparing-for-label">
              <button
                type="button"
                className={examMode === "mid-term" ? "active" : ""}
                aria-pressed={examMode === "mid-term"}
                onClick={() => {
                  manualExamModeRef.current = true;
                  examModeRef.current = "mid-term";
                  setExamMode("mid-term");
                }}
              >
                Mid-term
              </button>
              <button
                type="button"
                className={examMode === "term-end" ? "active" : ""}
                aria-pressed={examMode === "term-end"}
                onClick={() => {
                  manualExamModeRef.current = true;
                  examModeRef.current = "term-end";
                  setExamMode("term-end");
                }}
              >
                Term-end
              </button>
            </div>
          </div>

          <ThemeToggle />

          {hasAnyData ? (
            <button
              type="button"
              className="btn btn-sm"
              title="Clear session and delete browser-saved study map"
              onClick={handleReset}
            >
              Clear session
            </button>
          ) : null}
        </div>
      </header>

      {!hasAnyData ? (
        <section className="hero no-print" aria-label="Introduction">
          <h2>Know what to study first</h2>
          <p className="hero-sub">
            Turn your syllabus and past papers into a ranked study map ordered by paper frequency and marks — with every topic linked back to the exact exam question.
          </p>
          <div className="hero-actions">
            <button type="button" className="btn btn-primary hero-cta" onClick={handleLoadSample}>
              <Sparkles size={17} aria-hidden="true" /> Try sample
            </button>
            <button
              type="button"
              className="btn hero-cta"
              onClick={() => syllabusRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
            >
              Upload your own
            </button>
          </div>
          <p className="hero-hint">
            Try sample needs no login, no upload, and uses zero AI quota — opens ranked topics straight away.
          </p>

          <div className="rank-card unit-tone-3 hero-example" aria-label="Example topic card">
            <div className="rank-top">
              <div className="rank-heading">
                <span className="rank-num" aria-hidden="true">
                  1
                </span>
                <div style={{ minWidth: 0 }}>
                  <div className="rank-topic-name">Normalization (1NF–BCNF)</div>
                  <div className="rank-meta-line">
                    <span className="unit-pill">Unit 3</span>
                    <span className="freq-wrap">
                      <span>asked in 2 of 2 papers</span>
                      <span className="freq-dots" aria-hidden="true">
                        <span className="freq-dot filled" />
                        <span className="freq-dot filled" />
                      </span>
                    </span>
                  </div>
                </div>
              </div>
              <div className="rank-metrics">
                <span className="badge badge-accent">Example</span>
              </div>
            </div>
            <div className="marks-block">
              <div className="marks-bar-track" aria-hidden="true">
                <div className="marks-bar-fill" style={{ width: "82%" }} />
              </div>
              <div className="marks-label">24 marks</div>
            </div>
            <div className="source-chips" aria-hidden="true">
              <span className="hero-example-chip">
                <FileText size={11} /> Term-end 2024 · Q3 · 12m
              </span>
              <span className="hero-example-chip">
                <FileText size={11} /> Term-end 2023 · Q3 · 12m
              </span>
            </div>
          </div>
        </section>
      ) : null}

      <nav className="stepper no-print" aria-label="Study Planner steps">
        <button
          type="button"
          className={`step-btn step-1 ${step1Done ? "done" : syllabusPages.length > 0 ? "active" : ""}`}
          onClick={() => syllabusRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
        >
          <span className="step-num">1</span>
          <span>
            <div className="step-title">Syllabus</div>
            <div className="step-status">
              {step1Done
                ? `${syllabus!.units.length} units ready`
                : pendingSyllabusPages > 0
                  ? `${pendingSyllabusPages} pending`
                  : "Upload PDF"}
            </div>
          </span>
        </button>

        <button
          type="button"
          className={`step-btn step-2 ${step2Done ? "done" : papers.length > 0 ? "active" : ""}`}
          onClick={() => papersRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
        >
          <span className="step-num">2</span>
          <span>
            <div className="step-title">Papers</div>
            <div className="step-status">
              {papersQueued && extractingKind === "syllabus"
                ? "Waiting for syllabus"
                : papers.length > 0
                  ? `${papers.length} ${papers.length === 1 ? "paper" : "papers"} · ${totalPaperPages}p`
                  : "Upload PDFs or photos"}
            </div>
          </span>
        </button>

        <button
          type="button"
          className={`step-btn step-3 ${step3Done ? "done active" : ""}`}
          onClick={() => {
            setActiveTab("rankings");
            resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
        >
          <span className="step-num">3</span>
          <span>
            <div className="step-title">Study map</div>
            <div className="step-status">
              {step3Done
                ? `${rankingResult.topics.length} ranked topics`
                : "See rankings"}
            </div>
          </span>
        </button>
      </nav>

      {quotaBanner ? (
        <div className="banner banner-warn">
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1 }}>
            <strong>Uploads are temporarily unavailable.</strong> {quotaBanner}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={handleLoadSample}>
                <Sparkles size={14} /> Try sample
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setQuotaBanner(null)}>
                Dismiss
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {!config.uploadsEnabled ? (
        <div className="banner banner-warn">
          <ShieldAlert size={18} style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <strong>Uploads are temporarily paused</strong> (`UPLOADS_ENABLED=false`). You can still click{" "}
            <strong>Try sample</strong> to explore rankings, topic checkboxes, and question editing with zero API calls.
          </div>
        </div>
      ) : !config.modelConfigured ? (
        <div className="banner banner-info">
          <Info size={18} style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <strong>AI model not connected yet.</strong> Click <strong>Try sample</strong> to test the full workflow locally with zero API calls.
          </div>
        </div>
      ) : null}

      {restoredFromBrowser ? (
        <div className="banner banner-info" role="status">
          <Info size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <div style={{ flex: 1 }}>
            <strong>Restored from this browser.</strong> Your study map and progress ticks were loaded locally. Uploaded files and page images are never saved — re-upload if you want to view scans.
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setRestoredFromBrowser(false)}
            aria-label="Dismiss restored session notice"
          >
            <X size={15} />
          </button>
        </div>
      ) : null}

      {storageUnavailable && !isSampleMode ? (
        <div className="banner banner-info" role="status">
          <Info size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <div style={{ flex: 1 }}>
            Browser storage is unavailable in this window (for example private browsing). Your study map works normally now, but progress ticks won&apos;t persist after refresh.
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setStorageUnavailable(false)}
            aria-label="Dismiss storage notice"
          >
            <X size={15} />
          </button>
        </div>
      ) : null}

      {isSampleMode ? (
        <div className="banner banner-ok">
          <Sparkles size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>Sample mode active (0 API calls).</strong> Loaded original made-up{" "}
            <em>DBMS</em> syllabus & past papers: 2 Mid-terms (50 marks, Q1–Q5 × 10m, no either/or) and 2 Term-ends (100 marks, Q1–Q5 (a) OR (b) × 12m, Q6–Q10 compulsory × 8m).
          </div>
        </div>
      ) : null}

      {hasFailedPages && !extractingKind ? (
        <div className="banner banner-err">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1 }}>
            <strong>Failed pages ({failedSyllabusPages.length + failedPaperPages.length}):</strong>
            <ul style={{ margin: "4px 0 8px", paddingLeft: 18 }}>
              {failedSyllabusPages.map((pg) => (
                <li key={`fs-${pg.pageNumber}`}>
                  <strong>Syllabus p.{pg.pageNumber}:</strong> {pg.error}
                </li>
              ))}
              {failedPaperPages.map((fp) => (
                <li key={`fp-${fp.paperId}-${fp.pageNumber}`}>
                  <strong>
                    {fp.paperLabel} p.{fp.pageNumber}:
                  </strong>{" "}
                  {fp.error}
                </li>
              ))}
            </ul>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={uploadsBlocked}
                onClick={handleRetryFailedPages}
              >
                Retry failed pages
              </button>
              <button type="button" className="btn btn-sm" onClick={handleSkipAllFailed}>
                Skip failed pages
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={expandFailedThumbs}>
                Review pages
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {errorBanner ? (
        <div className="banner banner-err">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1 }}>{errorBanner}</div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setErrorBanner(null)}>
            <X size={15} />
          </button>
        </div>
      ) : null}

      {skippedFiles.length > 0 ? (
        <div className="banner banner-warn">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1 }}>
            <strong>
              {skippedFiles.length} {skippedFiles.length === 1 ? "file was" : "files were"} skipped:
            </strong>
            <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
              {skippedFiles.map((s, idx) => (
                <li key={`${s.name}-${idx}`}>
                  <strong>{s.name}</strong>: {s.reason}
                </li>
              ))}
            </ul>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSkippedFiles([])}>
            <X size={15} />
          </button>
        </div>
      ) : null}

      {busyMessage ? (
        <div className="banner banner-info" role="status" aria-live="polite">
          <Loader2 size={16} className="spin" style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <span>{busyMessage}</span>
            {papersQueued && extractingKind === "syllabus" ? (
              <span className="badge badge-accent">
                <Clock size={11} aria-hidden="true" /> Papers queued: Waiting for syllabus
              </span>
            ) : null}
          </div>
          {abortRef.current ? (
            <button type="button" className="btn btn-sm" onClick={() => abortRef.current?.abort()}>
              Cancel
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="grid-2 no-print">
        {/* Step 1: Syllabus Card */}
        <section className="card" ref={syllabusRef}>
          <div className="card-header">
            <h2>
              <span className="step-badge step-badge-1">1</span>
              Syllabus
            </h2>
            {pendingSyllabusPages > 0 ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={uploadsBlocked || Boolean(extractingKind) || preparingSyllabus}
                onClick={() => handleExtractSyllabus(false)}
              >
                {extractedSyllabusPages > 0
                  ? `Resume ${pendingSyllabusPages} pending`
                  : `Extract syllabus (${pendingSyllabusPages}p)`}
              </button>
            ) : null}
          </div>
          <p className="card-desc">
            1 PDF, max {Math.round(UPLOAD_LIMITS.syllabusMaxFileBytes / (1024 * 1024))} MB / {UPLOAD_LIMITS.syllabusMaxPages} pages.
          </p>

          <label
            className={`upload-zone ${!config.uploadsEnabled || Boolean(extractingKind) || preparingSyllabus ? "disabled" : ""}`}
          >
            <FileUp size={20} className="upload-icon" aria-hidden="true" />
            <span style={{ fontWeight: 600, fontSize: "0.9rem" }}>Choose Syllabus PDF</span>
            <span className="muted-note">Processed in memory only</span>
            <input
              ref={syllabusInputRef}
              type="file"
              accept="application/pdf"
              hidden
              disabled={!config.uploadsEnabled || Boolean(extractingKind) || preparingSyllabus}
              onChange={(e) => handleSyllabusUpload(e.target.files?.[0])}
            />
          </label>
          {preparingSyllabus ? (
            <div className="muted-note" style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8 }}>
              <Loader2 size={13} className="spin" aria-hidden="true" />
              Preparing syllabus PDF pages in browser...
            </div>
          ) : null}
          <p className="privacy-note">
            Uploaded files are sent to Google&apos;s Gemini API for processing and are not stored by this app. On the free tier, submitted files and responses may be used to improve Google products and read by human reviewers — avoid sensitive or personal data.
          </p>

          {syllabusPages.length > 0 ? (
            <div style={{ marginTop: 12 }}>
              <button
                type="button"
                className="collapse-toggle"
                aria-expanded={showSyllabusThumbs}
                onClick={() => setShowSyllabusThumbs((v) => !v)}
              >
                {showSyllabusThumbs ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                {showSyllabusThumbs
                  ? `Hide syllabus pages (${syllabusPages.length})`
                  : `Show syllabus pages (${syllabusPages.length}) — rotate / skip`}
              </button>

              {showSyllabusThumbs ? (
                <div className="thumbs-grid">
                  {syllabusPages.map((pg) => (
                    <div className="thumb-card" key={pg.pageNumber}>
                      <button
                        type="button"
                        className="thumb-img-wrap"
                        aria-label={`Preview syllabus page ${pg.pageNumber}`}
                        onClick={() =>
                          setPreview({
                            title: `Syllabus — Page ${pg.pageNumber}`,
                            dataUrl: pg.dataUrl,
                          })
                        }
                      >
                        <img src={pg.dataUrl} alt={`Syllabus page ${pg.pageNumber}`} />
                      </button>
                      <div className="thumb-controls">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => handleRotateSyllabusPage(pg.pageNumber, -90)}
                          title="Rotate left 90°"
                          aria-label={`Rotate syllabus page ${pg.pageNumber} left`}
                        >
                          <RotateCcw size={14} aria-hidden="true" />
                        </button>
                        <span className="muted-note">p.{pg.pageNumber}</span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => handleRotateSyllabusPage(pg.pageNumber, 90)}
                          title="Rotate right 90°"
                          aria-label={`Rotate syllabus page ${pg.pageNumber} right`}
                        >
                          <RotateCw size={14} aria-hidden="true" />
                        </button>
                      </div>
                      <div className="thumb-meta">
                        <span>
                          {pg.extracted ? (
                            pg.unitsFound === 0 ? (
                              <span className="status-muted">No units</span>
                            ) : (
                              <span className="status-ok">Extracted</span>
                            )
                          ) : inFlightSyllabusPage === pg.pageNumber ? (
                            <span className="status-muted">Extracting…</span>
                          ) : pg.skipped ? (
                            <span className="status-muted">Skipped</span>
                          ) : pg.error ? (
                            <span className="status-err" title={pg.error}>
                              Error
                            </span>
                          ) : (
                            "Pending"
                          )}
                        </span>
                        {!pg.extracted && inFlightSyllabusPage !== pg.pageNumber ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ padding: "1px 6px", fontSize: "0.72rem" }}
                            onClick={() => handleToggleSkipSyllabusPage(pg.pageNumber)}
                          >
                            {pg.skipped ? "Unskip" : "Skip"}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* Step 2: Papers Card */}
        <section className="card" ref={papersRef}>
          <div className="card-header">
            <h2>
              <span className="step-badge step-badge-2">2</span>
              Papers
            </h2>
            {pendingPaperPages > 0 ? (
              papersQueued && extractingKind === "syllabus" ? (
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                  <span className="badge badge-accent" role="status" aria-live="polite" style={{ padding: "5px 10px" }}>
                    <Clock size={13} aria-hidden="true" /> Waiting for syllabus
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      papersQueuedRef.current = false;
                      setPapersQueued(false);
                    }}
                  >
                    Cancel queue
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={uploadsBlocked || extractingKind === "papers" || extractingKind === "tagging" || preparingPapers}
                  onClick={() => handleExtractAllPapers(false)}
                >
                  {extractedPaperPages > 0
                    ? `Resume ${pendingPaperPages} pending`
                    : `Extract ${pendingPaperPages} ${pendingPaperPages === 1 ? "page" : "pages"}`}
                </button>
              )
            ) : null}
          </div>
          <p className="card-desc">
            Max {UPLOAD_LIMITS.maxPapers} papers, {UPLOAD_LIMITS.maxTotalPaperPages} total pages (PDF, JPG, PNG, WebP).
          </p>

          <label
            className={`upload-zone ${!config.uploadsEnabled || extractingKind === "papers" || preparingPapers ? "disabled" : ""}`}
          >
            <FileUp size={20} className="upload-icon" aria-hidden="true" />
            <span style={{ fontWeight: 600, fontSize: "0.9rem" }}>Add Past Papers (PDFs or photos)</span>
            <span className="muted-note">
              Each PDF is its own paper; for multiple photos, choose how to group them
            </span>
            <input
              ref={paperInputRef}
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              multiple
              hidden
              disabled={!config.uploadsEnabled || extractingKind === "papers" || preparingPapers}
              onChange={(e) => handlePaperFilesUpload(e.target.files)}
            />
          </label>
          {preparingPapers ? (
            <div className="muted-note" style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8 }}>
              <Loader2 size={13} className="spin" aria-hidden="true" />
              Preparing past-paper pages in browser...
            </div>
          ) : null}
          {papersQueued && extractingKind === "syllabus" ? (
            <div className="banner banner-info" role="status" aria-live="polite" style={{ marginTop: 10, marginBottom: 0 }}>
              <Clock size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
              <div>
                <strong>Waiting for syllabus.</strong> Paper extraction will start automatically once syllabus extraction finishes, keeping one request at a time and normal rate-limit pacing.
              </div>
            </div>
          ) : null}
          {queuedBlockedReason && !extractingKind && pendingPaperPages > 0 ? (
            <div className="banner banner-warn" role="alert" style={{ marginTop: 10, marginBottom: 0 }}>
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
              <div style={{ flex: 1 }}>
                <div>
                  {formatQueuedBlockedMessage({
                    reason: queuedBlockedReason,
                    failedCount: queuedBlockedFailedCount,
                    hasExtractedSyllabus: Boolean(syllabus && syllabus.units.length > 0),
                  })}
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
                  {queuedBlockedReason !== "quota" && pendingSyllabusPages > 0 ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={uploadsBlocked || preparingSyllabus}
                      onClick={() =>
                        handleExtractSyllabus(failedSyllabusPages.length > 0, { requeuePapers: true })
                      }
                    >
                      Retry syllabus
                    </button>
                  ) : null}
                  {syllabus && syllabus.units.length > 0 ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={uploadsBlocked || preparingPapers}
                      onClick={() => handleExtractAllPapers(false)}
                    >
                      Use extracted syllabus ({syllabus.units.length}{" "}
                      {syllabus.units.length === 1 ? "unit" : "units"})
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={uploadsBlocked || preparingPapers}
                    onClick={() => handleExtractAllPapers(false, { ignoreSyllabus: true })}
                  >
                    Continue without topic tags
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setQueuedBlockedReason(null);
                      setQueuedBlockedFailedCount(0);
                    }}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            </div>
          ) : null}
          <p className="privacy-note">
            Uploaded files are sent to Google&apos;s Gemini API for processing and are not stored by this app. On the free tier, submitted files and responses may be used to improve Google products and read by human reviewers — avoid sensitive or personal data.
          </p>
        </section>
      </div>

      {/* Uploaded Papers List (Thumbnails collapsed by default) */}
      {papers.length > 0 ? (
        <section className="card no-print">
          <div className="card-header">
            <h2>Uploaded papers ({papers.length})</h2>
            <span className="muted-note">
              {totalPaperPages} / {UPLOAD_LIMITS.maxTotalPaperPages} pages
            </span>
          </div>
          {papers.map((paper) => {
            const isExpanded = expandedPaperThumbs.has(paper.id);
            const paperDone = paper.pages.filter((pg) => pg.extracted).length;
            const paperFailed = paper.pages.filter((pg) => !pg.extracted && !pg.skipped && Boolean(pg.error)).length;
            const paperSkipped = paper.pages.filter((pg) => pg.skipped).length;

            return (
              <div className="paper-block" key={paper.id}>
                <div className="paper-top">
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 180, fontWeight: 600 }}
                    value={paper.label}
                    onChange={(e) => handleUpdatePaperMeta(paper.id, { label: e.target.value })}
                    aria-label="Paper label"
                  />
                  <div className="segmented" role="group" aria-label={`Paper type for ${paper.label}`}>
                    <button
                      type="button"
                      className={paper.paperType === "mid-term" ? "active" : ""}
                      aria-pressed={paper.paperType === "mid-term"}
                      onClick={() => handleUpdatePaperMeta(paper.id, { paperType: "mid-term" })}
                    >
                      Mid-term
                    </button>
                    <button
                      type="button"
                      className={paper.paperType === "term-end" ? "active" : ""}
                      aria-pressed={paper.paperType === "term-end"}
                      onClick={() => handleUpdatePaperMeta(paper.id, { paperType: "term-end" })}
                    >
                      Term-end
                    </button>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={extractingKind === "papers"}
                    onClick={() => handleDeletePaper(paper.id)}
                  >
                    <Trash2 size={13} aria-hidden="true" /> Remove
                  </button>
                </div>

                {paperMismatchMap.get(paper.id)?.excluded ? (
                  <div className="banner banner-warn" role="alert" style={{ marginTop: 10, marginBottom: 0 }}>
                    <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
                    <div style={{ flex: 1 }}>
                      <div>
                        <strong>Possible wrong subject:</strong>{" "}
                        {paperMismatchMap.get(paper.id)!.reasons.join(" ")} Excluded from rankings, paper counts, progress, and export until you choose Keep anyway.
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={extractingKind === "papers"}
                          onClick={() => handleDeletePaper(paper.id)}
                        >
                          Remove paper
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => handleKeepMismatchedPaper(paper.id)}
                        >
                          Keep anyway
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}

                {paper.detectedPaperType &&
                paper.detectedPaperType !== paper.paperType &&
                !paper.headerMismatchDismissed ? (
                  <div className="banner banner-warn" role="alert" style={{ marginTop: 10, marginBottom: 0 }}>
                    <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
                    <div style={{ flex: 1 }}>
                      <div>
                        <strong>Exam type mismatch:</strong> The extracted page header
                        {paper.detectedHeaderText ? ` ("${paper.detectedHeaderText}")` : ""} looks like a{" "}
                        <strong>{paper.detectedPaperType === "term-end" ? "Term-end" : "Mid-term"}</strong> paper, but this paper is labelled{" "}
                        <strong>{paper.paperType === "term-end" ? "Term-end" : "Mid-term"}</strong>.
                      </div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() =>
                            handleUpdatePaperMeta(paper.id, {
                              paperType: paper.detectedPaperType as PaperType,
                            })
                          }
                        >
                          Switch to {paper.detectedPaperType === "term-end" ? "Term-end" : "Mid-term"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => handleDismissHeaderMismatch(paper.id)}
                        >
                          Keep as {paper.paperType === "term-end" ? "Term-end" : "Mid-term"}
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}

                <div className="paper-meta-row">
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                    <span className="badge badge-neutral">
                      {paperDone}/{paper.pages.length} extracted
                    </span>
                    {paperFailed > 0 ? <span className="badge badge-warn">{paperFailed} failed</span> : null}
                    {paperSkipped > 0 ? <span className="badge badge-neutral">{paperSkipped} skipped</span> : null}
                  </div>
                  <button
                    type="button"
                    className="collapse-toggle"
                    aria-expanded={isExpanded}
                    onClick={() => togglePaperThumbs(paper.id)}
                  >
                    {isExpanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                    {isExpanded
                      ? "Hide pages"
                      : `Show pages (${paper.pages.length}) — rotate / skip`}
                  </button>
                </div>

                {isExpanded ? (
                  <div className="thumbs-grid">
                    {paper.pages.map((pg) => (
                      <div className="thumb-card" key={`${paper.id}-${pg.pageNumber}`}>
                        <button
                          type="button"
                          className="thumb-img-wrap"
                          aria-label={`Preview ${paper.label} page ${pg.pageNumber}`}
                          onClick={() =>
                            setPreview({
                              title: `${paper.label} — Page ${pg.pageNumber}`,
                              subtitle: pg.fileName,
                              dataUrl: pg.dataUrl,
                            })
                          }
                        >
                          <img src={pg.dataUrl} alt={`${paper.label} page ${pg.pageNumber}`} />
                        </button>
                        <div className="thumb-controls">
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={extractingKind === "papers" || preparingPapers}
                            onClick={() => handleRotatePaperPage(paper.id, pg.pageNumber, -90)}
                            title="Rotate left 90°"
                            aria-label={`Rotate ${paper.label} page ${pg.pageNumber} left`}
                          >
                            <RotateCcw size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={extractingKind === "papers" || preparingPapers}
                            onClick={() => handleRotatePaperPage(paper.id, pg.pageNumber, 90)}
                            title="Rotate right 90°"
                            aria-label={`Rotate ${paper.label} page ${pg.pageNumber} right`}
                          >
                            <RotateCw size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={extractingKind === "papers" || preparingPapers}
                            onClick={() => handleRemovePaperPage(paper.id, pg.pageNumber)}
                            title="Remove page"
                            aria-label={`Remove ${paper.label} page ${pg.pageNumber}`}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                        <div className="thumb-meta">
                          <span>
                            p.{pg.pageNumber} ·{" "}
                            {pg.extracted ? (
                              <span className="status-ok">Extracted</span>
                            ) : inFlightPaperPage?.paperId === paper.id &&
                              inFlightPaperPage?.pageNumber === pg.pageNumber ? (
                              <span className="status-muted">Extracting…</span>
                            ) : pg.skipped ? (
                              <span className="status-muted">Skipped</span>
                            ) : pg.error ? (
                              <span className="status-err" title={pg.error}>
                                Error
                              </span>
                            ) : (
                              "Pending"
                            )}
                          </span>
                          {!pg.extracted &&
                          !(
                            inFlightPaperPage?.paperId === paper.id &&
                            inFlightPaperPage?.pageNumber === pg.pageNumber
                          ) ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ padding: "1px 6px", fontSize: "0.72rem" }}
                              onClick={() => handleToggleSkipPaperPage(paper.id, pg.pageNumber)}
                            >
                              {pg.skipped ? "Unskip" : "Skip"}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </section>
      ) : null}

      {/* Step 3: Study Map */}
      <section className="card study-map-card" ref={resultsRef}>
        <div className="card-header no-print" style={{ marginBottom: 8 }}>
          <h2>
            <span className="step-badge step-badge-3">3</span>
            Study map
          </h2>
        </div>
        <p className="study-map-summary no-print" role="status" aria-live="polite">
          {formatStudyMapSummary({
            examMode,
            sourceMode: rankingResult.sourceMode,
            totalPapersInScope: rankingResult.totalPapersInScope,
            midTermPaperCount,
            termEndPaperCount,
          })}
        </p>

        <div className="tabs no-print" role="tablist" aria-label="Study map views">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "rankings"}
            className={activeTab === "rankings" ? "active" : ""}
            onClick={() => setActiveTab("rankings")}
          >
            Ranked topics ({rankingResult.topics.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "questions"}
            className={activeTab === "questions" ? "active" : ""}
            onClick={() => setActiveTab("questions")}
          >
            Questions ({questions.length})
            {unclearCount > 0 ? <span className="badge badge-warn">{unclearCount}</span> : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "syllabus"}
            className={activeTab === "syllabus" ? "active" : ""}
            onClick={() => setActiveTab("syllabus")}
          >
            Syllabus ({syllabus?.units.length ?? 0} units)
          </button>
        </div>

        {activeTab === "rankings" ? (
          <TopicsRanking
            result={rankingResult}
            papers={papers}
            examMode={examMode}
            sortBy={sortBy}
            includeMidTermInTermEnd={includeMidTermInTermEnd}
            incompletePages={{
              failedPaperPages: failedPaperPages.length,
              skippedPaperPages: skippedPaperCount,
              failedSyllabusPages: failedSyllabusPages.length,
              skippedSyllabusPages: skippedSyllabusCount,
              hasExtractedSyllabus: hasReadySyllabus,
            }}
            hasReadySyllabus={hasReadySyllabus}
            taggingDisabled={uploadsBlocked || Boolean(extractingKind)}
            doneTopicKeys={doneTopicKeys}
            midTermPaperCount={midTermPaperCount}
            termEndPaperCount={termEndPaperCount}
            mismatchedPapers={mismatchedPapers}
            studyHoursBudget={studyHoursBudget}
            topicHoursOverrides={topicHoursOverrides}
            onChangeStudyHoursBudget={setStudyHoursBudget}
            onChangeTopicHoursOverride={(key, hours) =>
              setTopicHoursOverrides((prev) => {
                if (hours === null) {
                  if (!(key in prev)) return prev;
                  const next = { ...prev };
                  delete next[key];
                  return next;
                }
                return { ...prev, [key]: hours };
              })
            }
            onToggleDoneTopic={handleToggleDoneTopic}
            onChangeSortBy={setSortBy}
            onToggleIncludeMidTermInTermEnd={setIncludeMidTermInTermEnd}
            onJumpToQuestion={handleJumpToQuestion}
            onRenamePaper={(paperId, nextLabel) => handleUpdatePaperMeta(paperId, { label: nextLabel })}
            onPreviewSource={handlePreviewSource}
            onGoToSyllabus={() =>
              syllabusRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
            }
            onOpenSyllabusTab={() => setActiveTab("syllabus")}
            onAssignUnassignedTopics={(qs) => void handleTagUntaggedQuestions(qs)}
            onRemoveMismatchedPaper={handleDeletePaper}
            onKeepMismatchedPaper={handleKeepMismatchedPaper}
          />
        ) : activeTab === "questions" ? (
          <QuestionsEditor
            questions={questions}
            papers={papers}
            syllabus={syllabus}
            highlightedQuestionId={highlightedQuestionId}
            openEditSignal={openEditSignal}
            onUpdateQuestion={(id, patch) =>
              setQuestions((prev) =>
                prev.map((q) => {
                  if (q.id !== id) return q;
                  const next = { ...q, ...patch };
                  if (next.unit !== null && Boolean(next.topic?.trim())) {
                    next.extractedWithoutSyllabus = false;
                  }
                  return next;
                }),
              )
            }
            onDeleteQuestion={(id) => setQuestions((prev) => prev.filter((q) => q.id !== id))}
            onAddManualQuestion={handleAddManualQuestion}
            onPreviewSource={handlePreviewSource}
          />
        ) : syllabus ? (
          <SyllabusEditor
            syllabus={syllabus}
            examMode={examMode}
            coveredTopicKeys={coveredTopicKeys}
            onToggleTopic={handleToggleTopic}
            onToggleUnit={handleToggleUnit}
            onChangeSyllabus={(next) => updateSyllabus(next)}
            onRenameTopic={handleRenameTopic}
            onMergeTopics={handleMergeTopics}
          />
        ) : (
          <div className="empty-state">
            Upload and extract a syllabus PDF in Step 1, or click <strong>Try sample</strong> above.
          </div>
        )}
      </section>

      {/* Token & Cost Details (collapsed by default; counts hidden until opened) */}
      <details className="session-details no-print">
        <summary>
          <span>Session details</span>
          <ChevronDown size={15} className="session-details-chevron" aria-hidden="true" />
        </summary>
        <div className="session-details-body">
          <span>
            <strong>Model:</strong> {config.modelLabel}
          </span>
          <span>
            <strong>Input tokens:</strong> {usage.inputTokens.toLocaleString()}
          </span>
          <span>
            <strong>Output tokens:</strong> {usage.outputTokens.toLocaleString()}
          </span>
          <span>
            <strong>Total tokens:</strong> {usage.totalTokens.toLocaleString()}
          </span>
          <span>
            <strong>Est. cost:</strong> {formatUsd(estimateCostUsd(usage, config.provider), config.provider)}
          </span>
        </div>
      </details>

      <div className="footer-note no-print">
        No database or login. Your study map and progress ticks are saved in this browser only — uploaded files and page images are never stored by this app. Click <strong>Clear session</strong> to delete saved data.
      </div>

      {pendingUpload
        ? (() => {
            const hasMultipleImages = pendingUpload.images.length >= 2;
            const imagesAreCombined = hasMultipleImages && pendingUpload.imageGrouping === "combined";
            const missingPdfCount = pendingUpload.pdfTypes.filter((t) => t === null).length;
            const missingImageCount = imagesAreCombined
              ? pendingUpload.combinedImageType === null
                ? 1
                : 0
              : pendingUpload.imageTypes.filter((t) => t === null).length;
            const missingCount = missingPdfCount + missingImageCount;
            const totalRows =
              pendingUpload.pdfs.length +
              (imagesAreCombined ? 1 : pendingUpload.images.length);

            const setAllTypes = (type: PaperType) => {
              setPendingUpload((prev) =>
                prev
                  ? {
                      ...prev,
                      pdfTypes: prev.pdfs.map(() => type),
                      imageTypes: prev.images.map(() => type),
                      combinedImageType: type,
                    }
                  : prev,
              );
            };

            return (
              <div
                className="modal-backdrop"
                onClick={() => setPendingUpload(null)}
                role="dialog"
                aria-modal="true"
                aria-label="Choose exam type for past papers"
              >
                <div
                  className="modal-box"
                  style={{ maxWidth: 600 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="modal-header">
                    <strong>
                      {hasMultipleImages
                        ? "Group photos & choose exam type"
                        : "Choose Mid-term or Term-end"}
                    </strong>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setPendingUpload(null)}
                      aria-label="Cancel upload"
                    >
                      <X size={18} />
                    </button>
                  </div>
                  <div style={{ padding: 18, overflowY: "auto" }}>
                    <p className="modal-copy">
                      Confirm whether each paper is <strong>Mid-term</strong> or{" "}
                      <strong>Term-end</strong> before adding. Filenames with{" "}
                      <code>FAT</code>, <code>TEE</code>, <code>TermEnd</code>, <code>Final</code>,{" "}
                      <code>Mid</code>, or <code>CAT</code> are pre-selected — others need your choice.
                    </p>

                    {hasMultipleImages ? (
                      <div
                        style={{
                          padding: "10px 12px",
                          borderRadius: 8,
                          background: "var(--surface-subtle)",
                          border: "1px solid var(--border)",
                          marginBottom: 12,
                        }}
                      >
                        <div style={{ fontSize: "0.84rem", fontWeight: 600, marginBottom: 8 }}>
                          You selected {pendingUpload.images.length} images — how should they be added?
                        </div>
                        <div className="segmented" role="group" aria-label="Image grouping">
                          <button
                            type="button"
                            className={pendingUpload.imageGrouping === "combined" ? "active" : ""}
                            aria-pressed={pendingUpload.imageGrouping === "combined"}
                            onClick={() =>
                              setPendingUpload((prev) =>
                                prev ? { ...prev, imageGrouping: "combined" } : prev,
                              )
                            }
                          >
                            Pages of one paper
                          </button>
                          <button
                            type="button"
                            className={pendingUpload.imageGrouping === "separate" ? "active" : ""}
                            aria-pressed={pendingUpload.imageGrouping === "separate"}
                            onClick={() =>
                              setPendingUpload((prev) =>
                                prev ? { ...prev, imageGrouping: "separate" } : prev,
                              )
                            }
                          >
                            Separate papers
                          </button>
                        </div>
                      </div>
                    ) : null}

                    <div className="upload-dialog-toolbar">
                      <span className="muted-note">
                        {totalRows} {totalRows === 1 ? "paper" : "papers"} to add
                      </span>
                      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                        <span className="muted-note">Set all:</span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setAllTypes("mid-term")}
                        >
                          Mid-term
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setAllTypes("term-end")}
                        >
                          Term-end
                        </button>
                      </div>
                    </div>

                    <div className="upload-dialog-list">
                      {pendingUpload.pdfs.map((pdf, idx) => {
                        const chosen = pendingUpload.pdfTypes[idx] ?? null;
                        const wasDetected = detectPaperTypeFromFilename(pdf.name) !== null;
                        return (
                          <div
                            className={`upload-dialog-row ${chosen === null ? "needs-choice" : ""}`}
                            key={`pdf-${pdf.name}-${idx}`}
                          >
                            <div className="upload-dialog-name">
                              {pdf.name}
                              <span className="upload-dialog-sub">
                                PDF ·{" "}
                                {chosen === null
                                  ? "Choose Mid-term or Term-end"
                                  : wasDetected
                                    ? "Pre-selected from filename"
                                    : "Selected"}
                              </span>
                            </div>
                            <div
                              className="segmented"
                              role="group"
                              aria-label={`Exam type for ${pdf.name}`}
                            >
                              <button
                                type="button"
                                className={chosen === "mid-term" ? "active" : ""}
                                aria-pressed={chosen === "mid-term"}
                                onClick={() =>
                                  setPendingUpload((prev) => {
                                    if (!prev) return prev;
                                    const next = [...prev.pdfTypes];
                                    next[idx] = "mid-term";
                                    return { ...prev, pdfTypes: next };
                                  })
                                }
                              >
                                Mid-term
                              </button>
                              <button
                                type="button"
                                className={chosen === "term-end" ? "active" : ""}
                                aria-pressed={chosen === "term-end"}
                                onClick={() =>
                                  setPendingUpload((prev) => {
                                    if (!prev) return prev;
                                    const next = [...prev.pdfTypes];
                                    next[idx] = "term-end";
                                    return { ...prev, pdfTypes: next };
                                  })
                                }
                              >
                                Term-end
                              </button>
                            </div>
                          </div>
                        );
                      })}

                      {imagesAreCombined ? (
                        <div
                          className={`upload-dialog-row ${pendingUpload.combinedImageType === null ? "needs-choice" : ""}`}
                        >
                          <div className="upload-dialog-name">
                            {pendingUpload.images.length} photos as one paper
                            <span className="upload-dialog-sub">
                              {pendingUpload.images.map((img) => img.name).join(", ")}
                            </span>
                            <span className="upload-dialog-sub">
                              {pendingUpload.combinedImageType === null
                                ? "Choose Mid-term or Term-end"
                                : detectPaperTypeFromFilenames(
                                      pendingUpload.images.map((img) => img.name),
                                    ) !== null
                                  ? "Pre-selected from filenames"
                                  : "Selected"}
                            </span>
                          </div>
                          <div
                            className="segmented"
                            role="group"
                            aria-label="Exam type for combined photos"
                          >
                            <button
                              type="button"
                              className={pendingUpload.combinedImageType === "mid-term" ? "active" : ""}
                              aria-pressed={pendingUpload.combinedImageType === "mid-term"}
                              onClick={() =>
                                setPendingUpload((prev) =>
                                  prev ? { ...prev, combinedImageType: "mid-term" } : prev,
                                )
                              }
                            >
                              Mid-term
                            </button>
                            <button
                              type="button"
                              className={pendingUpload.combinedImageType === "term-end" ? "active" : ""}
                              aria-pressed={pendingUpload.combinedImageType === "term-end"}
                              onClick={() =>
                                setPendingUpload((prev) =>
                                  prev ? { ...prev, combinedImageType: "term-end" } : prev,
                                )
                              }
                            >
                              Term-end
                            </button>
                          </div>
                        </div>
                      ) : (
                        pendingUpload.images.map((img, idx) => {
                          const chosen = pendingUpload.imageTypes[idx] ?? null;
                          const wasDetected = detectPaperTypeFromFilename(img.name) !== null;
                          return (
                            <div
                              className={`upload-dialog-row ${chosen === null ? "needs-choice" : ""}`}
                              key={`img-${img.name}-${idx}`}
                            >
                              <div className="upload-dialog-name">
                                {img.name}
                                <span className="upload-dialog-sub">
                                  Image ·{" "}
                                  {chosen === null
                                    ? "Choose Mid-term or Term-end"
                                    : wasDetected
                                      ? "Pre-selected from filename"
                                      : "Selected"}
                                </span>
                              </div>
                              <div
                                className="segmented"
                                role="group"
                                aria-label={`Exam type for ${img.name}`}
                              >
                                <button
                                  type="button"
                                  className={chosen === "mid-term" ? "active" : ""}
                                  aria-pressed={chosen === "mid-term"}
                                  onClick={() =>
                                    setPendingUpload((prev) => {
                                      if (!prev) return prev;
                                      const next = [...prev.imageTypes];
                                      next[idx] = "mid-term";
                                      return { ...prev, imageTypes: next };
                                    })
                                  }
                                >
                                  Mid-term
                                </button>
                                <button
                                  type="button"
                                  className={chosen === "term-end" ? "active" : ""}
                                  aria-pressed={chosen === "term-end"}
                                  onClick={() =>
                                    setPendingUpload((prev) => {
                                      if (!prev) return prev;
                                      const next = [...prev.imageTypes];
                                      next[idx] = "term-end";
                                      return { ...prev, imageTypes: next };
                                    })
                                  }
                                >
                                  Term-end
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>

                    {pendingUpload.initialSkipped.length > 0 ? (
                      <div className="banner banner-warn" style={{ marginBottom: 12 }}>
                        <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
                        <div style={{ fontSize: "0.8rem" }}>
                          <strong>{pendingUpload.initialSkipped.length} skipped:</strong>{" "}
                          {pendingUpload.initialSkipped.map((s) => `${s.name} (${s.reason})`).join("; ")}
                        </div>
                      </div>
                    ) : null}

                    <div className="upload-dialog-footer">
                      <span className="muted-note">
                        {missingCount > 0
                          ? `Select exam type for ${missingCount} remaining ${missingCount === 1 ? "item" : "items"}.`
                          : "Ready to add. You can edit labels anytime."}
                      </span>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setPendingUpload(null)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={missingCount > 0}
                          onClick={async () => {
                            const pending = pendingUpload;
                            if (missingCount > 0) return;
                            setPendingUpload(null);
                            await processPaperSelection({
                              pdfs: pending.pdfs,
                              images: pending.images,
                              imageGrouping: pending.imageGrouping,
                              initialSkipped: pending.initialSkipped,
                              pdfTypes: pending.pdfTypes as PaperType[],
                              imageTypes: pending.imageTypes as PaperType[],
                              combinedImageType: pending.combinedImageType,
                            });
                          }}
                        >
                          Add {totalRows === 1 ? "paper" : `${totalRows} papers`}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()
        : null}

      {preview ? (
        <PagePreviewModal
          title={preview.title}
          subtitle={preview.subtitle}
          dataUrl={preview.dataUrl}
          onClose={() => setPreview(null)}
        />
      ) : null}
    </div>
  );
}
