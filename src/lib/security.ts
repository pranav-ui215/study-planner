export function isUploadsEnabled(): boolean {
  const raw = (process.env.UPLOADS_ENABLED ?? "true").trim().toLowerCase();
  return !["false", "0", "off", "no"].includes(raw);
}

function parseViewerAddress(headerValue: string): string | null {
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  // IPv6 with brackets and port: [2001:db8::1]:54321
  if (trimmed.startsWith("[")) {
    const endBracket = trimmed.indexOf("]");
    if (endBracket > 1) {
      return trimmed.slice(1, endBracket).toLowerCase();
    }
    return null;
  }

  // IPv4 with port: 203.0.113.10:54321
  const colonParts = trimmed.split(":");
  if (colonParts.length === 2 && colonParts[0] && /^\d+$/.test(colonParts[1])) {
    return colonParts[0].trim();
  }

  return trimmed.toLowerCase();
}

export function getClientIp(req: Request): string {
  // 1. Prefer CloudFront's edge-stamped viewer address (cannot be spoofed by client)
  const cfViewer = req.headers.get("cloudfront-viewer-address");
  if (cfViewer) {
    const parsed = parseViewerAddress(cfViewer);
    if (parsed) return parsed;
  }

  // 2. Otherwise use the rightmost X-Forwarded-For hop appended by the trusted proxy
  // (never the leftmost hop, which clients can spoof)
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded
      .split(",")
      .map((h) => h.trim())
      .filter(Boolean);
    if (hops.length > 0) {
      return parseViewerAddress(hops[hops.length - 1]) ?? hops[hops.length - 1];
    }
  }

  // 3. Fallback
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return parseViewerAddress(realIp) ?? realIp;
  return "unknown";
}

export function verifySameOrigin(req: Request): boolean {
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").toLowerCase();
  if (!host) return false;

  const origin = req.headers.get("origin");
  if (origin) {
    try {
      return new URL(origin).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }

  const referer = req.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }

  // Non-browser requests without Origin/Referer are rejected for credit protection
  return false;
}

export type ImageFormat = "jpeg" | "png" | "webp";

export function detectImageFormat(bytes: Uint8Array): ImageFormat | null {
  if (bytes.length < 12) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }

  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }

  return null;
}

interface RateBucket {
  timestamps: number[];
}

export const RATE_LIMITS = {
  ipWindowMs: 10 * 60 * 1000, // 10 minutes
  ipMaxRequests: 40, // covers a full 35-page max run + buffer
  ipDailyWindowMs: 24 * 60 * 60 * 1000, // 24 hours
  ipDailyMaxRequests: 100, // protects free-tier quota while staying friendly on shared Wi-Fi
  globalWindowMs: 60 * 60 * 1000, // 1 hour
  globalMaxRequests: 120,
} as const;

const ipBuckets = new Map<string, RateBucket>();
const ipDailyBuckets = new Map<string, RateBucket>();
const globalBucket: RateBucket = { timestamps: [] };

function prune(bucket: RateBucket, windowMs: number, now: number) {
  const cutoff = now - windowMs;
  while (bucket.timestamps.length > 0 && bucket.timestamps[0] <= cutoff) {
    bucket.timestamps.shift();
  }
}

export function checkRateLimit(
  clientKey: string,
  nowMs?: number,
): { allowed: true } | { allowed: false; retryAfterSec: number; reason: string } {
  const now = nowMs ?? Date.now();

  prune(globalBucket, RATE_LIMITS.globalWindowMs, now);
  if (globalBucket.timestamps.length >= RATE_LIMITS.globalMaxRequests) {
    const oldest = globalBucket.timestamps[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMITS.globalWindowMs - now) / 1000));
    return {
      allowed: false,
      retryAfterSec,
      reason:
        "Hourly extraction limit reached to protect the shared free-tier quota. Please wait a bit and try again, or click Try sample to explore immediately.",
    };
  }

  let dailyBucket = ipDailyBuckets.get(clientKey);
  if (!dailyBucket) {
    dailyBucket = { timestamps: [] };
    ipDailyBuckets.set(clientKey, dailyBucket);
  }
  prune(dailyBucket, RATE_LIMITS.ipDailyWindowMs, now);
  if (dailyBucket.timestamps.length >= RATE_LIMITS.ipDailyMaxRequests) {
    const oldest = dailyBucket.timestamps[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMITS.ipDailyWindowMs - now) / 1000));
    return {
      allowed: false,
      retryAfterSec,
      reason:
        "Daily request limit reached for this network (100 pages per 24 hours). Your completed pages are kept — try again later, or click Try sample to explore with zero quota.",
    };
  }

  let bucket = ipBuckets.get(clientKey);
  if (!bucket) {
    bucket = { timestamps: [] };
    ipBuckets.set(clientKey, bucket);
  }
  prune(bucket, RATE_LIMITS.ipWindowMs, now);
  if (bucket.timestamps.length >= RATE_LIMITS.ipMaxRequests) {
    const oldest = bucket.timestamps[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMITS.ipWindowMs - now) / 1000));
    const retryMin = Math.max(1, Math.ceil(retryAfterSec / 60));
    return {
      allowed: false,
      retryAfterSec,
      reason: `You've hit the short-term limit (40 pages per 10 minutes). Wait about ${retryMin} ${retryMin === 1 ? "minute" : "minutes"} and click Resume, or click Try sample to explore with zero quota.`,
    };
  }

  bucket.timestamps.push(now);
  dailyBucket.timestamps.push(now);
  globalBucket.timestamps.push(now);

  // Opportunistic cleanup so memory stays bounded
  if (ipBuckets.size > 200) {
    for (const [k, b] of ipBuckets.entries()) {
      prune(b, RATE_LIMITS.ipWindowMs, now);
      if (b.timestamps.length === 0) ipBuckets.delete(k);
    }
  }
  if (ipDailyBuckets.size > 500) {
    for (const [k, b] of ipDailyBuckets.entries()) {
      prune(b, RATE_LIMITS.ipDailyWindowMs, now);
      if (b.timestamps.length === 0) ipDailyBuckets.delete(k);
    }
  }

  return { allowed: true };
}

export function resetRateLimitsForTest() {
  ipBuckets.clear();
  ipDailyBuckets.clear();
  globalBucket.timestamps.length = 0;
}
