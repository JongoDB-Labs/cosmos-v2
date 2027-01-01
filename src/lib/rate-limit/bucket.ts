import { clientIpForRecords } from "@/lib/auth/client-ip";

/**
 * In-memory token-bucket rate limiter. Keyed by an arbitrary string (usually
 * `${ip}|${routeId}`); each key gets its own bucket that refills at a steady
 * rate. Sufficient for single-instance deployments and as a coarse brake on
 * brute-force / quota-burning. Replace with a Redis bucket if we scale out.
 *
 * Returns `{ allowed: false, retryAfter }` so the caller can emit a 429 with
 * the right `Retry-After` header.
 */
type Bucket = {
  tokens: number;
  lastRefill: number;
  /** When it will have refilled: from then on it says nothing a new bucket wouldn't. */
  fullAt: number;
};

const BUCKETS: Map<string, Bucket> = new Map();

// Periodically drop buckets that have refilled, to bound memory. Judged by when
// they will be full, not by `tokens`, which only changes when a key is used.
const PRUNE_INTERVAL_MS = 5 * 60 * 1000;
let lastPrune = Date.now();

function prune(now: number) {
  if (now - lastPrune < PRUNE_INTERVAL_MS) return;
  lastPrune = now;
  for (const [k, b] of BUCKETS) {
    if (now >= b.fullAt) BUCKETS.delete(k);
  }
}

/** How many keys are held: for the test that they don't pile up. */
export const bucketCount = () => BUCKETS.size;

export type RateLimitOptions = {
  /** Maximum bursts allowed in a window. */
  capacity: number;
  /** Tokens added per second of elapsed time. */
  refillPerSecond: number;
};

export type RateLimitResult =
  | { allowed: true; remaining: number }
  | { allowed: false; retryAfter: number };

export function rateLimit(
  key: string,
  opts: RateLimitOptions,
): RateLimitResult {
  const now = Date.now();
  prune(now);

  const existing = BUCKETS.get(key);
  const bucket: Bucket = existing ?? {
    tokens: opts.capacity,
    lastRefill: now,
    fullAt: now,
  };

  // Refill based on elapsed time, capped at capacity.
  const elapsedSec = (now - bucket.lastRefill) / 1000;
  bucket.tokens = Math.min(
    opts.capacity,
    bucket.tokens + elapsedSec * opts.refillPerSecond,
  );
  bucket.lastRefill = now;

  const fullAt = () => now + ((opts.capacity - bucket.tokens) / opts.refillPerSecond) * 1000;
  if (bucket.tokens < 1) {
    bucket.fullAt = fullAt();
    BUCKETS.set(key, bucket);
    // Seconds until we accrue one full token.
    const retryAfter = Math.ceil((1 - bucket.tokens) / opts.refillPerSecond);
    return { allowed: false, retryAfter: Math.max(1, retryAfter) };
  }

  bucket.tokens -= 1;
  bucket.fullAt = fullAt();
  BUCKETS.set(key, bucket);
  return { allowed: true, remaining: Math.floor(bucket.tokens) };
}

/**
 * Give back the token a successful `rateLimit` call spent, when the work it
 * guarded didn't happen (a failed post), so a retry isn't refused for it.
 */
export function refundRateLimit(key: string, opts: RateLimitOptions): void {
  const bucket = BUCKETS.get(key);
  if (bucket) bucket.tokens = Math.min(opts.capacity, bucket.tokens + 1);
}

/**
 * Pull a stable IP from forwarded headers. Falls back to a placeholder so the
 * bucket still rate-limits unidentified callers as a group rather than letting
 * them slip past.
 */
export function getRateLimitKey(
  request: Request,
  routeId: string,
  userId?: string,
): string {
  if (userId) return `u:${userId}|${routeId}`;
  const ip = clientIpForRecords(request.headers) ?? "anon";
  return `ip:${ip}|${routeId}`;
}
