import { webhookUrlSchema } from "@/lib/security/webhook-url";
import { requestPublicUrl } from "@/lib/security/outbound-post.server";
import { z } from "zod";
import type { ToolContext } from "./_ctx";

const fetchUrlSchema = z.object({
  url: webhookUrlSchema,
});

const MAX_BYTES = 1_000_000; // characters kept: about 1 MB
const TIMEOUT_MS = 30_000;

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** HTML entities, decoded in one pass (so "&amp;lt;" is "&lt;", not "<"). */
function decodeEntities(s: string): string {
  return s.replace(/&(?:([a-z]+)|#(\d{1,7})|#x([0-9a-f]{1,6}));/gi, (m, name: string | undefined, dec: string | undefined, hex: string | undefined) => {
    if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? m;
    const cp = dec ? Number(dec) : parseInt(hex!, 16);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
  });
}

/**
 * Naive HTML → text. Drops `<script>` / `<style>` blocks and comments, then
 * decodes entities, then strips tags until nothing changes, and collapses
 * whitespace. Decoding comes BEFORE stripping, and stripping repeats: an
 * encoded "&lt;img onerror&gt;" would otherwise come out as a real tag, and
 * removing one tag can join two halves into another ("<scr<script>ipt>").
 * Good enough for "give the model the gist" — we are not trying to be a
 * perfect renderer.
 */
export function stripHtmlToText(html: string): string {
  let s = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  s = decodeEntities(s);
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(/<[^<>]*>/g, " ");
  }
  return s.replace(/\s+/g, " ").trim();
}

const NOT_USER_TYPED = {
  error:
    "This link isn't in the user's own message, so fetch_url won't open it. Use fetch_found_url with the same URL: it shows the user the link and asks them first.",
} as const;

const TRAILING_PUNCT = /[.,;:!?)\]}'"»”’>]+$/;

/** The normalized form two spellings of one URL share: WHATWG `href`, fragment dropped. */
function normalizeUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    return u.href;
  } catch {
    return null;
  }
}

/**
 * Every URL the user typed, normalized. A token with a scheme counts as written;
 * a bare `host.tld/path` counts for both http and https (the model adds one).
 */
export function userTypedUrls(texts: readonly string[] | undefined): Set<string> {
  const out = new Set<string>();
  for (const text of texts ?? []) {
    for (const m of text.matchAll(/\bhttps?:\/\/[^\s<>"'`]+/gi)) {
      const n = normalizeUrl(m[0].replace(TRAILING_PUNCT, ""));
      if (n) out.add(n);
    }
    for (const m of text.matchAll(/(?<![\w@./:-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s<>"'`]*)?/gi)) {
      const token = m[0].replace(TRAILING_PUNCT, "");
      for (const scheme of ["https://", "http://"]) {
        const n = normalizeUrl(scheme + token);
        if (n) out.add(n);
      }
    }
  }
  return out;
}

/**
 * `fetch_url` opens only a link the user typed; `fetch_found_url` (confirm-class)
 * opens any public link after the user's yes.
 */
export async function fetchUrl(
  input: Record<string, unknown>,
  ctx: ToolContext,
  opts: { userTypedOnly: boolean } = { userTypedOnly: true },
) {
  const parsed = fetchUrlSchema.safeParse(input);
  if (!parsed.success) {
    return { error: `Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  }
  const { url } = parsed.data;
  if (opts.userTypedOnly) {
    const n = normalizeUrl(url);
    if (!n || !userTypedUrls(ctx.userTexts).has(n)) return NOT_USER_TYPED;
  }

  try {
    // Through the same path as a webhook delivery: every address the name
    // resolves to must be public, the connection is pinned to the address
    // checked, and a redirect is returned, never followed (its target could
    // be anywhere).
    const res = await requestPublicUrl(url, {
      method: "GET",
      headers: {
        Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
        "User-Agent": "cosmos-saas/1.0 (+ai-tool)",
      },
      maxBody: MAX_BYTES,
      timeoutMs: TIMEOUT_MS,
    });

    if (res.status >= 300 && res.status < 400) {
      // Name the target so the model can ask for it (fetch_found_url): it is a link
      // the user didn't type, so it goes through the user's yes.
      const loc = res.headers["location"];
      const raw = Array.isArray(loc) ? loc[0] : loc;
      let target: string | null = null;
      try {
        target = raw ? new URL(raw, url).href : null;
      } catch {
        target = null;
      }
      return {
        error: target
          ? `Refused to follow redirect (status ${res.status}) to ${target}. To open it, call fetch_found_url with that URL (the user confirms first).`
          : `Refused to follow redirect (status ${res.status}). Resolve the final URL yourself and re-fetch.`,
      };
    }

    if (res.status < 200 || res.status >= 300) {
      return { error: `HTTP ${res.status} ${res.statusText}`.trim(), status: res.status };
    }

    const header = res.headers["content-type"];
    const contentType = (Array.isArray(header) ? header[0] : header ?? "").toLowerCase();
    const raw = res.body;

    const isHtml = contentType.includes("html") || /^\s*<(!doctype|html)/i.test(raw);
    const text = isHtml ? stripHtmlToText(raw) : raw;

    return {
      url,
      status: res.status,
      contentType: contentType || null,
      bytes: raw.length,
      truncated: res.truncated,
      text,
    };
  } catch (err) {
    return { error: `Fetch failed: ${(err as Error).message}` };
  }
}
