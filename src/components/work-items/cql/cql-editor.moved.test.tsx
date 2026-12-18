import { describe, it, expect } from "vitest";
import { keepOptions } from "./cql-editor";

// The editor reuses the options it fetched while the typed text still fits
// `validFor`. Results fetched at `A` hold no moved ticket, whose old id only the
// server can match, so once the text looks like a ticket id the server is asked
// again at each key (src/lib/projects/moved.ts).
describe("keepOptions", () => {
  it("keeps options for ordinary value text", () => {
    for (const t of ["", "A", "ACME", "da", "my team", '"Sprint 4"', "$var"]) expect(keepOptions(t)).toBe(true);
  });

  it("asks again once the text looks like a ticket id", () => {
    for (const t of ["ACME-", "ACME-4", "acme-45", "A1_B-9", "\"ACME-4", "'ACME-"]) expect(keepOptions(t)).toBe(false);
  });

  it("drops options for text the old pattern refused too", () => {
    for (const t of ["a(b", "x,y", "a=b"]) expect(keepOptions(t)).toBe(false);
  });
});
