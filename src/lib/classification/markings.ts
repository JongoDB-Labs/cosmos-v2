// src/lib/classification/markings.ts
//
// Deterministic, high-precision detector for controlled-information MARKINGS.
// This is the "detector, not declassifier" tripwire: it may only turn an
// otherwise-exposable value into a withheld one — never the reverse. It catches
// MARKED CUI (banners/portion marks); UNMARKED CUI needs the future ML classifier.

// What an address can start with, before its "://". A list, not any word before a
// colon: "Classification://FED ONLY" is a marking. (git+ssh and mongodb+srv end in one of these.)
const SCHEMES = "https?|ftps?|sftp|wss?|s3|gs|abfss?|ssh|git|svn|file|postgres(?:ql)?|mysql|mariadb|mongodb|srv|rediss?|amqps?|mqtts?|kafka|ldaps?|smb|nfs|tcp|udp|rtsp|oci|docker";

// Word-boundary, case-insensitive. Anchored to real markings to avoid matching
// ordinary substrings ('acuity', 'foul', 'fournier'). Extend as new markings appear.
const MARKING_RE = new RegExp(
  [
    "\\bCUI\\b",                                  // CUI token / CUI//SP-... banner
    "\\bFOUO\\b",                                 // For Official Use Only
    "\\bNOFORN\\b",                               // Not Releasable to Foreign Nationals
    // Portion / dissemination control marks. A web address has slashes too: not
    // after its scheme (https://fedramp.gov), nor when a host name follows slashes
    // that stand alone (src="//les.example.com"). After a word they are a marking's
    // own, whatever follows: "SECRET//NF.See below". (The n of a \n is no word.)
    `(?<!(?:^|[^a-zA-Z0-9]|\\\\[bfnrt])(?:${SCHEMES}):)(?<!file:/)(?:(?<=[a-zA-Z0-9_):])(?<!\\\\[bfnrt])//|//(?!(?:[a-zA-Z0-9_-]+\\.)+[a-zA-Z]{2}))\\s*(?:SP-|FED|PRVCY|PROPIN|FOUO|NF|LES)`,
    "\\(LES\\)",                                  // Law Enforcement Sensitive (parenthetical mark)
    "CONTROLLED\\s+UNCLASSIFIED\\s+INFORMATION",
    "LAW\\s+ENFORCEMENT\\s+SENSITIVE",            // LES, spelled out
    // NOTE: bare "\\bLES\\b" was intentionally REMOVED — it false-positives on the
    // common name "Les" / French "les" (a safe over-withhold, but it visibly breaks
    // the agent) while MISSING the spelled-out marking. LES is now caught only as a
    // real control mark (//LES, (LES), or "Law Enforcement Sensitive").
  ].join("|"),
  "i",
);

/** White space as JavaScript means it (Postgres' follows the locale), or a break as JSON writes it. */
export const GAP_SQL = "(?:[\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]|\\\\[bfnrt]|\\\\u[0-9a-f]{4})";
/**
 * For Postgres (`~*`): true of any text detectMarkings would call marked, and of
 * some it wouldn't, so that many megabytes can be passed over where they lie and
 * only what this picks out is read and judged. Also true of text that stops
 * partway through a marking, which the next piece of a document may finish.
 *
 * No look-ahead or look-behind: those make Postgres some fifty times slower.
 * Nor a bare CONTROLLED or LAW, which ordinary text is full of.
 * markings.db.test.ts holds it to missing nothing, and to its speed.
 */
export const MARKING_GUARD_SQL = [
  "(?:^|[^a-zA-Z0-9_]|\\\\[bfnrt]|\\\\u[0-9a-f]{4})(?:CUI|FOUO|NOFORN)(?:[^a-zA-Z0-9_]|$)",
  `//${GAP_SQL}*(?:SP-|FED|PRVCY|PROPIN|FOUO|NF|LES|$)`,
  "[(]LES[)]",
  `CONTROLLED${GAP_SQL}*(?:${GAP_SQL}UNCLASSIFIED|$)`,
  `LAW${GAP_SQL}*(?:${GAP_SQL}ENFORCEMENT|$)`,
].join("|");

/** True if `value` (string, or any value stringified) contains a controlled marking. */
export function detectMarkings(value: unknown): boolean {
  let s: string;
  try {
    s = typeof value === "string" ? value : JSON.stringify(value ?? "");
  } catch {
    return true; // unserializable (circular/BigInt) ⇒ fail-closed: treat as marked.
  }
  // In JSON a line break is the two characters \n, so a banner on its own line
  // reads as "nCUI" and has no word boundary before it. So judge the text with
  // such escapes as the spaces they stand for, as well as as it is: a string may
  // hold a real backslash, and some callers pass JSON they made themselves.
  return MARKING_RE.test(s) || MARKING_RE.test(s.replace(/\\(?:[bfnrt]|u[0-9a-fA-F]{4})/g, " "));
}
