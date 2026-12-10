import { createHash } from "node:crypto";
import type { BatchCheck } from "./validate";

/**
 * The hash of what a person reviewed: the revision, the exact values every
 * row will be written with (starting status included), and every warning as
 * sorted (tempId, field, code, detail). Computed by the server on each read
 * and save, and again inside the commit: if anything the person saw has
 * changed since (a new warning, a sprint's dates behind one, a different
 * starting status), the hashes differ and they review again.
 */
export function reviewHash(revision: number, check: BatchCheck): string {
  const warnings = check.findings
    .filter((f) => f.level === "warning")
    .map((f) => [f.tempId ?? "", f.field, f.code, f.detail ?? ""])
    .sort((a, b) => a.join("\u0000").localeCompare(b.join("\u0000")));
  const body = JSON.stringify({ v: 1, revision, plan: check.plan, warnings });
  return createHash("sha256").update(body).digest("hex");
}
