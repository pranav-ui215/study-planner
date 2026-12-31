"use client";

import {
  AlertTriangle,
  BookOpen,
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
import { runWithPageRetry } from "@/lib/extraction-retry";
import {
  dataUrlToBlob,
  renderPdfToJpegs,
  resizeImageFileToJpeg,
  rotateImageDataUrl,
} from "@/lib/pdf-client";
import { computeTopicRankings } from "@/lib/ranking";
import {
  type SkippedFile,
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

  const [papers, setPapers] = useState<PaperItem[]>([]);
  const [questions, setQuestions] = useState<QuestionRecord[]>([]);
  const [isSampleMode, setIsSampleMode] = useState(false);

  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [skippedFiles, setSkippedFiles] = useState<SkippedFile[]>([]);
  const [pendingUpload, setPendingUpload] = useState<{
    pdfs: File[];
    images: File[];
    initialSkipped: SkippedFile[];
  } | null>(null);
  const [usage, setUsage] = useState<TokenUsage>({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });

  const [highlightedQuestionId, setHighlightedQuestionId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ title: string; subtitle?: string; dataUrl: string } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const syllabusInputRef = useRef<HTMLInputElement | null>(null);
  const paperInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    fetch("/api/config")
      .then((res) => res.json())
      .then((data: ServerConfig) => setConfig(data))
      .catch(() => {
        // Keep safe defaults
      });
  }, []);

  const totalPaperPages = papers.reduce((sum, p) => sum + p.pages.length, 0);
  const unclearCount = questions.filter((q) => q.status === "unclear").length;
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
    const sample = createSampleBundle();
    setErrorBanner(null);
    setSkippedFiles([]);
    setPendingUpload(null);
    setBusyMessage(null);
    setIsSampleMode(true);
    setSyllabus(sample.syllabus);
    setSyllabusPages([]);
    setCoveredTopicKeys(defaultCoveredKeys(sample.syllabus));
    setPapers(sample.papers);
    setQuestions(sample.questions);
    setUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    setActiveTab("rankings");
  }

  function handleReset() {
    abortRef.current?.abort();
    setIsSampleMode(false);
    setSyllabus(null);
    setSyllabusPages([]);
    setCoveredTopicKeys(new Set());
    setPapers([]);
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
      setBusyMessage("Rendering syllabus PDF pages in browser...");
      const rendered = await renderPdfToJpegs(file, UPLOAD_LIMITS.syllabusMaxPages);
      setIsSampleMode(false);
      setSyllabusPages(
        rendered.map((p) => ({ ...p, rotation: 0, extracted: false, error: null })),
      );
      setBusyMessage(null);
    } catch (err) {
      setBusyMessage(null);
      setErrorBanner(err instanceof Error ? err.message : "Could not read syllabus PDF.");
    }
  }

  async function handleRotateSyllabusPage(pageNumber: number, delta: 90 | -90) {
    try {
      const target = syllabusPages.find((p) => p.pageNumber === pageNumber);
      if (!target) return;
      const rotated = await rotateImageDataUrl(target.dataUrl, delta);
      setSyllabusPages((prev) =>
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

  async function waitWithCountdown(ms: number, nextLabel: string, signal: AbortSignal) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (signal.aborted) {
        const err = new Error("Cancelled");
        err.name = "AbortError";
        throw err;
      }
      const remainingSec = Math.ceil((end - Date.now()) / 1000);
      setBusyMessage(`Pacing free-tier rate limit: waiting ${remainingSec}s before ${nextLabel}...`);
      const step = Math.min(500, end - Date.now());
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

  async function handleExtractSyllabus(onlyFailed = false) {
    const pendingPages = syllabusPages.filter((p) =>
      onlyFailed ? !p.extracted && !p.skipped && Boolean(p.error) : !p.extracted && !p.skipped,
    );
    if (pendingPages.length === 0) return;
    setErrorBanner(null);
    const controller = new AbortController();
    abortRef.current = controller;

    let merged: Syllabus | null = syllabus;
    let done = 0;
    let failedCount = 0;
    try {
      for (const page of pendingPages) {
        if (done > 0 && config.recommendedDelayMs > 0) {
          await waitWithCountdown(
            config.recommendedDelayMs,
            `syllabus page ${page.pageNumber} (${done + 1}/${pendingPages.length})`,
            controller.signal,
          );
        }
        done += 1;
        setBusyMessage(`Extracting syllabus page ${page.pageNumber} (${done}/${pendingPages.length})...`);
        const blob = await dataUrlToBlob(page.dataUrl);

        const outcome = await runWithPageRetry<{
          data: Syllabus;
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
            );
          },
          execute: async (_attempt, preferFallback) => {
            const form = new FormData();
            form.append("file", new File([blob], `syllabus-p${page.pageNumber}.jpg`, { type: "image/jpeg" }));
            form.append("pageNumber", String(page.pageNumber));
            form.append("totalPages", String(syllabusPages.length));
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
          },
        });

        if (!outcome.ok) {
          setSyllabusPages((prev) =>
            prev.map((x) =>
              x.pageNumber === page.pageNumber ? { ...x, error: outcome.error } : x,
            ),
          );
          if (outcome.isQuota) {
            setErrorBanner(outcome.error);
            break;
          }
          failedCount += 1;
          continue;
        }

        const incoming = outcome.value.data;
        merged = mergeSyllabus(merged, incoming);
        setSyllabus(merged);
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
        setSyllabusPages((prev) =>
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

      if (failedCount > 0) {
        setErrorBanner(
          `${failedCount} syllabus ${failedCount === 1 ? "page" : "pages"} failed after retries. Completed pages were kept — see the Failed Pages panel below to retry or skip.`,
        );
      }
      setBusyMessage(null);
    } catch (err) {
      setBusyMessage(null);
      if ((err as { name?: string })?.name !== "AbortError") {
        setErrorBanner("Syllabus extraction stopped unexpectedly. Your completed pages are kept.");
      }
    } finally {
      abortRef.current = null;
    }
  }

  function handleToggleSkipSyllabusPage(pageNumber: number) {
    setSyllabusPages((prev) =>
      prev.map((pg) =>
        pg.pageNumber === pageNumber ? { ...pg, skipped: !pg.skipped, error: null } : pg,
      ),
    );
  }

  function handleToggleSkipPaperPage(paperId: string, pageNumber: number) {
    setPapers((prev) =>
      prev.map((p) =>
        p.id !== paperId
          ? p
          : {
              ...p,
              pages: p.pages.map((pg) =>
                pg.pageNumber === pageNumber ? { ...pg, skipped: !pg.skipped, error: null } : pg,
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
  }) {
    const { pdfs, images, imageGrouping, initialSkipped } = params;
    const skipped: SkippedFile[] = [...initialSkipped];
    const batches = planPaperBatches({
      pdfs,
      images,
      imageGrouping,
      fallbackType: examMode,
      existingPaperCount: papers.length,
    });

    let remainingPapers = UPLOAD_LIMITS.maxPapers - papers.length;
    let remainingPages = UPLOAD_LIMITS.maxTotalPaperPages - totalPaperPages;
    const createdPapers: PaperItem[] = [];

    try {
      setBusyMessage("Preparing past-paper pages in browser...");
      for (const batch of batches) {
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
              paperType: batch.paperType,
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
              paperType: batch.paperType,
              pages: pagesForPaper,
            });
            remainingPapers -= 1;
          }
        }
      }

      if (createdPapers.length > 0) {
        setIsSampleMode(false);
        setPapers((prev) => [...prev, ...createdPapers]);
      }
      setSkippedFiles(skipped);
      if (createdPapers.length === 0 && skipped.length > 0) {
        setErrorBanner("No files were added. Check the skipped files list below.");
      }
      setBusyMessage(null);
    } catch (err) {
      setBusyMessage(null);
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

    if (pdfs.length + images.length > 0 && (papers.length >= UPLOAD_LIMITS.maxPapers || totalPaperPages >= UPLOAD_LIMITS.maxTotalPaperPages)) {
      const reason =
        papers.length >= UPLOAD_LIMITS.maxPapers
          ? `Skipped — already at the ${UPLOAD_LIMITS.maxPapers}-paper limit.`
          : `Skipped — already at the ${UPLOAD_LIMITS.maxTotalPaperPages}-page total limit.`;
      setSkippedFiles([
        ...skipped,
        ...[...pdfs, ...images].map((f) => ({ name: f.name, reason })),
      ]);
      setErrorBanner("No files were added. Check the skipped files list below.");
      return;
    }

    if (images.length >= 2) {
      setPendingUpload({ pdfs, images, initialSkipped: skipped });
      return;
    }

    await processPaperSelection({
      pdfs,
      images,
      imageGrouping: "separate",
      initialSkipped: skipped,
    });
  }

  async function handleRotatePaperPage(paperId: string, pageNumber: number, delta: 90 | -90) {
    const paper = papers.find((p) => p.id === paperId);
    const page = paper?.pages.find((pg) => pg.pageNumber === pageNumber);
    if (!page) return;
    try {
      const rotated = await rotateImageDataUrl(page.dataUrl, delta);
      setPapers((prev) =>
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
    setPapers((prev) =>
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
    setPapers((prev) => prev.map((p) => (p.id === paperId ? { ...p, ...patch } : p)));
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

  function handleDeletePaper(paperId: string) {
    setPapers((prev) => prev.filter((p) => p.id !== paperId));
    setQuestions((prev) => prev.filter((q) => q.paperId !== paperId));
  }

  async function handleExtractAllPapers(onlyFailed = false) {
    const pendingTotal = papers.reduce(
      (sum, p) =>
        sum +
        p.pages.filter((pg) =>
          onlyFailed ? !pg.extracted && !pg.skipped && Boolean(pg.error) : !pg.extracted && !pg.skipped,
        ).length,
      0,
    );
    if (pendingTotal === 0) return;

    setErrorBanner(null);
    const controller = new AbortController();
    abortRef.current = controller;

    let done = 0;
    let failedCount = 0;
    let stoppedForQuota = false;
    try {
      for (const paper of papers) {
        if (stoppedForQuota) break;
        let prevHint = "";
        for (const pg of paper.pages) {
          const shouldProcess = onlyFailed
            ? !pg.extracted && !pg.skipped && Boolean(pg.error)
            : !pg.extracted && !pg.skipped;
          if (!shouldProcess) continue;
          if (done > 0 && config.recommendedDelayMs > 0) {
            await waitWithCountdown(
              config.recommendedDelayMs,
              `${paper.label} page ${pg.pageNumber} (${done + 1}/${pendingTotal})`,
              controller.signal,
            );
          }
          done += 1;
          setBusyMessage(`Extracting ${paper.label} — page ${pg.pageNumber} (${done}/${pendingTotal})...`);

          const blob = await dataUrlToBlob(pg.dataUrl);
          const outcome = await runWithPageRetry<{
            data?: {
              questions?: Array<
                Omit<QuestionRecord, "id" | "paperId" | "paperLabel" | "paperType" | "pageNumber">
              >;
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
                  ? `retrying ${paper.label} p.${pg.pageNumber} on fallback model (attempt ${nextAttempt}/3)`
                  : `retrying ${paper.label} p.${pg.pageNumber} (attempt ${nextAttempt}/3)`,
                sig,
              );
            },
            execute: async (_attempt, preferFallback) => {
              const form = new FormData();
              form.append("file", new File([blob], `${paper.id}-p${pg.pageNumber}.jpg`, { type: "image/jpeg" }));
              form.append("paperLabel", paper.label);
              form.append("paperType", paper.paperType);
              form.append("pageNumber", String(pg.pageNumber));
              form.append("totalPages", String(paper.pages.length));
              form.append("syllabusJson", JSON.stringify(syllabus ?? { units: [], unclearItems: [] }));
              if (preferFallback) form.append("preferFallback", "1");
              if (prevHint) form.append("previousQuestionHint", prevHint);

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
            },
          });

          if (!outcome.ok) {
            setPapers((prev) =>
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
              setErrorBanner(outcome.error);
              stoppedForQuota = true;
              break;
            }
            failedCount += 1;
            prevHint = "";
            continue;
          }

          const extractedQuestions = outcome.value.data?.questions ?? [];
          const newRecords: QuestionRecord[] = extractedQuestions.map((q) => ({
            ...q,
            id: `q-${crypto.randomUUID()}`,
            paperId: paper.id,
            paperLabel: paper.label,
            paperType: paper.paperType,
            pageNumber: pg.pageNumber,
          }));

          setQuestions((prev) => [...prev, ...newRecords]);
          setPapers((prev) =>
            prev.map((p) =>
              p.id !== paper.id
                ? p
                : {
                    ...p,
                    pages: p.pages.map((x) =>
                      x.pageNumber === pg.pageNumber ? { ...x, extracted: true, error: null } : x,
                    ),
                  },
            ),
          );

          if (outcome.value.usage) {
            setUsage((prev) => addUsage(prev, outcome.value.usage as TokenUsage));
          }

          const lastQ = newRecords[newRecords.length - 1];
          prevHint = lastQ
            ? `${lastQ.questionNumber ?? "?"}: ${lastQ.text.slice(0, 180)} (eitherOrGroup: ${lastQ.eitherOrGroup ?? "none"})`
            : "";
        }
      }

      if (!stoppedForQuota && failedCount > 0) {
        setErrorBanner(
          `${failedCount} past-paper ${failedCount === 1 ? "page" : "pages"} failed after retries. Completed pages were kept — rankings may be incomplete until failed pages are retried or reviewed.`,
        );
      }
      setBusyMessage(null);
      setActiveTab("rankings");
    } catch (err) {
      setBusyMessage(null);
      if ((err as { name?: string })?.name !== "AbortError") {
        setErrorBanner("Past-paper extraction stopped unexpectedly. Your completed pages are kept.");
      }
    } finally {
      abortRef.current = null;
    }
  }

  function handleSkipAllFailed() {
    setSyllabusPages((prev) =>
      prev.map((pg) => (!pg.extracted && pg.error ? { ...pg, skipped: true, error: null } : pg)),
    );
    setPapers((prev) =>
      prev.map((p) => ({
        ...p,
        pages: p.pages.map((pg) =>
          !pg.extracted && pg.error ? { ...pg, skipped: true, error: null } : pg,
        ),
      })),
    );
  }

  async function handleRetryFailedPages() {
    const hasFailedSyllabus = syllabusPages.some((pg) => !pg.extracted && !pg.skipped && Boolean(pg.error));
    if (hasFailedSyllabus) {
      await handleExtractSyllabus(true);
    }
    const hasFailedPapers = papers.some((p) =>
      p.pages.some((pg) => !pg.extracted && !pg.skipped && Boolean(pg.error)),
    );
    if (hasFailedPapers) {
      await handleExtractAllPapers(true);
    }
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

  function handleJumpToQuestion(questionId: string) {
    setActiveTab("questions");
    setHighlightedQuestionId(questionId);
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

  function handleAddManualQuestion() {
    const firstPaper = papers[0];
    if (!firstPaper) return;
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

  return (
    <div className="app-shell">
      <header className="header">
        <div className="brand">
          <h1>
            <BookOpen size={24} color="#3730a3" />
            Study Planner
          </h1>
          <p>Extract past-paper questions with AI vision, edit flagged items, and rank high-value topics.</p>
        </div>

        <div className="header-actions">
          <div className="segmented" role="tablist" aria-label="Exam mode">
            <button
              type="button"
              className={examMode === "mid-term" ? "active" : ""}
              onClick={() => setExamMode("mid-term")}
            >
              Mid-term
            </button>
            <button
              type="button"
              className={examMode === "term-end" ? "active" : ""}
              onClick={() => setExamMode("term-end")}
            >
              Term-end
            </button>
          </div>

          <button type="button" className="btn btn-primary" onClick={handleLoadSample}>
            <Sparkles size={15} /> Try sample
          </button>

          {syllabus || papers.length > 0 || questions.length > 0 ? (
            <button type="button" className="btn" onClick={handleReset}>
              Clear session
            </button>
          ) : null}
        </div>
      </header>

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

      {isSampleMode ? (
        <div className="banner banner-ok">
          <Sparkles size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>Sample mode active (0 API calls).</strong> Loaded original made-up{" "}
            <em>DBMS</em> syllabus & past papers: 2 Mid-terms (50 marks, Q1–Q5 × 10m, no either/or) and 2 Term-ends (100 marks, Q1–Q5 (a) OR (b) × 12m, Q6–Q10 compulsory × 8m).
          </div>
        </div>
      ) : null}

      {hasFailedPages && !busyMessage ? (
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
        <div className="banner banner-info">
          <Loader2 size={16} className="spin" style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1 }}>{busyMessage}</div>
          {abortRef.current ? (
            <button type="button" className="btn btn-sm" onClick={() => abortRef.current?.abort()}>
              Cancel
            </button>
          ) : null}
        </div>
      ) : null}

      <section className="stats-row">
        <div className="stat-card">
          <div className="stat-label">Exam Mode</div>
          <div className="stat-value">{examMode === "mid-term" ? "Mid-term" : "Term-end"}</div>
          <div className="stat-sub">
            {examMode === "mid-term" ? "Uses Mid-term papers first" : "Uses Term-end papers"}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Past Papers</div>
          <div className="stat-value">
            {papers.length} <span style={{ fontSize: "0.85rem", fontWeight: 500, color: "#64748b" }}>/ {UPLOAD_LIMITS.maxPapers}</span>
          </div>
          <div className="stat-sub">
            {totalPaperPages} / {UPLOAD_LIMITS.maxTotalPaperPages} pages total
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Questions Extracted</div>
          <div className="stat-value">{questions.length}</div>
          <div className="stat-sub">
            {unclearCount > 0 ? `${unclearCount} flagged unclear` : "All clear"}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Session Cost (Est.)</div>
          <div className="stat-value">{formatUsd(estimateCostUsd(usage, config.provider), config.provider)}</div>
          <div className="stat-sub">
            {usage.totalTokens.toLocaleString()} tokens ({usage.inputTokens.toLocaleString()} in / {usage.outputTokens.toLocaleString()} out)
          </div>
        </div>
      </section>

      <div className="grid-2">
        {/* Syllabus Card */}
        <section className="card">
          <div className="card-header">
            <h2>1. Syllabus PDF</h2>
            {pendingSyllabusPages > 0 ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={uploadsBlocked || Boolean(busyMessage)}
                onClick={() => handleExtractSyllabus(false)}
              >
                {extractedSyllabusPages > 0
                  ? `Resume ${pendingSyllabusPages} pending`
                  : `Extract syllabus (${pendingSyllabusPages}p)`}
              </button>
            ) : null}
          </div>
          <p className="card-desc">
            1 PDF, max {Math.round(UPLOAD_LIMITS.syllabusMaxFileBytes / (1024 * 1024))} MB / {UPLOAD_LIMITS.syllabusMaxPages} pages. Rendered to images in your browser — never stored or committed.
          </p>

          <label className={`upload-zone ${!config.uploadsEnabled ? "disabled" : ""}`}>
            <FileUp size={20} color="#3730a3" />
            <span style={{ fontWeight: 600, fontSize: "0.9rem" }}>Choose Syllabus PDF</span>
            <span style={{ fontSize: "0.78rem", color: "#64748b" }}>Processed in memory only</span>
            <input
              ref={syllabusInputRef}
              type="file"
              accept="application/pdf"
              hidden
              disabled={!config.uploadsEnabled || Boolean(busyMessage)}
              onChange={(e) => handleSyllabusUpload(e.target.files?.[0])}
            />
          </label>
          <p style={{ margin: "8px 0 0", fontSize: "0.76rem", color: "#64748b" }}>
            Uploaded files are sent to Google&apos;s Gemini API for processing and are not stored by this app. On the free tier, submitted files and responses may be used to improve Google products and read by human reviewers — avoid sensitive or personal data.
          </p>

          {syllabusPages.length > 0 ? (
            <div className="thumbs-grid" style={{ marginTop: 12 }}>
              {syllabusPages.map((pg) => (
                <div className="thumb-card" key={pg.pageNumber}>
                  <div
                    className="thumb-img-wrap"
                    onClick={() =>
                      setPreview({
                        title: `Syllabus — Page ${pg.pageNumber}`,
                        dataUrl: pg.dataUrl,
                      })
                    }
                  >
                    <img src={pg.dataUrl} alt={`Syllabus page ${pg.pageNumber}`} />
                  </div>
                  <div className="thumb-controls">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => handleRotateSyllabusPage(pg.pageNumber, -90)}
                      title="Rotate left 90°"
                    >
                      <RotateCcw size={14} />
                    </button>
                    <span style={{ fontSize: "0.74rem", color: "#64748b" }}>p.{pg.pageNumber}</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => handleRotateSyllabusPage(pg.pageNumber, 90)}
                      title="Rotate right 90°"
                    >
                      <RotateCw size={14} />
                    </button>
                  </div>
                  <div className="thumb-meta">
                    <span>
                      {pg.extracted ? (
                        pg.unitsFound === 0 ? (
                          <span style={{ color: "#64748b", fontWeight: 600 }}>No units</span>
                        ) : (
                          <span style={{ color: "#065f46", fontWeight: 600 }}>Extracted</span>
                        )
                      ) : pg.skipped ? (
                        <span style={{ color: "#64748b", fontWeight: 600 }}>Skipped</span>
                      ) : pg.error ? (
                        <span style={{ color: "#991b1b", fontWeight: 600 }} title={pg.error}>
                          Error
                        </span>
                      ) : (
                        "Pending"
                      )}
                    </span>
                    {!pg.extracted ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ padding: "1px 6px", fontSize: "0.72rem" }}
                        disabled={Boolean(busyMessage)}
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
        </section>

        {/* Past Papers Card */}
        <section className="card">
          <div className="card-header">
            <h2>2. Past Papers</h2>
            {pendingPaperPages > 0 ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={uploadsBlocked || Boolean(busyMessage)}
                onClick={() => handleExtractAllPapers(false)}
              >
                {extractedPaperPages > 0
                  ? `Resume ${pendingPaperPages} pending`
                  : `Extract ${pendingPaperPages} ${pendingPaperPages === 1 ? "page" : "pages"}`}
              </button>
            ) : null}
          </div>
          <p className="card-desc">
            Max {UPLOAD_LIMITS.maxPapers} papers, {UPLOAD_LIMITS.maxTotalPaperPages} total pages, PDF/JPG/PNG/WebP. Rotate any sideways photo before extraction.
          </p>

          <label className={`upload-zone ${!config.uploadsEnabled ? "disabled" : ""}`}>
            <FileUp size={20} color="#3730a3" />
            <span style={{ fontWeight: 600, fontSize: "0.9rem" }}>Add Past Papers (PDFs or photos)</span>
            <span style={{ fontSize: "0.78rem", color: "#64748b" }}>
              Each PDF becomes its own paper; for multiple photos, we&apos;ll ask how to group them
            </span>
            <input
              ref={paperInputRef}
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              multiple
              hidden
              disabled={!config.uploadsEnabled || Boolean(busyMessage)}
              onChange={(e) => handlePaperFilesUpload(e.target.files)}
            />
          </label>
          <p style={{ margin: "8px 0 0", fontSize: "0.76rem", color: "#64748b" }}>
            Uploaded files are sent to Google&apos;s Gemini API for processing and are not stored by this app. On the free tier, submitted files and responses may be used to improve Google products and read by human reviewers — avoid sensitive or personal data.
          </p>
        </section>
      </div>

      {/* Uploaded Papers List with Rotate Controls & Mid-term/Term-end label */}
      {papers.length > 0 ? (
        <section className="card">
          <div className="card-header">
            <h2>Uploaded Papers ({papers.length})</h2>
          </div>
          {papers.map((paper) => (
            <div className="paper-block" key={paper.id}>
              <div className="paper-top">
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 200, fontWeight: 600 }}
                  value={paper.label}
                  onChange={(e) => handleUpdatePaperMeta(paper.id, { label: e.target.value })}
                  aria-label="Paper label"
                />
                <div className="segmented" aria-label={`Paper type for ${paper.label}`}>
                  <button
                    type="button"
                    className={paper.paperType === "mid-term" ? "active" : ""}
                    onClick={() => handleUpdatePaperMeta(paper.id, { paperType: "mid-term" })}
                  >
                    Mid-term
                  </button>
                  <button
                    type="button"
                    className={paper.paperType === "term-end" ? "active" : ""}
                    onClick={() => handleUpdatePaperMeta(paper.id, { paperType: "term-end" })}
                  >
                    Term-end
                  </button>
                </div>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => handleDeletePaper(paper.id)}
                >
                  <Trash2 size={13} /> Remove paper
                </button>
              </div>

              <div className="thumbs-grid">
                {paper.pages.map((pg) => (
                  <div className="thumb-card" key={`${paper.id}-${pg.pageNumber}`}>
                    <div
                      className="thumb-img-wrap"
                      onClick={() =>
                        setPreview({
                          title: `${paper.label} — Page ${pg.pageNumber}`,
                          subtitle: pg.fileName,
                          dataUrl: pg.dataUrl,
                        })
                      }
                    >
                      <img src={pg.dataUrl} alt={`${paper.label} page ${pg.pageNumber}`} />
                    </div>
                    <div className="thumb-controls">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={Boolean(busyMessage)}
                        onClick={() => handleRotatePaperPage(paper.id, pg.pageNumber, -90)}
                        title="Rotate left 90°"
                      >
                        <RotateCcw size={14} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={Boolean(busyMessage)}
                        onClick={() => handleRotatePaperPage(paper.id, pg.pageNumber, 90)}
                        title="Rotate right 90°"
                      >
                        <RotateCw size={14} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={Boolean(busyMessage)}
                        onClick={() => handleRemovePaperPage(paper.id, pg.pageNumber)}
                        title="Remove page"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    <div className="thumb-meta">
                      <span>
                        p.{pg.pageNumber} ·{" "}
                        {pg.extracted ? (
                          <span style={{ color: "#065f46", fontWeight: 600 }}>Extracted</span>
                        ) : pg.skipped ? (
                          <span style={{ color: "#64748b", fontWeight: 600 }}>Skipped</span>
                        ) : pg.error ? (
                          <span style={{ color: "#991b1b", fontWeight: 600 }} title={pg.error}>
                            Error
                          </span>
                        ) : (
                          "Pending"
                        )}
                      </span>
                      {!pg.extracted ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ padding: "1px 6px", fontSize: "0.72rem" }}
                          disabled={Boolean(busyMessage)}
                          onClick={() => handleToggleSkipPaperPage(paper.id, pg.pageNumber)}
                        >
                          {pg.skipped ? "Unskip" : "Skip"}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </section>
      ) : null}

      {/* Main Results Workspace */}
      <section className="card">
        <div className="tabs" role="tablist">
          <button
            type="button"
            className={activeTab === "rankings" ? "active" : ""}
            onClick={() => setActiveTab("rankings")}
          >
            Ranked Topics ({rankingResult.topics.length})
          </button>
          <button
            type="button"
            className={activeTab === "questions" ? "active" : ""}
            onClick={() => setActiveTab("questions")}
          >
            Questions Editor ({questions.length})
            {unclearCount > 0 ? <span className="badge badge-warn">{unclearCount}</span> : null}
          </button>
          <button
            type="button"
            className={activeTab === "syllabus" ? "active" : ""}
            onClick={() => setActiveTab("syllabus")}
          >
            Syllabus & Coverage ({syllabus?.units.length ?? 0} units)
          </button>
        </div>

        {activeTab === "rankings" ? (
          <TopicsRanking
            result={rankingResult}
            examMode={examMode}
            sortBy={sortBy}
            includeMidTermInTermEnd={includeMidTermInTermEnd}
            incompletePages={{
              failedPaperPages: failedPaperPages.length,
              skippedPaperPages: skippedPaperCount,
              failedSyllabusPages: failedSyllabusPages.length,
              skippedSyllabusPages: skippedSyllabusCount,
            }}
            onChangeSortBy={setSortBy}
            onToggleIncludeMidTermInTermEnd={setIncludeMidTermInTermEnd}
            onJumpToQuestion={handleJumpToQuestion}
          />
        ) : activeTab === "questions" ? (
          <QuestionsEditor
            questions={questions}
            papers={papers}
            syllabus={syllabus}
            highlightedQuestionId={highlightedQuestionId}
            onUpdateQuestion={(id, patch) =>
              setQuestions((prev) => prev.map((q) => (q.id === id ? { ...q, ...patch } : q)))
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
            onChangeSyllabus={setSyllabus}
          />
        ) : (
          <div className="empty-state">
            Upload and extract a syllabus PDF, or click <strong>Try sample</strong> to inspect the Units & covered-topic checkboxes.
          </div>
        )}
      </section>

      <div className="footer-note">
        No database, login, or S3 storage yet. Uploaded files stay in browser memory only during extraction and are never stored or committed.
      </div>

      {pendingUpload ? (
        <div
          className="modal-backdrop"
          onClick={() => setPendingUpload(null)}
          role="dialog"
          aria-modal="true"
          aria-label="How should these images be grouped?"
        >
          <div className="modal-box" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <strong>Pages of one paper, or separate papers?</strong>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setPendingUpload(null)}
                aria-label="Cancel upload"
              >
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: 18 }}>
              <p style={{ margin: "0 0 10px", fontSize: "0.9rem", color: "#334155" }}>
                You selected <strong>{pendingUpload.images.length} images</strong>
                {pendingUpload.pdfs.length > 0
                  ? ` (plus ${pendingUpload.pdfs.length} ${pendingUpload.pdfs.length === 1 ? "PDF, which will be its own paper" : "PDFs, each its own paper"})`
                  : ""}
                . How should the images be added?
              </p>
              <ul
                style={{
                  margin: "0 0 16px",
                  padding: "8px 12px 8px 28px",
                  background: "#f8fafc",
                  border: "1px solid #e2e8f0",
                  borderRadius: 8,
                  fontSize: "0.82rem",
                  color: "#475569",
                  maxHeight: 150,
                  overflowY: "auto",
                }}
              >
                {pendingUpload.images.map((img) => (
                  <li key={img.name}>{img.name}</li>
                ))}
              </ul>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: 1, minWidth: 190 }}
                  onClick={async () => {
                    const pending = pendingUpload;
                    setPendingUpload(null);
                    await processPaperSelection({
                      pdfs: pending.pdfs,
                      images: pending.images,
                      imageGrouping: "combined",
                      initialSkipped: pending.initialSkipped,
                    });
                  }}
                >
                  Pages of one paper
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ flex: 1, minWidth: 190 }}
                  onClick={async () => {
                    const pending = pendingUpload;
                    setPendingUpload(null);
                    await processPaperSelection({
                      pdfs: pending.pdfs,
                      images: pending.images,
                      imageGrouping: "separate",
                      initialSkipped: pending.initialSkipped,
                    });
                  }}
                >
                  Separate papers
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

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
