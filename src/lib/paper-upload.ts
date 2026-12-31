import { type PaperType, UPLOAD_LIMITS } from "./schemas";

const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export interface SkippedFile {
  name: string;
  reason: string;
}

export interface PaperUploadBatch {
  kind: "pdf" | "images";
  label: string;
  paperType: PaperType;
  inferredType: boolean;
  files: Array<{ name: string; type: string; size: number }>;
}

export function isPdfFile(file: { name: string; type: string }): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

export function isImageFile(file: { name: string; type: string }): boolean {
  return (
    ALLOWED_IMAGE_TYPES.has(file.type) || /\.(jpe?g|png|webp)$/i.test(file.name)
  );
}

export function derivePaperLabel(filename: string, fallback: string): string {
  const withoutExt = filename.replace(/\.[^.]+$/, "");
  const cleaned = withoutExt
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || fallback).slice(0, 60);
}

export function deriveCombinedImageLabel(firstFilename: string, fallback: string): string {
  const base = firstFilename
    .replace(/\.[^.]+$/, "")
    .replace(/(?:[\s_-]*(?:page|pg|p)[\s_-]*\d+|\s*\(\d+\))$/i, "");
  return derivePaperLabel(`${base}.jpg`, fallback);
}

export function inferPaperTypeFromFilename(
  filename: string,
  fallback: PaperType,
): { paperType: PaperType; inferred: boolean } {
  const stem = filename.replace(/\.[^.]+$/, "").replace(/[._-]+/g, " ");
  const hasMidTerm =
    /\b(mid\s*term|midterm|mid\s*sem(ester)?|midsem|sessional|internal|ia\s*[12]?|mt)\b/i.test(
      stem,
    );
  const hasTermEnd =
    /\b(term\s*end|termend|end\s*sem(ester)?|endsem|end\s*term|final(s)?|semester\s*end|see|te)\b/i.test(
      stem,
    );

  if (hasMidTerm && !hasTermEnd) return { paperType: "mid-term", inferred: true };
  if (hasTermEnd && !hasMidTerm) return { paperType: "term-end", inferred: true };
  return { paperType: fallback, inferred: false };
}

export function inferPaperTypeFromFilenames(
  filenames: string[],
  fallback: PaperType,
): { paperType: PaperType; inferred: boolean } {
  let midCount = 0;
  let termCount = 0;
  for (const name of filenames) {
    const res = inferPaperTypeFromFilename(name, fallback);
    if (!res.inferred) continue;
    if (res.paperType === "mid-term") midCount += 1;
    else termCount += 1;
  }
  if (midCount > 0 && termCount === 0) return { paperType: "mid-term", inferred: true };
  if (termCount > 0 && midCount === 0) return { paperType: "term-end", inferred: true };
  return { paperType: fallback, inferred: false };
}

export function naturalSortByName<T extends { name: string }>(items: T[]): T[] {
  return [...items].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
  );
}

export function partitionSelectedFiles<T extends { name: string; type: string; size: number }>(
  files: T[],
): {
  pdfs: T[];
  images: T[];
  skipped: SkippedFile[];
} {
  const pdfs: T[] = [];
  const images: T[] = [];
  const skipped: SkippedFile[] = [];
  const maxMb = Math.round(UPLOAD_LIMITS.paperMaxFileBytes / (1024 * 1024));

  for (const file of files) {
    if (file.size === 0) {
      skipped.push({ name: file.name, reason: "File is empty." });
      continue;
    }
    if (file.size > UPLOAD_LIMITS.paperMaxFileBytes) {
      skipped.push({ name: file.name, reason: `Exceeds ${maxMb} MB file size limit.` });
      continue;
    }
    if (isPdfFile(file)) {
      pdfs.push(file);
    } else if (isImageFile(file)) {
      images.push(file);
    } else {
      skipped.push({ name: file.name, reason: "Unsupported file type (use PDF, JPG, PNG, or WebP)." });
    }
  }

  return {
    pdfs: naturalSortByName(pdfs),
    images: naturalSortByName(images),
    skipped,
  };
}

export function planPaperBatches<T extends { name: string; type: string; size: number }>(params: {
  pdfs: T[];
  images: T[];
  imageGrouping: "combined" | "separate";
  fallbackType: PaperType;
  existingPaperCount: number;
}): Array<{ kind: "pdf" | "images"; label: string; paperType: PaperType; inferredType: boolean; files: T[] }> {
  const { pdfs, images, imageGrouping, fallbackType, existingPaperCount } = params;
  const batches: Array<{
    kind: "pdf" | "images";
    label: string;
    paperType: PaperType;
    inferredType: boolean;
    files: T[];
  }> = [];

  let nextIdx = existingPaperCount + 1;

  for (const pdf of pdfs) {
    const inferred = inferPaperTypeFromFilename(pdf.name, fallbackType);
    batches.push({
      kind: "pdf",
      label: derivePaperLabel(pdf.name, `Paper ${nextIdx}`),
      paperType: inferred.paperType,
      inferredType: inferred.inferred,
      files: [pdf],
    });
    nextIdx += 1;
  }

  if (images.length === 1) {
    const img = images[0];
    const inferred = inferPaperTypeFromFilename(img.name, fallbackType);
    batches.push({
      kind: "images",
      label: derivePaperLabel(img.name, `Paper ${nextIdx}`),
      paperType: inferred.paperType,
      inferredType: inferred.inferred,
      files: [img],
    });
  } else if (images.length > 1) {
    if (imageGrouping === "combined") {
      const inferred = inferPaperTypeFromFilenames(
        images.map((i) => i.name),
        fallbackType,
      );
      batches.push({
        kind: "images",
        label: deriveCombinedImageLabel(images[0].name, `Paper ${nextIdx}`),
        paperType: inferred.paperType,
        inferredType: inferred.inferred,
        files: images,
      });
    } else {
      for (const img of images) {
        const inferred = inferPaperTypeFromFilename(img.name, fallbackType);
        batches.push({
          kind: "images",
          label: derivePaperLabel(img.name, `Paper ${nextIdx}`),
          paperType: inferred.paperType,
          inferredType: inferred.inferred,
          files: [img],
        });
        nextIdx += 1;
      }
    }
  }

  return batches;
}
