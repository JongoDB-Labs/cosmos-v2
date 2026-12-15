/**
 * Request limits shared by the batch routes.
 */
import { problem, ProblemError } from "@/lib/openapi/problem";
import { getRateLimitKey, rateLimit } from "@/lib/rate-limit/bucket";
import { BATCH_MAX_BODY_BYTES } from "@/lib/openapi/schemas/work-item-batch";

export { BATCH_MAX_BODY_BYTES };

/**
 * Refuse a body over 2 MB, or one with no stated size, before reading it.
 * Browsers always send the size for a JSON fetch.
 */
export function refuseLargeBody(request: Request): void {
  const raw = request.headers.get("content-length");
  if (raw === null) throw new ProblemError(400, "invalid_request", "Send the request's size (Content-Length).");
  if (!(Number(raw) <= BATCH_MAX_BODY_BYTES)) {
    throw new ProblemError(400, "invalid_request", "This plan is too large to save. Split it into smaller plans.");
  }
}

/**
 * Saves (create, save): 60 a minute per person, per app process. Over it: a
 * 429 in the standard problem format, with Retry-After.
 */
export function saveRateLimit(request: Request, userId: string) {
  const result = rateLimit(getRateLimitKey(request, "work-item-batch.save", userId), { capacity: 60, refillPerSecond: 1 });
  if (result.allowed) return null;
  return problem(429, "rate_limited", "Too many saves. Wait a moment and try again.", {
    request,
    headers: { "Retry-After": String(result.retryAfter) },
  });
}

/**
 * Capacity reads: 60 a minute per person, per app process. Each one reads the
 * plan's sprints' items, so a tight loop is refused.
 */
export function capacityRateLimit(request: Request, userId: string) {
  const result = rateLimit(getRateLimitKey(request, "work-item-batch.capacity", userId), { capacity: 60, refillPerSecond: 1 });
  if (result.allowed) return null;
  return problem(429, "rate_limited", "Too many requests. Wait a moment and try again.", {
    request,
    headers: { "Retry-After": String(result.retryAfter) },
  });
}

/**
 * Commits: 10 a minute per person, per app process. A commit holds the
 * project's ticket lock, so a tight loop of them is refused.
 */
export function commitRateLimit(request: Request, userId: string) {
  const result = rateLimit(getRateLimitKey(request, "work-item-batch.commit", userId), { capacity: 10, refillPerSecond: 10 / 60 });
  if (result.allowed) return null;
  return problem(429, "rate_limited", "Too many tries to create this plan. Wait a moment and try again.", {
    request,
    headers: { "Retry-After": String(result.retryAfter) },
  });
}

/** Parent searches: 60 a minute per person, per app process (one per pause in typing). */
export function parentsRateLimit(request: Request, userId: string) {
  const result = rateLimit(getRateLimitKey(request, "work-item-batch.parents", userId), { capacity: 60, refillPerSecond: 1 });
  if (result.allowed) return null;
  return problem(429, "rate_limited", "Too many searches. Wait a moment and try again.", {
    request,
    headers: { "Retry-After": String(result.retryAfter) },
  });
}
