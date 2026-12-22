// Swappable transactional email sender.
//
// Invitation emails (and any future app-originated transactional mail) should
// go through sendAppEmail() so they arrive from a verified, branded domain
// instead of an individual user's personal mailbox — sending invites out of
// the inviter's own Gmail is what was landing them in recipients' spam.
// Resend is the only backend wired up today; swapping providers means
// changing this file alone, not every call site.
//
// CONFIG RESOLUTION PRECEDENCE (highest first):
//   1. PER-ORG — when an `orgId` is supplied and that org has a usable
//      OrgEmailSettings row (enabled, sealed key opens, fromAddress set), send
//      with the org's own vault-sealed Resend key + From (see org-email-config.ts).
//   2. ENV — else fall back to the deployment-wide RESEND_API_KEY / EMAIL_FROM.
//   3. (caller's own fallback) — with neither, isTransactionalEmailConfigured()
//      reports false and sendAppEmail() throws, so a caller can fall back to its
//      own delivery path (see invitation-email.ts's Gmail fallback). A caller that
//      skips the guard fails loudly instead of silently dropping mail.

import { getOrgEmailConfig } from "./org-email-config";

const RESEND_ENDPOINT = "https://api.resend.com/emails";

/**
 * Resend's error `name`s that may be stored or logged. Anything else becomes
 * null: Resend's body (which can echo an address or the email) is never kept
 * outside `message`.
 */
const PROVIDER_CODES = new Set([
  "rate_limit_exceeded",
  "daily_quota_exceeded",
  "monthly_quota_exceeded",
  "concurrent_idempotent_requests",
  "invalid_idempotent_request",
  "invalid_idempotency_key",
  "validation_error",
  "missing_required_field",
  "invalid_parameter",
  "invalid_from_address",
  "invalid_attachment",
  "invalid_region",
  "missing_api_key",
  "invalid_api_key",
  "restricted_api_key",
  "invalid_access",
  "security_error",
  "not_found",
  "method_not_allowed",
  "application_error",
  "internal_server_error",
]);

/**
 * Why a send failed, in fields safe to store and log: the HTTP `status` (0
 * when no answer came), a fixed `code`, Resend's error `name` when it is one
 * we know (`providerCode`), and its Retry-After in ms. `message` keeps today's
 * text, Resend's body included, for the owner's "Send test" only: never log
 * or store it.
 */
export class EmailSendError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: "http" | "timeout" | "aborted" | "network" | "not_configured",
    readonly providerCode: string | null = null,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = "EmailSendError";
  }
}

/** Retry-After as ms: delta-seconds or an HTTP date; null when absent or unreadable. */
function retryAfterMs(h: string | null): number | null {
  if (!h) return null;
  const secs = Number(h.trim());
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs, 24 * 3600) * 1000;
  const at = Date.parse(h);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.min(at - Date.now(), 24 * 3600 * 1000));
}

/** Headers a caller may put in the email itself: list headers and X- headers, one line each. */
function checkEmailHeaders(h: Record<string, string>): Record<string, string> {
  for (const [name, value] of Object.entries(h)) {
    if (!/^(List-[A-Za-z-]+|X-[A-Za-z0-9-]+)$/.test(name)) throw new Error(`email header not allowed: ${name}`);
    if (/[\r\n]/.test(value)) throw new Error(`email header ${name} has a line break`);
  }
  return h;
}

/**
 * Is the Resend transactional-email path configured for this send? True when a
 * usable PER-ORG config exists (when `orgId` is given) OR the deployment-wide env
 * (`RESEND_API_KEY` + `EMAIL_FROM`) is set. Both are read at CALL TIME (never
 * memoized) so tests and deploys see current state. The From (per-org or
 * `EMAIL_FROM`) must be a fully-formed From header on a Resend-verified domain,
 * e.g. `"Cosmos <invites@yourdomain.com>"`.
 */
export async function isTransactionalEmailConfigured(
  orgId?: string,
): Promise<boolean> {
  if (orgId && (await getOrgEmailConfig(orgId))) return true;
  return !!process.env.RESEND_API_KEY && !!process.env.EMAIL_FROM;
}

/**
 * Send one transactional email via Resend (global `fetch` — no SDK dependency).
 * Uses the PER-ORG sealed key + From when `orgId` resolves a usable config, else
 * the env `RESEND_API_KEY` / `EMAIL_FROM`. Throws when neither is configured, or
 * when Resend rejects the request, so callers that want a fallback (e.g. the
 * inviter's own Gmail) should guard with isTransactionalEmailConfigured() first
 * and catch around the call. The org's key is unsealed here, in-process, only at
 * send time and only to build the outbound Authorization header — never logged.
 */
export async function sendAppEmail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
  orgId?: string;
  /** "Send test" only: use the org's saved key/From even if the row isn't yet
   *  enabled, so an owner can verify a just-saved key before flipping it on. Real
   *  sends leave this off, so a disabled org never sends via its key. */
  includeDisabledOrgConfig?: boolean;
  /**
   * The exact sender to use (key and From), already resolved by the caller.
   * Given, there is no lookup and never the env fallback.
   */
  orgConfig?: { apiKey: string; from: string };
  /** Sent as Resend's `Idempotency-Key` HTTP header. */
  idempotencyKey?: string;
  /** Put in the email's own headers (e.g. List-Unsubscribe). List- and X- headers only. */
  emailHeaders?: Record<string, string>;
  signal?: AbortSignal;
  /** Give up after this long (the request may still have reached Resend). */
  timeoutMs?: number;
}): Promise<void> {
  let apiKey: string | undefined;
  let from: string | undefined;

  if (params.orgConfig) {
    apiKey = params.orgConfig.apiKey;
    from = params.orgConfig.from;
    if (!apiKey || !from) throw new EmailSendError("transactional email not configured", 0, "not_configured");
  } else if (params.orgId) {
    const orgConfig = params.includeDisabledOrgConfig
      ? await getOrgEmailConfig(params.orgId, { includeDisabled: true })
      : await getOrgEmailConfig(params.orgId);
    if (orgConfig) {
      apiKey = orgConfig.apiKey;
      from = orgConfig.from;
    }
  }

  if (!params.orgConfig && (!apiKey || !from)) {
    apiKey = process.env.RESEND_API_KEY;
    from = process.env.EMAIL_FROM;
  }

  if (!apiKey || !from) {
    throw new EmailSendError("transactional email not configured", 0, "not_configured");
  }

  const emailHeaders = params.emailHeaders ? checkEmailHeaders(params.emailHeaders) : null;
  const signals = [params.signal, params.timeoutMs ? AbortSignal.timeout(params.timeoutMs) : undefined].filter(
    (s): s is AbortSignal => !!s,
  );
  const signal = signals.length === 0 ? undefined : signals.length === 1 ? signals[0] : AbortSignal.any(signals);

  let res: Response;
  try {
    res = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(params.idempotencyKey ? { "Idempotency-Key": params.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from,
        to: params.to,
        subject: params.subject,
        text: params.text,
        html: params.html,
        ...(params.replyTo ? { reply_to: params.replyTo } : {}),
        ...(emailHeaders ? { headers: emailHeaders } : {}),
      }),
      ...(signal ? { signal } : {}),
    });
  } catch (e) {
    if (params.signal?.aborted) throw new EmailSendError("email send aborted", 0, "aborted");
    if (signal?.aborted) throw new EmailSendError("email send timed out", 0, "timeout");
    throw new EmailSendError(`email send failed: ${e instanceof Error ? e.message : "network error"}`, 0, "network");
  }

  if (!res.ok) {
    let bodyText = "";
    try {
      bodyText = await res.text();
    } catch {
      /* the status is enough */
    }
    let name: unknown = null;
    try {
      name = (JSON.parse(bodyText) as { name?: unknown })?.name ?? null;
    } catch {
      /* not JSON */
    }
    throw new EmailSendError(
      `Resend send failed with HTTP ${res.status}: ${bodyText}`,
      res.status,
      "http",
      typeof name === "string" && PROVIDER_CODES.has(name) ? name : null,
      retryAfterMs(res.headers.get("retry-after")),
    );
  }
}
