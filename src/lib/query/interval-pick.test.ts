// USMCPO-64 (F1): which interval a board's resolved filter picks, and
// `currentSprint()` sent as the board's own ACTIVE ids.
import { describe, expect, it } from "vitest";
import type { CqlNode, CqlValue } from "@/lib/query/ast";
import { FetchError } from "@/lib/query/json-fetcher";
import {
  activeIntervalIds,
  holdsCurrentSprint,
  intervalPick,
  intervalsRetry,
  withCurrentSprint,
  type IntervalLike,
} from "./interval-pick";

const iv = (id: string, status = "ACTIVE", intervalKind = "SPRINT"): IntervalLike => ({ id, status, intervalKind });
const X = iv("X");
const Y = iv("Y", "COMPLETED");
const P = iv("P", "ACTIVE", "PROGRAM_INCREMENT");
const LOADED = [P, X, Y];

const r = (id: string): CqlValue => ({ t: "ref", entity: "interval", id });
const sys = (id: string) => ({ kind: "sys" as const, id: id as never });
const eq = (field: string, value: CqlValue): CqlNode => ({ op: "cmp", field: sys(field), cmp: "eq", value });
const neq = (field: string, value: CqlValue): CqlNode => ({ op: "cmp", field: sys(field), cmp: "neq", value });
const inn = (field: string, values: CqlValue[], extra: { negate?: boolean; all?: boolean } = {}): CqlNode => ({
  op: "in",
  field: sys(field),
  values,
  ...extra,
});
const and = (...args: CqlNode[]): CqlNode => ({ op: "and", args });
const or = (...args: CqlNode[]): CqlNode => ({ op: "or", args });
const not = (arg: CqlNode): CqlNode => ({ op: "not", arg });
const prio = eq("priority", { t: "str", v: "HIGH" });
const project = eq("project", { t: "ref", entity: "project", id: "proj" });
const fn = (name: string, args: CqlValue[] = []): CqlValue => ({ t: "fn", name: name as never, args });
const cs = fn("currentSprint");
const kind = (v: string) => eq("intervalKind", { t: "str", v });

const pick = (where: CqlNode | null, kept: { intervalId: string | null }[] = []) => intervalPick(where, LOADED, kept);
const PICK_X = { kind: "pick", id: "X" };
const FILTER = { kind: "filter" };
const NONE = { kind: "none" };

describe("intervalPick", () => {
  it("names no interval: none", () => {
    expect(pick(null)).toEqual(NONE);
    expect(pick(prio)).toEqual(NONE);
  });

  it("one AND-ed sprint = X: pick X", () => {
    expect(pick(eq("sprint", r("X")))).toEqual(PICK_X);
    expect(pick(inn("sprint", [r("X")]))).toEqual(PICK_X);
    expect(pick(and(prio, eq("sprint", r("X"))))).toEqual(PICK_X);
    expect(pick(and(eq("sprint", r("X")), eq("sprint", r("X"))))).toEqual(PICK_X);
  });

  it("descends nested ANDs (the helper must not depend on the server flattening them)", () => {
    const u = eq("assignee", { t: "ref", entity: "user", id: "u" });
    const bug = eq("type", { t: "str", v: "bug" });
    expect(pick(and(and(prio, eq("sprint", r("X"))), and(u, bug)))).toEqual(PICK_X);
    expect(pick(and(and(eq("sprint", r("X")), prio), eq("sprint", r("X"))))).toEqual(PICK_X);
  });

  it("drops another project's ref, unless a kept row carries it", () => {
    expect(pick(inn("sprint", [r("X"), r("foreignY")]), [{ intervalId: "X" }])).toEqual(PICK_X);
    // A legacy cross-project row the filter kept: narrowing to X would remove it.
    expect(pick(inn("sprint", [r("X"), r("foreignY")]), [{ intervalId: "foreignY" }])).toEqual(FILTER);
    expect(pick(inn("sprint", [r("foreignY")]))).toEqual(FILTER);
    expect(pick(inn("sprint", [r("X"), r("Y")]))).toEqual(FILTER);
  });

  it("counts distinct ids: IN (X, X) is a pick", () => {
    expect(pick(inn("sprint", [r("X"), r("X")]))).toEqual(PICK_X);
  });

  it("any intervalKind clause is filter", () => {
    expect(pick(kind("SPRINT"))).toEqual(FILTER);
    expect(pick(inn("intervalKind", [{ t: "str", v: "PHASE" }]))).toEqual(FILTER);
    expect(pick(and(prio, kind("PROGRAM_INCREMENT")))).toEqual(FILTER);
    expect(pick(and(eq("sprint", r("X")), kind("SPRINT")))).toEqual(FILTER);
  });

  it("ignores the project leaf UBQ adds", () => {
    expect(pick(and(and(eq("sprint", r("X")), prio), project))).toEqual(PICK_X);
    expect(pick(and(prio, project))).toEqual(NONE);
  });

  it("a function left in the reply is filter", () => {
    expect(pick(inn("sprint", [cs]))).toEqual(FILTER);
    expect(pick(inn("sprint", [fn("openSprints")]))).toEqual(FILTER);
  });

  it("no descent through OR or NOT", () => {
    expect(pick(and(or(eq("sprint", r("X")), prio), project))).toEqual(FILTER);
    expect(pick(and(not(eq("sprint", r("X"))), project))).toEqual(FILTER);
  });

  it.each<[string, CqlNode]>([
    ["pi = P", eq("pi", r("P"))],
    ["pi = X (any pi leaf, even on a non-PI ref)", eq("pi", r("X"))],
    ["pi IN (X) AND sprint = X", and(inn("pi", [r("X")]), eq("sprint", r("X")))],
    ["sprint = P (a PI)", eq("sprint", r("P"))],
    ["sprint = Z (not loaded)", eq("sprint", r("Z"))],
    ["sprint = X OR priority = HIGH", or(eq("sprint", r("X")), prio)],
    ["NOT sprint = X", not(eq("sprint", r("X")))],
    ["sprint != X", neq("sprint", r("X"))],
    ["sprint IS EMPTY", { op: "empty", field: sys("sprint") }],
    ["sprint WAS X", { op: "was", field: sys("sprint"), values: [r("X")] }],
    ["sprint IN (X, Y)", inn("sprint", [r("X"), r("Y")])],
    ["sprint IN openSprints()", inn("sprint", [fn("openSprints")])],
    ['sprint = "Sprint 10" (str)', eq("sprint", { t: "str", v: "Sprint 10" })],
    ["sprint = X AND sprint = Y", and(eq("sprint", r("X")), eq("sprint", r("Y")))],
    ["(sprint = X AND a) OR b", or(and(eq("sprint", r("X")), prio), project)],
    ["sprint NOT IN (X)", inn("sprint", [r("X")], { negate: true })],
  ])("%s → filter", (_name, where) => {
    expect(pick(where)).toEqual(FILTER);
  });
});

describe("activeIntervalIds", () => {
  it("every ACTIVE interval, PIs included, sorted; COMPLETED and PLANNED left out", () => {
    expect(activeIntervalIds([iv("s2"), iv("pi"), iv("pi2", "ACTIVE", "PROGRAM_INCREMENT"), iv("s0", "COMPLETED"), iv("s3", "PLANNED")])).toEqual(
      ["pi", "pi2", "s2"],
    );
  });
});

// The server's rule (resolve.server.ts:553-554): `currentSprint()` is every
// ACTIVE interval of the context project, of any kind, PIs included.
// `withCurrentSprint` must send exactly that set as refs.
describe("withCurrentSprint", () => {
  const sendAndPick = (where: CqlNode, ids: string[]) => pick(withCurrentSprint(where, ids));

  it("[X]: IN and = become IN (X), a pick; != becomes NOT IN (X), filter", () => {
    expect(withCurrentSprint(inn("sprint", [cs]), ["X"])).toEqual(inn("sprint", [r("X")]));
    expect(sendAndPick(inn("sprint", [cs]), ["X"])).toEqual(PICK_X);
    expect(withCurrentSprint(eq("sprint", cs), ["X"])).toEqual(inn("sprint", [r("X")]));
    expect(sendAndPick(eq("sprint", cs), ["X"])).toEqual(PICK_X);
    expect(withCurrentSprint(neq("sprint", cs), ["X"])).toEqual(inn("sprint", [r("X")], { negate: true }));
    expect(sendAndPick(neq("sprint", cs), ["X"])).toEqual(FILTER);
  });

  it("a sprint inside an ACTIVE PI gives two ids: filter; a PI alone: filter", () => {
    expect(withCurrentSprint(inn("sprint", [cs]), ["P", "X"])).toEqual(inn("sprint", [r("P"), r("X")]));
    expect(sendAndPick(inn("sprint", [cs]), ["P", "X"])).toEqual(FILTER);
    expect(sendAndPick(inn("sprint", [cs]), ["P"])).toEqual(FILTER);
  });

  it("returns the same object when nothing changes", () => {
    const q = and(inn("sprint", [cs]), prio);
    expect(withCurrentSprint(q, [])).toBe(q);
    const plain = and(eq("sprint", r("X")), or(prio, not(project)));
    expect(withCurrentSprint(plain, ["X"])).toBe(plain);
    expect(withCurrentSprint(null, ["X"])).toBeNull();
  });

  it("IN (currentSprint(), X) with [X] is IN (X, X): a pick", () => {
    const sent = withCurrentSprint(inn("sprint", [cs, r("X")]), ["X"]);
    expect(sent).toEqual(inn("sprint", [r("X"), r("X")]));
    expect(pick(sent)).toEqual(PICK_X);
    expect(sendAndPick(and(inn("sprint", [cs]), eq("sprint", r("X"))), ["X"])).toEqual(PICK_X);
    expect(sendAndPick(and(inn("sprint", [cs]), eq("sprint", r("X"))), ["Y"])).toEqual(FILTER);
  });

  it("leaves other functions alone", () => {
    const q = inn("sprint", [fn("openSprints")]);
    expect(withCurrentSprint(q, ["X"])).toBe(q);
  });

  it("does not replace a call with arguments (only the server checks the count)", () => {
    const q = inn("sprint", [fn("currentSprint", [{ t: "num", v: 1 }])]);
    expect(withCurrentSprint(q, ["X"])).toBe(q);
  });

  it("never passes the 200-value IN cap", () => {
    const names: CqlValue[] = Array.from({ length: 199 }, (_, i) => ({ t: "str", v: `S${i}` }));
    const q = inn("sprint", [...names, cs]);
    expect(withCurrentSprint(q, ["P", "X"])).toBe(q);
    const sent = withCurrentSprint(q, ["X"]);
    expect(sent).not.toBe(q);
    expect((sent as { values: CqlValue[] }).values).toHaveLength(200);
  });

  it("replaces at every depth, under and, or, not", () => {
    const q = and(or(prio, not(inn("sprint", [cs]))), eq("sprint", cs));
    expect(withCurrentSprint(q, ["X"])).toEqual(
      and(or(prio, not(inn("sprint", [r("X")]))), inn("sprint", [r("X")])),
    );
    expect(holdsCurrentSprint(q)).toBe(true);
    expect(holdsCurrentSprint(withCurrentSprint(q, ["X"]))).toBe(false);
  });
});

describe("intervalsRetry", () => {
  it("never retries a 403; anything else once", () => {
    expect(intervalsRetry(0, new FetchError(403, null, "no"))).toBe(false);
    expect(intervalsRetry(0, new FetchError(500, null, "x"))).toBe(true);
    expect(intervalsRetry(1, new FetchError(500, null, "x"))).toBe(false);
    expect(intervalsRetry(0, new TypeError("network"))).toBe(true);
  });
});
