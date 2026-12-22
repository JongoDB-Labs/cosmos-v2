import type { EmailNotifyType } from "./config";

/**
 * What a notification email says: a heading, the item's key as a link, and
 * its title only when the reader may have it by email (null otherwise, and the
 * line says "Restricted"). Never a description or a comment. Built only from
 * its inputs (no clock, no random ids), so the same row builds the same email
 * on every try: the idempotency key then protects a retry after a timeout.
 */

const HEADINGS: Record<EmailNotifyType, string> = {
  assigned: "Assigned to you",
  mentioned: "You were mentioned",
};

const TITLE_MAX = 150;

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** One line: control characters removed, whitespace collapsed, at most 150 characters. */
export function oneLineTitle(title: string): string {
  const flat = title.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
  return Array.from(flat).slice(0, TITLE_MAX).join("");
}

/** Same for the key and org name, which go in the subject and headings. */
const oneLine = (s: string) =>
  s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();

export interface NotificationEmailInput {
  type: EmailNotifyType;
  key: string;
  /** The item's title, or null when it must not leave by email. Check markings BEFORE passing it. */
  title: string | null;
  itemUrl: string;
  orgName: string;
  manageUrl: string;
  unsubscribeUrl: string;
}

export function buildNotificationEmail(i: NotificationEmailInput): { subject: string; text: string; html: string } {
  const heading = HEADINGS[i.type];
  const key = oneLine(i.key);
  const title = i.title === null ? null : oneLineTitle(i.title);
  const org = oneLine(i.orgName);
  const subject = title ? `${heading}: ${key} - ${title}` : `${heading}: ${key}`;
  const titleLine = title ?? "Restricted";
  const why = `You get this because you turned on email notifications in COSMOS for ${org}.`;
  const text = [
    heading,
    "",
    `${key}: ${titleLine}`,
    i.itemUrl,
    "",
    why,
    `Manage: ${i.manageUrl}`,
    `Unsubscribe: ${i.unsubscribeUrl}`,
    "",
  ].join("\n");
  const html = [
    `<p><strong>${escapeHtml(heading)}</strong></p>`,
    `<p><a href="${escapeHtml(i.itemUrl)}">${escapeHtml(key)}</a> ${escapeHtml(titleLine)}</p>`,
    `<p style="color:#666;font-size:12px;">${escapeHtml(why)} ` +
      `<a href="${escapeHtml(i.manageUrl)}">Manage</a> · <a href="${escapeHtml(i.unsubscribeUrl)}">Unsubscribe</a></p>`,
  ].join("\n");
  return { subject, text, html };
}
