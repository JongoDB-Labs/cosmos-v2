import { describe, it, expect, vi } from "vitest";
import { bucketCount, rateLimit } from "../bucket";

describe("rateLimit", () => {
  it("allows requests up to the bucket capacity", () => {
    const key = `cap-test-${Math.random()}`;
    const opts = { capacity: 3, refillPerSecond: 0 };
    expect(rateLimit(key, opts).allowed).toBe(true);
    expect(rateLimit(key, opts).allowed).toBe(true);
    expect(rateLimit(key, opts).allowed).toBe(true);
    expect(rateLimit(key, opts).allowed).toBe(false);
  });

  it("isolates buckets per key", () => {
    const a = `iso-a-${Math.random()}`;
    const b = `iso-b-${Math.random()}`;
    const opts = { capacity: 1, refillPerSecond: 0 };
    expect(rateLimit(a, opts).allowed).toBe(true);
    expect(rateLimit(b, opts).allowed).toBe(true);
    expect(rateLimit(a, opts).allowed).toBe(false);
    expect(rateLimit(b, opts).allowed).toBe(false);
  });

  it("returns retryAfter when denied", () => {
    const key = `ra-test-${Math.random()}`;
    const opts = { capacity: 1, refillPerSecond: 0.1 };
    rateLimit(key, opts);
    const res = rateLimit(key, opts);
    expect(res.allowed).toBe(false);
    if (!res.allowed) {
      expect(res.retryAfter).toBeGreaterThanOrEqual(1);
    }
  });
});

it("forgets idle keys once they would have refilled, and not before", () => {
  vi.useFakeTimers();
  try {
    const opts = { capacity: 10, refillPerSecond: 1 / 60 };
    const held = `held-${Math.random()}`;
    for (let i = 0; i < 100; i++) rateLimit(`idle-${i}-${Math.random()}`, opts);
    for (let i = 0; i < 10; i++) rateLimit(held, opts);
    const before = bucketCount();
    vi.advanceTimersByTime(6 * 60_000);
    // Six tokens are back, not ten: this one was remembered.
    expect(Array.from({ length: 7 }, () => rateLimit(held, opts).allowed)).toEqual([true, true, true, true, true, true, false]);
    expect(bucketCount()).toBeLessThanOrEqual(before - 100);
  } finally {
    vi.useRealTimers();
  }
});
