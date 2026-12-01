import { describe, it, expect } from "vitest";
import { byCreated, findDuplicatePairs, sameFamily, type DupItem } from "./duplicates";
import { pairKey } from "./types";

let n = 0;
const item = (title: string, over: Partial<DupItem> = {}): DupItem => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  projectId: "p1",
  title,
  createdAt: new Date(Date.UTC(2026, 10, 1, 0, 0, n)),
  parentId: null,
  ...over,
});

describe("findDuplicatePairs", () => {
  it("flags near-identical titles in the same project, with a score", () => {
    const old = item("Login page crashes on Safari");
    const fresh = item("Login page crashes in Safari");
    const r = findDuplicatePairs([fresh], [old]);
    expect(r.pairs).toEqual([{ a: fresh.id, b: old.id, score: 1 }]);
    expect(r).toMatchObject({ checked: 1, truncated: false });
  });

  it("needs at least two shared words, so one-word titles never match", () => {
    const r = findDuplicatePairs([item("Logout")], [item("Logout")]);
    expect(r.pairs).toEqual([]);
  });

  it("needs the overlap to reach the threshold", () => {
    // 2 shared of min(5, 5) words = 0.4 < 0.6
    const r = findDuplicatePairs([item("export invoices pdf monthly finance")], [item("export invoices csv weekly sales")]);
    expect(r.pairs).toEqual([]);
    // 3 of 5 = 0.6: flagged
    const r2 = findDuplicatePairs([item("export invoices pdf monthly finance")], [item("export invoices pdf weekly sales")]);
    expect(r2.pairs).toHaveLength(1);
  });

  it("only within the same project", () => {
    const r = findDuplicatePairs([item("Login page crashes on Safari", { projectId: "p1" })], [item("Login page crashes on Safari", { projectId: "p2" })]);
    expect(r.pairs).toEqual([]);
  });

  it("never pairs an item with its parent, child or sibling", () => {
    const parent = item("Checkout flow broken for guests");
    const child = item("Checkout flow broken for guests", { parentId: parent.id });
    const sibling = item("Checkout flow broken for guests", { parentId: parent.id });
    expect(findDuplicatePairs([child], [parent, sibling]).pairs).toEqual([]);
    expect(findDuplicatePairs([parent], [child]).pairs).toEqual([]);
    expect(sameFamily(child, sibling)).toBe(true);
    expect(sameFamily(item("a"), item("b"))).toBe(false);
  });

  it("skips dismissed pairs and never pairs an item with itself", () => {
    const a = item("Search results empty after filter");
    const b = item("Search results empty after filter");
    expect(findDuplicatePairs([a], [a]).pairs).toEqual([]);
    expect(findDuplicatePairs([a], [b], { dismissed: new Set([pairKey(b.id, a.id)]) }).pairs).toEqual([]);
  });

  it("counts a pair of two new items once", () => {
    const a = item("Dark mode toggle does nothing");
    const b = item("Dark mode toggle does nothing");
    expect(findDuplicatePairs([a, b], []).pairs).toHaveLength(1);
  });

  it("keeps the top pairs by score and says it was cut short", () => {
    const base = item("alpha beta gamma delta");
    const others = Array.from({ length: 5 }, () => item("alpha beta gamma delta"));
    const weaker = item("alpha beta gamma epsilon zeta");
    const r = findDuplicatePairs([base], [...others, weaker], { maxPairs: 3 });
    expect(r.pairs).toHaveLength(3);
    expect(r.pairs.every((p) => p.score === 1)).toBe(true);
    expect(r.truncated).toBe(true);
  });

  it("stops at the deadline and reports how far it got", () => {
    let t = 0;
    const clock = () => (t += 10);
    const news = [item("one two three"), item("four five six"), item("seven eight nine")];
    const r = findDuplicatePairs(news, [], { deadline: 25, clock });
    expect(r.checked).toBe(2);
    expect(r.truncated).toBe(true);
  });

  it("orders by (created, id)", () => {
    const at = new Date("2026-11-01T00:00:00Z");
    const x = { id: "b", createdAt: at };
    const y = { id: "a", createdAt: at };
    expect([x, y].sort(byCreated).map((i) => i.id)).toEqual(["a", "b"]);
  });

  it("handles the caps (500 new x 5,000 candidates) well inside the budget", () => {
    const words = ["api", "login", "export", "report", "billing", "search", "upload", "sync", "mobile", "email", "invoice", "timer", "board", "sprint", "label"];
    const pick = (i: number, k: number) => words[(i * 7 + k * 3) % words.length];
    const cands = Array.from({ length: 5_000 }, (_, i) => item(`${pick(i, 1)} ${pick(i, 2)} ${pick(i, 3)} issue ${i}`));
    const news = Array.from({ length: 500 }, (_, i) => item(`${pick(i, 1)} ${pick(i, 2)} ${pick(i, 3)} issue new${i}`));
    const start = Date.now();
    // No pair cap here: every item is scored, which is the slow case.
    const r = findDuplicatePairs(news, cands, { deadline: start + 28_000, maxPairs: Number.MAX_SAFE_INTEGER });
    expect(Date.now() - start).toBeLessThan(28_000);
    expect(r.checked).toBe(500);
  });

  it("at the pair cap, stops before an item whose pairs won't fit: no checked item loses a pair", () => {
    const c1 = item("north gate sensor offline");
    const c2 = item("south pump pressure alarm");
    const c3a = item("west tank level drifting");
    const c3b = item("west tank level drifting");
    const n1 = item("north gate sensor offline");
    const n2 = item("south pump pressure alarm");
    const n3 = item("west tank level drifting"); // two pairs: one more place than is left
    const n4 = item("east valve torque fault");
    const r = findDuplicatePairs([n1, n2, n3, n4], [c1, c2, c3a, c3b], { maxPairs: 3 });
    expect(r.checked).toBe(2);
    expect(r.truncated).toBe(true);
    expect(new Set(r.pairs.map((p) => pairKey(p.a, p.b)))).toEqual(new Set([pairKey(n1.id, c1.id), pairKey(n2.id, c2.id)]));
    // The next run starts at n3 and finds both its pairs.
    const next = findDuplicatePairs([n3, n4], [c1, c2, c3a, c3b], { maxPairs: 3 });
    expect(next).toMatchObject({ checked: 2, truncated: false });
    expect(next.pairs).toHaveLength(2);
  });
});
