// @vitest-environment node
//
// Shape guard for the Nango read allowlist: every entry stays narrow and
// unambiguous, so a later provider entry cannot widen reads by accident.
import { describe, it, expect } from "vitest";
import {
  NANGO_READ_ALLOWLIST,
  checkReadParams,
  isStrictReadEndpoint,
  matchRule,
  rulesFor,
  type ParamSpec,
  type ReadRule,
  type Seg,
} from "./nango-read-allowlist";

const LITERAL = /^[A-Za-z0-9._~-]+$/;

/** A concrete sample segment that `seg` matches (for overlap checks). */
function samples(seg: Seg): string[] {
  if (typeof seg === "string") return [seg];
  if ("id" in seg) return seg.id === "numeric" ? ["123"] : ["abc", "123"];
  return [...seg.oneOf];
}

function samplePaths(rule: ReadRule): string[] {
  let out = [""];
  for (const seg of rule.path) out = out.flatMap((p) => samples(seg).map((s) => `${p}/${s}`));
  return out;
}

function bounded(spec: ParamSpec): boolean {
  switch (spec.kind) {
    case "int":
      return Number.isInteger(spec.min) && Number.isInteger(spec.max) && spec.min <= spec.max;
    case "bool":
      return true;
    case "token":
    case "cursor":
      return spec.max > 0 && spec.max <= 256;
    case "tokenList":
      return spec.maxItems > 0 && spec.maxItems <= 100 && spec.itemMax > 0 && spec.itemMax <= 256;
    default:
      return false;
  }
}

describe("NANGO_READ_ALLOWLIST shape", () => {
  const providers = Object.keys(NANGO_READ_ALLOWLIST);

  it("starts with HubSpot only", () => {
    expect(providers).toEqual(["hubspot"]);
  });

  it("every literal segment is plain, every oneOf member too, and no rule is empty", () => {
    for (const p of providers) {
      for (const rule of NANGO_READ_ALLOWLIST[p]) {
        expect(rule.path.length, p).toBeGreaterThan(0);
        for (const seg of rule.path) {
          if (typeof seg === "string") expect(seg, p).toMatch(LITERAL);
          else if ("oneOf" in seg) for (const m of seg.oneOf) expect(m, p).toMatch(LITERAL);
          else expect(["numeric", "slug"]).toContain(seg.id);
        }
      }
    }
  });

  it("every param is size-bounded and never names an HTTP method", () => {
    for (const p of providers) {
      for (const rule of NANGO_READ_ALLOWLIST[p]) {
        for (const [name, spec] of Object.entries(rule.params ?? {})) {
          expect(bounded(spec), `${p} ${name}`).toBe(true);
          expect(name).not.toMatch(/method/i);
        }
      }
    }
  });

  it("no two rules of one provider match the same path", () => {
    for (const p of providers) {
      const rules = NANGO_READ_ALLOWLIST[p];
      rules.forEach((rule, i) => {
        for (const path of samplePaths(rule)) {
          const hits = rules.filter((r) => matchRule([r], path) !== undefined);
          expect(hits.length, `${p} ${path}`).toBe(1);
          expect(rules.indexOf(hits[0])).toBe(i);
        }
      });
    }
  });

  it("prototype keys are never providers, even on a plain-object list", () => {
    const plain: Record<string, readonly ReadRule[]> = { hubspot: [] };
    for (const k of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(rulesFor(NANGO_READ_ALLOWLIST, k), k).toBeUndefined();
      expect(rulesFor(plain, k), k).toBeUndefined();
    }
  });
});

describe("isStrictReadEndpoint", () => {
  it("accepts plain segment paths", () => {
    for (const e of ["/crm/v3/owners", "/a", "/a.b/c_d/e~f/g-h"]) expect(isStrictReadEndpoint(e), e).toBe(true);
  });
  it("refuses query strings, encodings, odd characters, dot segments and empty segments", () => {
    for (const e of ["", "/", "crm", "/a/", "//a", "/a//b", "/a?b", "/a#b", "/a;b", "/a%41", "/a+b", "/a b", "/./a", "/a/..", "/a/.", "/a\\b", "/a@b", "/a:b"]) {
      expect(isStrictReadEndpoint(e), e).toBe(false);
    }
  });
});

describe("checkReadParams", () => {
  it("prototype names are unknown params, even when a rule's params is a plain object", () => {
    const rule: ReadRule = { path: ["x"], params: { limit: { kind: "int", min: 1, max: 10 } } };
    for (const k of ["constructor", "toString", "hasOwnProperty", "valueOf"]) {
      expect(checkReadParams(rule, { [k]: 1 }), k).toEqual({ ok: false, reason: "unknown" });
    }
  });
});
