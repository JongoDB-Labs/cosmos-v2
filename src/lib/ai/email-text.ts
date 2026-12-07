/**
 * Plain text for an email Cosmo sends, built when the user is shown the
 * preview: what the preview shows is exactly what is sent.
 *
 * Pure (no server imports) so the chip, the tests and the executor share it.
 */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * Apply one removal until nothing changes, so a removal can't join the pieces
 * around it into a new match (`<scr<script>…</script>ipt>`).
 */
function removeAll(s: string, re: RegExp): string {
  let prev: string;
  do {
    prev = s;
    s = s.replace(re, "");
  } while (s !== prev);
  return s;
}

/**
 * A Gmail signature (HTML) as plain text: line and block tags become line
 * breaks, a link becomes "text (url)" when its text isn't the url, images and
 * every other tag are dropped, entities are decoded, and runs of blank lines
 * and trailing spaces are trimmed.
 */
export function htmlToPlainText(html: string): string {
  let s = html.replace(/\r\n?/g, "\n");
  s = removeAll(s, /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi);
  s = s.replace(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi, (_m, d, q, u, inner: string) => {
    const href = decodeEntities(String(d ?? q ?? u ?? "")).trim();
    const text = decodeEntities(removeAll(inner, /<[^>]*>/g)).trim();
    if (!href) return text;
    if (!text) return href;
    const bare = href.replace(/^mailto:/i, "");
    return text === href || text === bare ? text : `${text} (${href})`;
  });
  s = s.replace(/<br\s*\/?>/gi, "\n");
  // A block boundary is one line break, however many tags meet there.
  s = s.replace(/<\/?(p|div|li|tr|h[1-6]|table|ul|ol|blockquote)\b[^>]*>/gi, "\u0000");
  s = removeAll(s, /<[^>]*>/g);
  s = s.replace(/\s*\u0000[\s\u0000]*/g, (m) => (m.includes("\n") && m.split("\n").length > 2 ? "\n\n" : "\n"));
  s = decodeEntities(s);
  s = s
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s;
}

/** The separator a mail client recognises before a signature ("-- " on its own line). */
export const SIGNATURE_SEPARATOR = "\n\n-- \n";

/** The email text as sent: the body exactly as given, then the signature, if any. */
export function emailText(body: string, signatureHtml: string): string {
  const sig = htmlToPlainText(signatureHtml);
  return sig ? `${body}${SIGNATURE_SEPARATOR}${sig}` : body;
}

/** CRLF line endings, as a MIME body carries them. */
export function toCrlf(text: string): string {
  return text.replace(/\r\n?|\n/g, "\r\n");
}
