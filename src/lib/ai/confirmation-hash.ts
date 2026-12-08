import crypto from "node:crypto";

/**
 * The hashes a confirmation row binds (its arguments, its resolved targets,
 * what the preview bound). Pure, so a test can seed a row without the server.
 */

/** JSON with object keys sorted, so equal values hash equal however they were ordered. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

export const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

/** The hash a row stores for a value: arguments, the sorted target ids, or what the preview bound (null when nothing). */
export const confirmationHash = (v: unknown) => sha256(canonical(v));
