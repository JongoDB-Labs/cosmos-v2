import { NextRequest } from "next/server";
import { logAudit } from "@/lib/audit";
import { findNotifyUnsubscribe, unsubscribeNotify } from "@/lib/integrations/email-notify/settings.server";

type RouteParams = { params: Promise<{ token: string }> };

/**
 * Unsubscribe from notification email without signing in. The token in the
 * link is the credential: it names one person in one org, MAC'd with that
 * person's own key, which changes whenever they opt in again.
 *
 * GET shows a confirmation with a button; only the POST it sends changes
 * anything, so a mail scanner that follows links can't unsubscribe anyone.
 * Every answer is no-store; every value shown is escaped.
 */
const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const page = (title: string, body: string, status = 200) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>` +
      `<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#1f2937}button{padding:.5rem 1rem;border-radius:.375rem;border:1px solid #2563eb;background:#2563eb;color:#fff;font-size:1rem;cursor:pointer}</style>` +
      `</head><body><h1 style="font-size:1.25rem">${escapeHtml(title)}</h1>${body}</body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );

const gone = () =>
  page("This link no longer works", "<p>You may have turned email notifications on again since. You can manage them from your Profile in COSMOS.</p>", 404);

const done = (orgName: string) =>
  page("You're unsubscribed", `<p>You won't get COSMOS notification emails for ${escapeHtml(orgName)} any more. You can turn them on again from your Profile.</p>`);

export async function GET(_request: NextRequest, { params }: RouteParams) {
  const found = await findNotifyUnsubscribe((await params).token);
  if (!found) return gone();
  if (found.off) return done(found.orgName);
  return page(
    "Unsubscribe from COSMOS notification emails?",
    `<form method="post"><p>You'll stop getting notification emails for ${escapeHtml(found.orgName)}. The bell in COSMOS still has them.</p><button type="submit">Unsubscribe</button></form>`,
  );
}

export async function POST(_request: NextRequest, { params }: RouteParams) {
  const found = await findNotifyUnsubscribe((await params).token);
  if (!found) return gone();
  if (!(await unsubscribeNotify(found))) return gone();
  await logAudit({
    orgId: found.orgId, userId: found.userId, action: "email_notifications.unsubscribed_by_link", entity: "user", entityId: found.userId,
  });
  return done(found.orgName);
}
