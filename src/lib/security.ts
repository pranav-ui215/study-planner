export function isUploadsEnabled(): boolean {
  const raw = (process.env.UPLOADS_ENABLED ?? "true").trim().toLowerCase();
  return !["false", "0", "off", "no"].includes(raw);
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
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
  // Full max run = 15 syllabus pages + 20 past-paper pages = 35 calls; allow 45 for retries/rotations
  ipMaxRequests: 45,
  globalWindowMs: 60 * 60 * 1000, // 1 hour
  globalMaxRequests: 120,
} as const;

const ipBuckets = new Map<string, RateBucket>();
const globalBucket: RateBucket = { timestamps: [] };

function prune(bucket: RateBucket, windowMs: number, now: number) {
  const cutoff = now - windowMs;
  while (bucket.timestamps.length > 0 && bucket.timestamps[0] <= cutoff) {
    bucket.timestamps.shift();
  }
}

export function checkRateLimit(clientKey: string): { allowed: true } | { allowed: false; retryAfterSec: number; reason: string } {
  const now = Date.now();

  prune(globalBucket, RATE_LIMITS.globalWindowMs, now);
  if (globalBucket.timestamps.length >= RATE_LIMITS.globalMaxRequests) {
    const oldest = globalBucket.timestamps[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMITS.globalWindowMs - now) / 1000));
    return {
      allowed: false,
      retryAfterSec,
      reason: "Hourly server request limit reached to protect Bedrock credits.",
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
    return {
      allowed: false,
      retryAfterSec,
      reason: "Too many extraction requests. Please wait before trying again.",
    };
  }

  bucket.timestamps.push(now);
  globalBucket.timestamps.push(now);

  // Opportunistic cleanup so memory stays bounded
  if (ipBuckets.size > 200) {
    for (const [k, b] of ipBuckets.entries()) {
      prune(b, RATE_LIMITS.ipWindowMs, now);
      if (b.timestamps.length === 0) ipBuckets.delete(k);
    }
  }

  return { allowed: true };
}

export function resetRateLimitsForTest() {
  ipBuckets.clear();
  globalBucket.timestamps.length = 0;
}
