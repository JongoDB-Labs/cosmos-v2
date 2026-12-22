import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { createClassificationResolver } from "@/lib/classification/resolver";
import { entityUrl } from "@/lib/mentions/urls";
import { loadMemberAuthContext } from "@/lib/rbac/effective-permissions";
import { hasPermission, Permission } from "@/lib/rbac/permissions";
import { configuredPublicOrigin } from "@/lib/integrations/microsoft/hosts";
import { EmailSendError, sendAppEmail } from "@/lib/integrations/email-sender";
import { getOrgEmailConfigStrict, SENDER_VERSION_SQL } from "@/lib/integrations/org-email-config";
import { isInQuietHours } from "@/lib/notifications/quiet-hours";
import { cqlEmailTitles } from "@/lib/query/flag";
import { tooLateToSend, SIDE_EFFECT_WINDOW_MS } from "@/lib/jobs/side-effect-window";
import { findReadableWorkItem } from "@/lib/work-items/query/readable-item.server";
import {
  EMAIL_NOTIFY_HOURLY_CAP,
  cleanTypes,
  isCanonicalUuid,
  isEmailNotifyType,
  isSendableAddress,
  normalizeAddress,
  typeOnAtOf,
  type EmailNotifyType,
} from "./config";
import { buildNotificationEmail } from "./message";
import { notifyUnsubscribeToken } from "./token";

/**
 * Sending the email outbox, from a job (email-notify-outbox), so the email
 * provider being slow or down never holds up the Cosmos change behind a
 * notification.
 *
 * Every email is decided at SEND time, as its recipient: the org's switch is
 * still on and its own sender set up, they are still an active member who
 * reads notifications, still opted in to this type at the address they saw,
 * not in quiet hours, under the hourly cap, and still able to open the item.
 * Any "no" and the row is deleted, unsent, and counted under its reason.
 *
 * At most one email per row. The last check and a cap reservation commit in
 * one transaction right before the request (step 11; its commit is the
 * cancellation boundary). Each try that might have reached the provider is
 * `uncertain` and reuses the same idempotency key (`<row id>.<key_gen>`), so a
 * retry after a timeout cannot send a second copy. A row whose outcome can't
 * be known is settled unsent rather than risk a double.
 *
 * One org's trouble never holds up another's. Orgs are claimed in a random
 * order, one row each per batch; an org whose sender refuses, rate-limits,
 * fails slowly or times out is held (sends paused on its settings row) and
 * left alone for the rest of the run.
 *
 * Nothing the provider says is stored or logged beyond the HTTP status and a
 * fixed code: never its body, the address or the email text.
 */

const RUN_MS = 40_000;
/** No send starts unless this much of the run is left: the request timeout plus margin. */
const SEND_BUDGET_MS = 17_000;
const REQUEST_TIMEOUT_MS = 15_000;
/** A failed request this slow holds its org, like a timeout. */
const SLOW_FAILURE_MS = 5_000;
const THROTTLE_MS = 500;
const LEASE_MS = 2 * 60_000;
const BATCH_ORGS = 10;
const MAX_TRIES = 6;
const HOUR = 60 * 60_000;

const HOLD_TIMEOUT_MS = 2 * 60_000;
const HOLD_REFUSED_MS = 10 * 60_000;
const HOLD_QUOTA_MIN_MS = HOUR;
const HOLD_RATE_MIN_MS = 30_000;

export interface EmailDrainResult {
  sent: number;
  /** Not sent, by design (every reason below added up). */
  skipped: number;
  /** Skipped because the person reached the hourly cap. */
  capped: number;
  /** Deleted unsent because the notification was over an hour old. */
  tooLate: number;
  /** Will be tried again (a transient failure). */
  retried: number;
  /** Not sent because the sender refused it or kept failing. */
  failed: number;
  /** Settled with an unknown outcome: may or may not have been delivered. */
  uncertain: number;
  /** Claimed but given back untried (org held, run out of time, aborted). */
  released: number;
  /** Orgs paused in this run (refused, rate-limited, slow or timed out). */
  held: number;
  /** Rows that failed unexpectedly (they come back after their lease). */
  errors: number;
  /** Age in seconds of the oldest row still queued, after the run. */
  oldestQueuedS: number;
  /** Per-reason counts, e.g. skip_opted_out. */
  [reason: `skip_${string}`]: number;
}

export interface EmailDrainOptions {
  signal?: AbortSignal;
  send?: typeof sendAppEmail;
  /** Wall clock for stored times (tests pass a fake). */
  now?: () => Date;
  /** Monotonic ms for the run's own deadline (tests pass a fake). */
  elapsed?: () => number;
  /** Salt for the random org order of one batch (tests pass a seeded one). */
  orderSalt?: () => string;
  /** Only these orgs (tests share a database). */
  orgId?: string | string[];
  /** Overrides for tests. */
  timing?: Partial<{ runMs: number; sendBudgetMs: number; requestTimeoutMs: number; slowFailureMs: number; throttleMs: number }>;
}

interface Row {
  id: string;
  org_id: string;
  user_id: string;
  notified_at: Date;
  payload: unknown;
  attempts: number;
  lease_id: string;
  uncertain: boolean;
  key_gen: number;
}

type Check =
  | { lost: true }
  | { skip: string; settle?: "uncertain" }
  | { release: "held" | "rebuild" }
  | { unreadable: string }
  | { go: { config: { apiKey: string; from: string }; version: string } };

class Run {
  readonly out: EmailDrainResult = {
    sent: 0, skipped: 0, capped: 0, tooLate: 0, retried: 0, failed: 0, uncertain: 0, released: 0, held: 0, errors: 0, oldestQueuedS: 0,
  };
  /** Orgs left alone for the rest of this run. */
  readonly excluded = new Set<string>();
  readonly delivered = new Set<string>();
  private lastSendEnd = -Infinity;
  readonly now: () => Date;
  readonly elapsed: () => number;
  readonly send: typeof sendAppEmail;
  readonly t: { runMs: number; sendBudgetMs: number; requestTimeoutMs: number; slowFailureMs: number; throttleMs: number };
  readonly start: number;
  stopped = false;

  constructor(readonly opts: EmailDrainOptions) {
    this.now = opts.now ?? (() => new Date());
    this.elapsed = opts.elapsed ?? (() => performance.now());
    this.send = opts.send ?? sendAppEmail;
    this.t = {
      runMs: RUN_MS, sendBudgetMs: SEND_BUDGET_MS, requestTimeoutMs: REQUEST_TIMEOUT_MS, slowFailureMs: SLOW_FAILURE_MS, throttleMs: THROTTLE_MS,
      ...opts.timing,
    };
    this.start = this.elapsed();
  }

  get orgFilter(): string[] | null {
    const o = this.opts.orgId;
    return o === undefined ? null : Array.isArray(o) ? o : [o];
  }

  /** Time left for a send to start and finish inside the run. */
  canStartSend(): boolean {
    return !this.opts.signal?.aborted && this.elapsed() - this.start <= this.t.runMs - this.t.sendBudgetMs;
  }

  skip(reason: string) {
    this.out.skipped++;
    if (reason === "capped") this.out.capped++;
    if (reason === "too_late") this.out.tooLate++;
    const k = `skip_${reason}` as const;
    this.out[k] = (this.out[k] ?? 0) + 1;
  }

  /** Wait out the throttle since the last send; false when aborted while waiting. */
  async throttle(): Promise<boolean> {
    const wait = this.lastSendEnd + this.t.throttleMs - this.elapsed();
    if (wait > 0) await abortableSleep(wait, this.opts.signal);
    return !this.opts.signal?.aborted;
  }

  sendEnded() {
    this.lastSendEnd = this.elapsed();
  }
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

const orgScope = (orgs: string[] | null, column: Prisma.Sql) =>
  orgs ? Prisma.sql`AND ${column} = ANY(${orgs}::uuid[])` : Prisma.empty;

/** Send what's due. Safe to run again at any time (a leader change can repeat a run). */
export async function drainEmailNotifyOutbox(opts: EmailDrainOptions = {}): Promise<EmailDrainResult> {
  const run = new Run(opts);
  await purge(run);

  while (!run.stopped && run.canStartSend()) {
    const batch = await claim(run);
    if (!batch.length) break;
    for (let i = 0; i < batch.length; i++) {
      const row = batch[i];
      if (run.stopped || !run.canStartSend()) {
        // Out of time, or aborted: give the rest back untried.
        for (const r of batch.slice(i)) await release(run, r);
        run.stopped = true;
        break;
      }
      try {
        await processRow(run, row);
      } catch (e) {
        // Unexpected (a database error, say): the row keeps its lease and comes
        // back after it. Counted, logged by kind only, and shown on the org's card.
        run.out.errors++;
        console.error(`[email-notify] org ${row.org_id}: a row failed unexpectedly (internal):`, e instanceof Error ? e.name : "unknown");
        await recordError(run, row.org_id, "internal");
      }
    }
  }

  for (const orgId of run.delivered) {
    await prisma.emailNotifySettings
      .updateMany({ where: { orgId }, data: { lastSentAt: run.now() } })
      .catch(() => undefined);
  }
  const oldest = await prisma.$queryRaw<{ at: Date | null }[]>`
    SELECT min(notified_at) AS at FROM email_notify_outbox WHERE true ${orgScope(run.orgFilter, Prisma.sql`org_id`)}`;
  if (oldest[0]?.at) run.out.oldestQueuedS = Math.max(0, Math.round((run.now().getTime() - oldest[0].at.getTime()) / 1000));
  return run.out;
}

/** Rows over an hour old go, whatever their backoff or hold; reservations over a day old go too. */
async function purge(run: Run) {
  const now = run.now();
  const cutoff = new Date(now.getTime() - SIDE_EFFECT_WINDOW_MS);
  const gone = await prisma.$executeRaw`
    DELETE FROM email_notify_outbox WHERE notified_at < ${cutoff} ${orgScope(run.orgFilter, Prisma.sql`org_id`)}`;
  for (let i = 0; i < gone; i++) run.skip("too_late");
  const dayAgo = new Date(now.getTime() - 24 * HOUR);
  const orgs = run.orgFilter;
  await prisma.$executeRaw`
    DELETE FROM email_notify_sends WHERE sent_at < ${dayAgo}
    ${orgs ? Prisma.sql`AND user_id IN (SELECT user_id FROM org_members WHERE org_id = ANY(${orgs}::uuid[]))` : Prisma.empty}`;
}

/**
 * One row from each of up to 10 orgs with something due, orgs in a random
 * order, each org's oldest due row. Each gets a fresh lease and comes back in
 * 2 minutes if this run doesn't finish it. A row still marked in flight (a run
 * stopped mid-send) becomes uncertain.
 */
async function claim(run: Run): Promise<Row[]> {
  const now = run.now();
  const salt = run.opts.orderSalt?.() ?? randomUUID();
  const excluded = [...run.excluded];
  return prisma.$transaction(async (tx) => {
    const picked = await tx.$queryRaw<{ id: string }[]>`
      WITH orgs AS (
        SELECT o.org_id FROM email_notify_outbox o
        WHERE o.next_attempt_at <= ${now}
          AND NOT (o.org_id = ANY(${excluded}::uuid[]))
          AND NOT EXISTS (SELECT 1 FROM email_notify_settings s WHERE s.org_id = o.org_id AND s.held_until > ${now})
          ${orgScope(run.orgFilter, Prisma.sql`o.org_id`)}
        GROUP BY o.org_id
        ORDER BY md5(o.org_id::text || ${salt})
        LIMIT ${BATCH_ORGS}
      )
      SELECT r.id FROM orgs, LATERAL (
        SELECT x.id FROM email_notify_outbox x
        WHERE x.org_id = orgs.org_id AND x.next_attempt_at <= ${now}
        ORDER BY x.next_attempt_at, x.id
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      ) r`;
    const rows: Row[] = [];
    for (const p of picked) {
      const lease = randomUUID();
      const r = await tx.$queryRaw<Row[]>`
        UPDATE email_notify_outbox
        SET lease_id = ${lease}::uuid,
            next_attempt_at = ${new Date(now.getTime() + LEASE_MS)},
            uncertain = uncertain OR in_flight,
            in_flight = false
        WHERE id = ${p.id}::uuid
        RETURNING id, org_id, user_id, notified_at, payload, attempts, lease_id, uncertain, key_gen`;
      if (r[0]) rows.push(r[0]);
    }
    // Same random order as the orgs were picked in.
    return rows;
  });
}

/**
 * Give a claimed row back untried: no try counted, due now. If step 11 had
 * reserved it and it is not uncertain, its reservation goes too (an uncertain
 * row keeps its reservation: an earlier try may be in the inbox).
 */
async function release(run: Run, row: Row, db?: Prisma.TransactionClient) {
  const go = async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`
      DELETE FROM email_notify_sends s USING email_notify_outbox o
      WHERE s.outbox_id = o.id AND o.id = ${row.id}::uuid AND o.lease_id = ${row.lease_id}::uuid AND NOT o.uncertain`;
    const n = await tx.$executeRaw`
      UPDATE email_notify_outbox SET lease_id = NULL, next_attempt_at = ${run.now()}, in_flight = false
      WHERE id = ${row.id}::uuid AND lease_id = ${row.lease_id}::uuid`;
    if (n) run.out.released++;
  };
  if (db) await go(db);
  else await prisma.$transaction(go);
}

/** Delete the row (lease-guarded). Its reservation, if any, stays. */
async function settle(row: Row, db: Pick<Prisma.TransactionClient, "$executeRaw"> = prisma) {
  return db.$executeRaw`DELETE FROM email_notify_outbox WHERE id = ${row.id}::uuid AND lease_id = ${row.lease_id}::uuid`;
}

/** Record a fixed error code on the org's card (its own transaction). */
async function recordError(run: Run, orgId: string, code: string) {
  await prisma.emailNotifySettings
    .updateMany({ where: { orgId }, data: { lastErrorAt: run.now(), lastErrorCode: code.slice(0, 80) } })
    .catch(() => undefined);
}

/**
 * Pause an org's sends until `until` (only ever later), if its sender is
 * still the one that failed: a refusal seen with an old key never pauses a
 * sender an owner has just fixed. Its own transaction, settings row first.
 * The org is left alone for the rest of this run either way.
 */
async function holdOrg(run: Run, orgId: string, version: string, until: Date, code: string) {
  run.excluded.add(orgId);
  const applied = await prisma.$transaction(async (tx) => {
    const s = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM email_notify_settings WHERE org_id = ${orgId}::uuid FOR UPDATE`;
    if (!s.length) return false;
    const cur = await tx.$queryRaw<{ version: string }[]>`
      SELECT ${SENDER_VERSION_SQL} AS version FROM org_email_settings WHERE org_id = ${orgId}::uuid FOR SHARE`;
    if (cur[0]?.version !== version) return false;
    await tx.$executeRaw`
      UPDATE email_notify_settings
      SET held_until = GREATEST(coalesce(held_until, ${until}), ${until}),
          last_error_at = ${run.now()}, last_error_code = ${code.slice(0, 80)}, updated_at = ${run.now()}
      WHERE org_id = ${orgId}::uuid`;
    return true;
  });
  if (applied) run.out.held++;
}

interface Built {
  to: string;
  type: EmailNotifyType;
  email: { subject: string; text: string; html: string };
  unsubscribeUrl: string;
  /** For step 11's recheck: the item, and whether its title is in the email. */
  workItemId: string;
  titleShown: boolean;
}

/** Steps 1-10: the checks that need no lock, then the email. */
async function prepare(run: Run, row: Row): Promise<{ skip: string } | { release: true } | { unreadable: string } | { built: Built }> {
  const p = (row.payload ?? {}) as { type?: unknown; workItemId?: unknown };
  if (!isEmailNotifyType(p.type) || !isCanonicalUuid(p.workItemId)) return { skip: "bad_row" };
  const type = p.type;

  // 1. An org left alone in this run.
  if (run.excluded.has(row.org_id)) return { release: true };

  // 2. Switch on, and this notification came after it was turned on.
  const settings = await prisma.emailNotifySettings.findUnique({
    where: { orgId: row.org_id },
    select: { enabled: true, enabledAt: true, publicOrigin: true },
  });
  if (!settings?.enabled || !settings.enabledAt || !(row.notified_at > settings.enabledAt)) return { skip: "switched_off" };

  // 3. The org's own sender.
  const sender = await getOrgEmailConfigStrict(row.org_id);
  if (sender.kind === "not_configured") {
    await recordError(run, row.org_id, "sender_not_configured");
    return { skip: "sender_not_configured" };
  }
  if (sender.kind === "unreadable") return { unreadable: sender.version };

  // 4. Still an active member who reads notifications.
  const user = await prisma.user.findUnique({ where: { id: row.user_id }, select: { email: true, deactivatedAt: true } });
  if (!user || user.deactivatedAt) return { skip: "not_member" };
  const auth = await loadMemberAuthContext(row.org_id, row.user_id);
  if (!auth) return { skip: "not_member" };
  if (!hasPermission(auth.permissions, Permission.NOTIFICATION_READ)) return { skip: "no_notifications" };

  // 5. Still opted in to this type, since before this notification.
  const prefs = await prisma.emailNotifyPrefs.findUnique({
    where: { orgId_userId: { orgId: row.org_id, userId: row.user_id } },
    select: { notifyTypes: true, typeOnAt: true, optedInEmail: true, unsubscribeKey: true },
  });
  if (!prefs || !cleanTypes(prefs.notifyTypes).includes(type)) return { skip: "opted_out" };
  const on = typeOnAtOf(prefs.typeOnAt, type);
  if (!on || !(row.notified_at > on)) return { skip: "opted_out" };

  // 6. The address they opted in with is still their account's.
  const address = normalizeAddress(user.email);
  if (prefs.optedInEmail !== address) {
    // They opt in again for the new address (only if the pin is still the old one).
    if (prefs.optedInEmail !== null) {
      await prisma.emailNotifyPrefs.updateMany({
        where: { orgId: row.org_id, userId: row.user_id, optedInEmail: prefs.optedInEmail },
        data: { notifyTypes: [] },
      });
    }
    return { skip: "address_changed" };
  }
  if (!isSendableAddress(address)) return { skip: "address_unsendable" };

  // 7. Quiet hours (as web push; the bell still has it).
  const qh = await prisma.userPreferences.findUnique({
    where: { userId: row.user_id },
    select: { dndEnabled: true, dndStart: true, dndEnd: true, dndTimezone: true },
  });
  if (qh && isInQuietHours(run.now(), qh)) return { skip: "quiet_hours" };

  // 8. The hourly cap, across all orgs (this row's own earlier reservation aside).
  const hourAgo = new Date(run.now().getTime() - HOUR);
  const recent = await prisma.emailNotifySend.count({
    where: { userId: row.user_id, sentAt: { gt: hourAgo }, outboxId: { not: row.id } },
  });
  if (recent >= EMAIL_NOTIFY_HOURLY_CAP) return { skip: "capped" };

  // 9. Can they open the item, now?
  const item = await findReadableWorkItem({ ...auth, isApiKey: false }, row.org_id, p.workItemId);
  if (!item) return { skip: "not_visible" };

  // 10. The email.
  const org = await prisma.organization.findUnique({
    where: { id: row.org_id },
    select: { name: true, slug: true, settings: true, tenantClass: true },
  });
  if (!org) return { skip: "no_org" };
  const origin = configuredPublicOrigin() ?? settings.publicOrigin ?? null;
  if (!origin) return { skip: "no_link_origin" };
  const resolver = await createClassificationResolver(row.org_id);
  const showTitle = cqlEmailTitles(org.settings, org.tenantClass) && !resolver.restricted(item.project.id, item.title);
  const itemPath = entityUrl("workItem", { orgSlug: org.slug, id: item.id }) ?? `/${org.slug}/work-items?item=${item.id}`;
  const unsubscribeUrl = `${origin}/api/v1/unsubscribe/notifications/${notifyUnsubscribeToken(prefs.unsubscribeKey, row.org_id, row.user_id)}`;
  const email = buildNotificationEmail({
    type,
    key: item.ticketKey,
    title: showTitle ? item.title : null,
    itemUrl: `${origin}${itemPath}`,
    orgName: org.name,
    manageUrl: `${origin}/${org.slug}/settings/profile`,
    unsubscribeUrl,
  });
  return { built: { to: address, type, email, unsubscribeUrl, workItemId: item.id, titleShown: showTitle } };
}

/**
 * Step 11: the last check and the cap reservation, in one transaction right
 * before the send. Locks in the one order every writer follows: the org's
 * switch row and sender row, the person's membership and user rows, their
 * choices, then the outbox row. Everything here reads through `tx`, except
 * the item recheck (its reader has no transaction form; it takes no lock).
 */
async function lastCheckAndReserve(run: Run, row: Row, built: Built): Promise<Check> {
  const type = built.type;
  return prisma.$transaction(async (tx) => {
    const now = run.now();
    const s = await tx.$queryRaw<{ enabled: boolean; enabled_at: Date | null; held_until: Date | null }[]>`
      SELECT enabled, enabled_at, held_until FROM email_notify_settings WHERE org_id = ${row.org_id}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM org_email_settings WHERE org_id = ${row.org_id}::uuid FOR SHARE`;
    const m = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM org_members
      WHERE org_id = ${row.org_id}::uuid AND user_id = ${row.user_id}::uuid AND removed_at IS NULL FOR SHARE`;
    const u = await tx.$queryRaw<{ email: string; deactivated_at: Date | null }[]>`
      SELECT email, deactivated_at FROM users WHERE id = ${row.user_id}::uuid FOR SHARE`;
    const pr = await tx.$queryRaw<{ notify_types: string[] | null; type_on_at: unknown; opted_in_email: string | null }[]>`
      SELECT notify_types, type_on_at, opted_in_email FROM email_notify_prefs
      WHERE org_id = ${row.org_id}::uuid AND user_id = ${row.user_id}::uuid FOR SHARE`;
    const o = await tx.$queryRaw<{ lease_id: string | null; uncertain: boolean; sender_version: string | null }[]>`
      SELECT lease_id, uncertain, sender_version FROM email_notify_outbox WHERE id = ${row.id}::uuid FOR UPDATE`;

    // Another run owns it now (this lease expired): leave it to that run.
    if (!o[0] || o[0].lease_id !== row.lease_id) return { lost: true };
    const settings = s[0];
    if (settings?.held_until && settings.held_until > now) {
      run.excluded.add(row.org_id);
      await release(run, row, tx);
      return { release: "held" };
    }
    const skip = async (reason: string): Promise<Check> => {
      await settle(row, tx);
      return { skip: reason };
    };
    if (!settings?.enabled || !settings.enabled_at || !(row.notified_at > settings.enabled_at)) return skip("switched_off");
    if (!m.length || !u[0] || u[0].deactivated_at) return skip("not_member");
    const auth = await loadMemberAuthContext(row.org_id, row.user_id, tx);
    if (!auth) return skip("not_member");
    if (!hasPermission(auth.permissions, Permission.NOTIFICATION_READ)) return skip("no_notifications");
    // Step 9 again: access may have gone during the throttle wait and the
    // lock waits above. And the title rule, if the email shows the title.
    const item = await findReadableWorkItem({ ...auth, isApiKey: false }, row.org_id, built.workItemId);
    if (!item) return skip("not_visible");
    if (built.titleShown) {
      const org = await tx.organization.findUnique({ where: { id: row.org_id }, select: { settings: true, tenantClass: true } });
      const resolver = await createClassificationResolver(row.org_id);
      if (!org || !cqlEmailTitles(org.settings, org.tenantClass) || resolver.restricted(item.project.id, item.title)) {
        // Build it again without the title on the next pass.
        await release(run, row, tx);
        return { release: "rebuild" };
      }
    }
    const prefs = pr[0];
    if (!prefs || !cleanTypes(prefs.notify_types).includes(type)) return skip("opted_out");
    const on = typeOnAtOf(prefs.type_on_at, type);
    if (!on || !(row.notified_at > on)) return skip("opted_out");
    const address = normalizeAddress(u[0].email);
    if (prefs.opted_in_email !== address || !isSendableAddress(address)) return skip("address_changed");
    if (tooLateToSend(row.notified_at, now)) return skip("too_late");

    const sender = await getOrgEmailConfigStrict(row.org_id, tx);
    if (sender.kind === "not_configured") return skip("sender_not_configured");
    if (sender.kind === "unreadable") return { unreadable: sender.version };
    if (o[0].uncertain && o[0].sender_version && o[0].sender_version !== sender.version) {
      // A new key may be another provider account, where the idempotency key
      // would not protect a retry: settle it unsent, keeping the reservation.
      await settle(row, tx);
      return { skip: "sender_changed", settle: "uncertain" };
    }
    await tx.$executeRaw`
      UPDATE email_notify_outbox SET sender_version = ${sender.version}, in_flight = true
      WHERE id = ${row.id}::uuid AND lease_id = ${row.lease_id}::uuid`;
    await tx.$executeRaw`
      INSERT INTO email_notify_sends (outbox_id, user_id, sent_at) VALUES (${row.id}::uuid, ${row.user_id}::uuid, ${now})
      ON CONFLICT (outbox_id) DO UPDATE SET sent_at = EXCLUDED.sent_at, user_id = EXCLUDED.user_id`;
    return { go: { config: sender.config, version: sender.version } };
  });
}

async function processRow(run: Run, row: Row) {
  const prep = await prepare(run, row);
  if ("skip" in prep) {
    if (await settle(row)) run.skip(prep.skip);
    return;
  }
  if ("release" in prep) {
    await release(run, row);
    return;
  }
  if ("unreadable" in prep) {
    await holdOrg(run, row.org_id, prep.unreadable, new Date(run.now().getTime() + HOLD_REFUSED_MS), "credential_unreadable");
    await release(run, row);
    return;
  }
  const { built } = prep;

  // Wait out the throttle before the last check, so the check is fresh.
  if (!(await run.throttle()) || !run.canStartSend()) {
    await release(run, row);
    run.stopped = true;
    return;
  }

  const check = await lastCheckAndReserve(run, row, built);
  if ("lost" in check) return;
  if ("skip" in check) {
    if (check.settle === "uncertain") run.out.uncertain++;
    run.skip(check.skip);
    return;
  }
  if ("release" in check) return;
  if ("unreadable" in check) {
    await holdOrg(run, row.org_id, check.unreadable, new Date(run.now().getTime() + HOLD_REFUSED_MS), "credential_unreadable");
    await release(run, row);
    return;
  }

  // The last chance not to send: the run may have been aborted, or run out
  // of time, while step 11 waited for its locks.
  if (!run.canStartSend()) {
    await release(run, row);
    run.stopped = true;
    return;
  }

  const t0 = run.elapsed();
  try {
    await run.send({
      to: built.to,
      subject: built.email.subject,
      text: built.email.text,
      html: built.email.html,
      orgConfig: check.go.config,
      idempotencyKey: `${row.id}.${row.key_gen}`,
      emailHeaders: { "List-Unsubscribe": `<${built.unsubscribeUrl}>` },
      signal: run.opts.signal,
      timeoutMs: run.t.requestTimeoutMs,
    });
  } catch (e) {
    run.sendEnded();
    await onFailure(run, row, check.go.version, e, run.elapsed() - t0);
    return;
  }
  run.sendEnded();
  // 13. Sent.
  await settle(row);
  run.out.sent++;
  run.delivered.add(row.org_id);
}

/** After a try that may have reached the provider: retry later with the same key. */
async function retryUncertain(run: Run, row: Row, code: string, minWaitMs = 0, countTry = true) {
  const now = run.now();
  const tries = row.attempts + (countTry ? 1 : 0);
  if (countTry && tries >= MAX_TRIES) {
    // Give up; the reservation stays (it may have been delivered).
    if (await settle(row)) run.out.failed++;
    return;
  }
  const wait = Math.max(minWaitMs, 30_000 * 2 ** row.attempts);
  const n = await prisma.$executeRaw`
    UPDATE email_notify_outbox
    SET uncertain = true, in_flight = false, attempts = ${tries}, last_error = ${code},
        next_attempt_at = ${new Date(now.getTime() + wait)}
    WHERE id = ${row.id}::uuid AND lease_id = ${row.lease_id}::uuid`;
  if (n) run.out.retried++;
}

/**
 * Step 14 for a refusal that is retried (429, 401/403): the provider did not
 * take it. A row that was never uncertain drops its reservation and gets a new
 * idempotency key for its next try; an uncertain one keeps both. Then the row
 * is given back untried, to wait on the org's hold.
 */
async function refusedRetry(run: Run, row: Row) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      UPDATE email_notify_outbox SET key_gen = key_gen + 1
      WHERE id = ${row.id}::uuid AND lease_id = ${row.lease_id}::uuid AND NOT uncertain`;
    await release(run, row, tx);
  });
}

async function onFailure(run: Run, row: Row, version: string, e: unknown, tookMs: number) {
  const err = e instanceof EmailSendError ? e : null;
  const slow = tookMs >= run.t.slowFailureMs;
  const at = (ms: number) => new Date(run.now().getTime() + ms);

  if (err?.code === "aborted") {
    // Stop the run, no try counted. If the request was already on its way, the
    // row keeps in_flight and comes back as uncertain after its lease.
    run.stopped = true;
    return;
  }

  if (err?.code === "timeout") {
    await holdOrg(run, row.org_id, version, at(HOLD_TIMEOUT_MS), "sender_timeout");
    await retryUncertain(run, row, "timeout");
    return;
  }
  if (err && (err.code === "network" || (err.code === "http" && err.status >= 500))) {
    if (slow) await holdOrg(run, row.org_id, version, at(HOLD_TIMEOUT_MS), "sender_slow");
    await retryUncertain(run, row, err.code === "network" ? "network" : String(err.status));
    return;
  }
  if (err?.code === "http" && err.status === 409 && err.providerCode === "concurrent_idempotent_requests") {
    // An earlier request with this key is still running.
    await retryUncertain(run, row, "409_concurrent", 30_000, false);
    return;
  }
  if (err?.code === "http" && err.status === 409 && err.providerCode === "invalid_idempotent_request") {
    // The provider has this key with different content: the first try may or
    // may not have arrived. Settled unsent, reservation kept; never a second email.
    if (await settle(row)) {
      run.out.uncertain++;
      run.skip("idempotency_mismatch");
    }
    return;
  }
  if (err?.code === "http" && err.status === 429) {
    const quota = err.providerCode === "daily_quota_exceeded" || err.providerCode === "monthly_quota_exceeded";
    const holdMs = Math.max(err.retryAfterMs ?? 0, quota ? HOLD_QUOTA_MIN_MS : HOLD_RATE_MIN_MS, slow ? HOLD_TIMEOUT_MS : 0);
    await holdOrg(run, row.org_id, version, at(holdMs), quota ? "quota_exceeded" : "rate_limited");
    await refusedRetry(run, row);
    return;
  }
  if (err?.code === "http" && (err.status === 401 || err.status === 403)) {
    const code = err.providerCode ? `sender_refused:${err.providerCode}` : "sender_refused";
    await holdOrg(run, row.org_id, version, at(Math.max(HOLD_REFUSED_MS, slow ? HOLD_TIMEOUT_MS : 0)), code);
    await refusedRetry(run, row);
    return;
  }

  // Any other refusal (or an error before the request left): not sent, not
  // retried. The reservation goes unless an earlier try may have arrived.
  const code = err ? (err.code === "http" ? `http_${err.status}${err.providerCode ? `:${err.providerCode}` : ""}` : err.code) : "internal";
  await recordError(run, row.org_id, code);
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      DELETE FROM email_notify_sends s USING email_notify_outbox o
      WHERE s.outbox_id = o.id AND o.id = ${row.id}::uuid AND o.lease_id = ${row.lease_id}::uuid AND NOT o.uncertain`;
    if (await settle(row, tx)) run.out.failed++;
  });
}
