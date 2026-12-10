/**
 * Request limits shared by the batch routes.
 */
import { ProblemError } from "@/lib/openapi/problem";
import { checkRateLimit } from "@/lib/rate-limit/guard";

/** A full plan of 250 rows fits well inside this. */
export const BATCH_MAX_BODY_BYTES = 2 * 1024 * 1024;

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

/** Saves (create, save): 60 a minute per person, per app process. */
export function saveRateLimit(request: Request, userId: string) {
  return checkRateLimit(request, "work-item-batch.save", userId, { capacity: 60, refillPerSecond: 1 });
}
