import type { PaperItem } from "./schemas";

export interface PaperKeyEntry {
  paperId: string;
  shortName: string;
  fullName: string;
}

/**
 * Builds short display keys ("Paper 1", "Paper 2", ...) mapped to each paper's full name.
 */
export function buildPaperKey(papers: Array<Pick<PaperItem, "id" | "label">>): PaperKeyEntry[] {
  return papers.map((p, idx) => ({
    paperId: p.id,
    shortName: `Paper ${idx + 1}`,
    fullName: p.label,
  }));
}

/**
 * Formats extracted question numbers consistently for display, e.g.:
 * - "Q2.(b)" / "2 (b)" / "Question 2 b" -> "Q2(b)"
 * - "3." / "q 3" -> "Q3"
 * - "Q1(a)(i)" -> "Q1(a)(i)"
 * - null / empty -> "p.<pageNumber>"
 */
export function formatDisplayQuestionNumber(
  raw: string | null | undefined,
  pageNumber: number,
): string {
  const cleaned = (raw ?? "").trim().replace(/\.+$/, "").trim();
  if (!cleaned) return `p.${pageNumber}`;

  // Normalize "Question 2 (b)" / "Q. 2.(b)" / "2 (a) (i)" / "3 b"
  const m = cleaned.match(
    /^(?:q(?:uestion)?\.?\s*)?(\d+)(?:\s*[.)\-:]?\s*((?:\(\s*[a-z0-9ivx]+\s*\)\s*)+|[a-z](?=\s|$|\))))?$/i,
  );
  if (m) {
    const num = m[1];
    const subRaw = (m[2] ?? "").trim();
    if (!subRaw) return `Q${num}`;
    if (subRaw.includes("(")) {
      const normalizedSubs = subRaw.replace(/\(\s*([a-z0-9ivx]+)\s*\)/gi, (_, inner: string) => `(${inner.toLowerCase()})`).replace(/\s+/g, "");
      return `Q${num}${normalizedSubs}`;
    }
    return `Q${num}(${subRaw.toLowerCase()})`;
  }

  // Handle simple trailing punctuation like "Q2(b)."
  return cleaned
    .replace(/^question\s+/i, "Q")
    .replace(/^q\.\s*/i, "Q")
    .replace(/\s*\(\s*([a-z0-9ivx]+)\s*\)/gi, (_, inner: string) => `(${inner.toLowerCase()})`)
    .replace(/\.+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Builds the concise source chip label: "Paper 1 · Q2(b) · 12m"
 * Intentionally hides internal OR codes (such as "Q2-B").
 */
export function formatSourceChipText(params: {
  shortPaperName: string;
  questionNumber: string | null | undefined;
  pageNumber: number;
  marks: number | null;
}): string {
  const qLabel = formatDisplayQuestionNumber(params.questionNumber, params.pageNumber);
  const marksLabel = params.marks !== null ? `${params.marks}m` : "?m";
  return `${params.shortPaperName} · ${qLabel} · ${marksLabel}`;
}
