import { describe, expect, it } from "vitest";
import { batchCorrelationId, isBatchCorrelation } from "./batch-marker";

describe("batch marker", () => {
  const v4 = "3f2a9c1e-7b4d-4e8a-9c2f-1a2b3c4d5e6f";

  it("is the batch id with its version digit set to 8, and is still a UUID", () => {
    const m = batchCorrelationId(v4);
    expect(m).toBe("3f2a9c1e-7b4d-8e8a-9c2f-1a2b3c4d5e6f");
    expect(m).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("gives the same marker for the same batch, whatever the case", () => {
    expect(batchCorrelationId(v4.toUpperCase())).toBe(batchCorrelationId(v4));
  });

  it("tells a marker from every other correlation id", () => {
    expect(isBatchCorrelation(batchCorrelationId(v4))).toBe(true);
    expect(isBatchCorrelation(v4)).toBe(false);
    expect(isBatchCorrelation(crypto.randomUUID())).toBe(false);
    // A digit 8 elsewhere does not count.
    expect(isBatchCorrelation("88888888-8888-4888-8888-888888888888")).toBe(false);
  });

  it("refuses what is not a UUID", () => {
    expect(() => batchCorrelationId("not-a-uuid")).toThrow();
  });
});
