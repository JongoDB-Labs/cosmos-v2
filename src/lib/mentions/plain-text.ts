import {
  ENTITY_LABEL,
  ENTITY_PREFIX,
  TOKEN_RE,
  isEntityType,
  refKey,
  type EntityType,
} from "./refs";

/**
 * Render a body's mention tokens as readable text.
 *
 * For places that cannot render React chips — notification titles and bodies,
 * push payloads, AI prompts, Teams cards. The stored form is an id
 * (`<@uuid>` for a person, `<@type:id>` for anything else) precisely so the
 * label can change without rewriting content; the cost is that every plain-text
 * consumer has to resolve it, and five of them were not.
 *
 * ## What this replaces
 *
 * Five call sites each carried the same line:
 *
 *     content.replace(/<@[0-9a-f-]{36}>/gi, "@user")
 *
 * Two defects in it. It rendered a hardcoded `"@user"`, so a notification read
 * "@user please review" and never told the recipient who was actually
 * addressed — including themselves. And it matched ONLY the legacy 36-character
 * people form, so a typed token (`<@workItem:…>`, `<@project:…>`) survived
 * verbatim and a raw uuid was shown to the reader.
 *
 * One function, one behaviour, and a raw id can never reach a reader from any
 * of them.
 */

/**
 * @param content  the stored body
 * @param labels   `refKey(type, id)` → display label. The same keying
 *                 `useRefResolver` and `MarkdownContent` use, so a caller can
 *                 pass a map it already has. Omit it to get the safe generic
 *                 fallbacks below.
 */
export function mentionsToPlainText(
  content: string,
  labels?: ReadonlyMap<string, string>,
): string {
  if (!content) return "";
  // A fresh regex per call: TOKEN_RE is a module-level /g literal, and sharing
  // its `lastIndex` across calls makes the SECOND caller skip the start of its
  // own string. `parseRefs` clones it for the same reason.
  const re = new RegExp(TOKEN_RE.source, "gi");
  return content.replace(re, (_full, rawType: string | undefined, id: string) => {
    const type: EntityType = isEntityType(rawType) ? rawType : "user";
    const label = labels?.get(refKey(type, id));
    if (label) return `${ENTITY_PREFIX[type]}${label}`;
    // Unresolved. Never fall through to the id — a uuid in a notification body
    // is noise to a person and a small leak of internal identifiers.
    return type === "user"
      ? "@someone"
      : `${ENTITY_PREFIX[type]}${ENTITY_LABEL[type].toLowerCase()}`;
  });
}

/**
 * Build the label map for a set of people.
 *
 * Every notification call site already loads the mentioned org members to
 * decide the fan-out; this turns that same list into the map, so resolving the
 * snippet costs no extra query — only a wider `select`.
 */
export function userMentionLabels(
  users: ReadonlyArray<{ id: string; displayName: string }>,
): Map<string, string> {
  return new Map(users.map((u) => [refKey("user", u.id), u.displayName]));
}

/**
 * A display name we are willing to print as plain "@Name" text in a bot post:
 * letters, marks, digits, spaces and . ' ’ _ - only, 1 to 64 chars. Anything
 * else (Markdown, a link, a token, a line break) could change how the post
 * renders, so such a name falls back to "@someone" instead.
 */
const SAFE_NAME_RE = /^[\p{L}\p{M}\p{N} .'’_-]{1,64}$/u;

function safeName(name: string | undefined): string | null {
  if (typeof name !== "string") return null;
  const t = name.trim();
  return SAFE_NAME_RE.test(t) ? t : null;
}

/**
 * Same token rule and flags as the chat renderer (`renderInline` in
 * `markdown-content.tsx`), plus any run of "<" right before the token. The
 * lookbehind makes a match start only at the FIRST "<" of a run: without it the
 * regex re-tries from every "<" and a long run of "<" costs quadratic time.
 */
function personTokenRe(): RegExp {
  return new RegExp("(?<!<)<*(?:" + TOKEN_RE.source + ")", "gi");
}

/**
 * Turn every token the chat renderer would show as a PERSON chip into plain
 * "@Name" text. Entity tokens (work items, projects, …) are kept as is.
 *
 * Why: bot model text must never show a person chip. The Note-taker's own
 * server-built line ("I drafted N items for <chip> to review: …") is the only
 * bot text that may carry one, and it is appended after this runs. Without
 * this, a prompt-injected model could write a look-alike of that line.
 *
 * The renderer treats a token as a person when its type is missing or is not
 * an exact (case-sensitive) entity type, so `<@uuid>`, `<@user:x>`, `<@User:x>`
 * and `<@zz:x>` are all converted. Leading "<"s are removed with the token:
 * otherwise `<<@id>>` would become `<@Ana>`, a token again. The replacement
 * holds no "<" or ">", so no new token can form across it.
 *
 * Limits: entity chips stay (none uses the "@" prefix); look-alike plain text
 * with no chip is allowed; tokens inside code spans are converted too.
 *
 * @param namesById  user id → display name. Ids are tried as written, then
 *                   lower-cased. Unknown or unsafe names become "@someone".
 */
export function personMentionsAsText(
  content: string,
  namesById: ReadonlyMap<string, string>,
): string {
  if (!content) return content;
  return content.replace(personTokenRe(), (full, rawType: string | undefined, id: string) => {
    if (isEntityType(rawType) && rawType !== "user") return full;
    const name = safeName(namesById.get(id) ?? namesById.get(id.toLowerCase()));
    return "@" + (name ?? "someone");
  });
}

/** Lower-cased ids of the tokens `personMentionsAsText` would convert. */
export function personMentionIds(content: string): string[] {
  if (!content) return [];
  const ids = new Set<string>();
  for (const m of content.matchAll(personTokenRe())) {
    const rawType = m[1];
    if (isEntityType(rawType) && rawType !== "user") continue;
    ids.add(m[2].toLowerCase());
  }
  return [...ids];
}
