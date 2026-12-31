"use client";

import { UPLOAD_LIMITS } from "./schemas";

async function loadPdfJs() {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  return pdfjs;
}

function canvasToCompressedJpeg(canvas: HTMLCanvasElement, maxBytes = UPLOAD_LIMITS.apiMaxImageBytes): string {
  let quality = 0.84;
  let dataUrl = canvas.toDataURL("image/jpeg", quality);
  // Rough byte size of base64 payload
  while (quality > 0.45 && dataUrl.length * 0.75 > maxBytes) {
    quality -= 0.1;
    dataUrl = canvas.toDataURL("image/jpeg", quality);
  }
  return dataUrl;
}

export async function renderPdfToJpegs(
  file: File,
  maxPages: number,
): Promise<Array<{ pageNumber: number; dataUrl: string }>> {
  const pdfjs = await loadPdfJs();
  const buffer = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: buffer }).promise;

  if (doc.numPages > maxPages) {
    throw new Error(`PDF has ${doc.numPages} pages, which exceeds the limit of ${maxPages} pages.`);
  }

  const pages: Array<{ pageNumber: number; dataUrl: string }> = [];

  for (let i = 1; i <= doc.numPages; i += 1) {
    const page = await doc.getPage(i);
    const unscaled = page.getViewport({ scale: 1 });
    const longest = Math.max(unscaled.width, unscaled.height);
    const scale = Math.min(2.2, UPLOAD_LIMITS.maxImageDimensionPx / longest);
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not initialize browser canvas context.");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    const dataUrl = canvasToCompressedJpeg(canvas);
    pages.push({ pageNumber: i, dataUrl });
  }

  return pages;
}

export async function resizeImageFileToJpeg(file: File): Promise<string> {
  const img = new Image();
  const objectUrl = URL.createObjectURL(file);
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error(`Could not decode image: ${file.name}`));
      img.src = objectUrl;
    });

    const longest = Math.max(img.naturalWidth, img.naturalHeight);
    const ratio = longest > UPLOAD_LIMITS.maxImageDimensionPx ? UPLOAD_LIMITS.maxImageDimensionPx / longest : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));

    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not initialize browser canvas context.");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    return canvasToCompressedJpeg(canvas);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function rotateImageDataUrl(dataUrl: string, deltaDegrees: 90 | -90): Promise<string> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Could not rotate image."));
    img.src = dataUrl;
  });

  const canvas = document.createElement("canvas");
  canvas.width = img.naturalHeight;
  canvas.height = img.naturalWidth;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not initialize browser canvas context.");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((deltaDegrees * Math.PI) / 180);
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);

  return canvasToCompressedJpeg(canvas);
}

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return res.blob();
}
