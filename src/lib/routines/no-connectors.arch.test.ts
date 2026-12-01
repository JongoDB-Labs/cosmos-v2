// @vitest-environment node
//
// Cosmo routines call no AI model and can reach no outside connector.
//
// A routine runs with nobody watching, as its owner. v1 keeps it to rule-based
// checks over Cosmos's own data, so it must never be able to reach the agent
// loop, the tool executor, a connector (Microsoft 365, Nango, GitHub, Jira,
// Slack, Google), the model egress path, or an integration, however many hops
// away. That is a property of the IMPORT GRAPH, so this walks it, from every
// routine module and every routine route, the way
// src/lib/db/no-db-in-client-bundle.arch.test.ts walks the client bundle.
//
// Allowed by name, and why:
//   - src/lib/ai/policy/**: the org's agent policy, read to apply the admin's
//     project allowlist and tool denials. Pure checks plus one Prisma read.
//   - src/lib/ai/egress/types.ts: a type-and-error-class file with no imports
//     of its own (api-helpers.ts takes `isNoModelCredentialError` from it). The
//     rest of egress is banned.
//   - src/lib/notifications/create.ts is NOT descended into: it queues Teams
//     and Slack messages through their outboxes, which take only their own
//     mapped work-item types, never `cosmo.routine_*`. The walk stops there.
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { codeWithoutComments } from "../arch/code-without-comments";

const SRC = "src";
const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx"];
const abs = (p: string) => resolve(p);

const ALLOWED_AI = [abs("src/lib/ai/policy") + "/", abs("src/lib/ai/egress/types.ts")];
const STOP_AT = new Set([abs("src/lib/notifications/create.ts")]);
/** Packages that talk to a model or an outside service directly. */
const BANNED_PACKAGES = /^(@anthropic-ai\/|@modelcontextprotocol\/|@microsoft\/microsoft-graph|@nangohq\/|@octokit\/|@slack\/|googleapis$|jira)/;

function banned(file: string): boolean {
  if (ALLOWED_AI.some((a) => (a.endsWith("/") ? file.startsWith(a) : file === a))) return false;
  return file.startsWith(abs("src/lib/ai") + "/") || file.startsWith(abs("src/lib/integrations") + "/");
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** Runtime edges only: type-only imports are erased (see the client-bundle test). */
function importsOf(file: string): string[] {
  const text = codeWithoutComments(readFileSync(file, "utf8"));
  const out: string[] = [];
  for (const m of text.matchAll(/\bfrom\s*["']([^"']+)["']/g)) {
    const head = text.slice(0, m.index);
    const kw = head.search(/(?:^|\n)[ \t]*(?:import|export)\b(?![\s\S]*(?:^|\n)[ \t]*(?:import|export)\b)/);
    if (kw === -1) continue;
    if (!isTypeOnly(text.slice(kw, m.index!))) out.push(m[1]);
  }
  for (const m of text.matchAll(/\bimport\s*(?:\(\s*)?["']([^"']+)["']/g)) out.push(m[1]);
  return out;
}

function isTypeOnly(stmt: string): boolean {
  if (/^\s*(?:import|export)\s+type\b/.test(stmt)) return true;
  const braces = stmt.match(/\{([\s\S]*)\}/);
  if (!braces) return false;
  const beforeBrace = stmt.slice(0, stmt.indexOf("{")).replace(/^\s*(?:import|export)\s*/, "");
  if (/[A-Za-z_$*]/.test(beforeBrace)) return false;
  const specifiers = braces[1].split(",").map((x) => x.trim()).filter(Boolean);
  return specifiers.length > 0 && specifiers.every((x) => /^type\s/.test(x));
}

const isFile = (p: string) => existsSync(p) && statSync(p).isFile();

/** A path in our graph, a package name, or null for something we don't follow. */
function resolveSpecifier(spec: string, fromFile: string): { file: string } | { pkg: string } | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = join(dirname(fromFile), spec);
  else return { pkg: spec };
  for (const ext of ["", ...EXTENSIONS]) if (isFile(base + ext)) return { file: resolve(base + ext) };
  for (const ext of EXTENSIONS) if (isFile(join(base, "index" + ext))) return { file: resolve(join(base, "index" + ext)) };
  return null;
}

type Edges = (f: string) => { files: string[]; pkgs: string[] };

const graph = new Map<string, { files: string[]; pkgs: string[] }>();
const edgesOf: Edges = (file) => {
  const cached = graph.get(file);
  if (cached) return cached;
  const files: string[] = [];
  const pkgs: string[] = [];
  if (isFile(file)) {
    for (const s of importsOf(file)) {
      const r = resolveSpecifier(s, file);
      if (!r) continue;
      if ("file" in r) files.push(r.file);
      else pkgs.push(r.pkg);
    }
  }
  const out = { files, pkgs };
  graph.set(file, out);
  return out;
};

/** The shortest path from `entry` to a banned module or package, or null. */
function pathToBanned(entry: string, edges: Edges): string[] | null {
  const start = resolve(entry);
  const queue: string[][] = [[start]];
  const seen = new Set([start]);
  while (queue.length) {
    const path = queue.shift()!;
    const head = path[path.length - 1];
    if (banned(head)) return path;
    if (STOP_AT.has(head)) continue;
    const { files, pkgs } = edges(head);
    const pkg = pkgs.find((p) => BANNED_PACKAGES.test(p));
    if (pkg) return [...path, `package ${pkg}`];
    for (const next of files) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push([...path, next]);
    }
  }
  return null;
}

const rel = (p: string) => p.replace(resolve(".") + "/", "");

const ENTRIES = [
  ...walk("src/lib/routines"),
  ...walk("src/app/api/v1/orgs/[orgId]/routines"),
];

describe("Cosmo routines reach no model and no connector", () => {
  it("has entry points to check (not vacuous)", () => {
    expect(ENTRIES.some((f) => f.endsWith("run.server.ts"))).toBe(true);
    expect(ENTRIES.some((f) => f.includes("[routineId]/run/route.ts"))).toBe(true);
    expect(ENTRIES.length).toBeGreaterThan(10);
  });

  it("no routine module or route imports a path that ends in the agent loop, a connector, egress or an integration", () => {
    const offenders = ENTRIES.map((f) => ({ f, path: pathToBanned(f, edgesOf) }))
      .filter((o) => o.path !== null)
      .map((o) => `${rel(o.f)}\n      ${o.path!.map(rel).join("\n   -> ")}`);
    expect(offenders).toEqual([]);
  });

  it("detects a routine that reaches the agent loop, directly or through a hop", () => {
    // The control: replay a routine module importing the agent loop, and a
    // helper that imports a connector. A resolver that silently returned
    // nothing would otherwise read as a pass.
    const runFile = resolve("src/lib/routines/run.server.ts");
    const loop = resolve("src/lib/ai/agent-loop.ts");
    expect(existsSync(loop)).toBe(true);
    const direct: Edges = (f) => (f === runFile ? { files: [loop, ...edgesOf(f).files], pkgs: [] } : edgesOf(f));
    expect(pathToBanned(runFile, direct)?.map(rel)).toEqual(["src/lib/routines/run.server.ts", "src/lib/ai/agent-loop.ts"]);

    const queries = resolve("src/lib/routines/queries.ts");
    const connectors = resolve("src/lib/ai/connectors/index.ts");
    expect(existsSync(connectors)).toBe(true);
    const viaHop: Edges = (f) => (f === queries ? { files: [connectors], pkgs: [] } : edgesOf(f));
    const found = pathToBanned(runFile, viaHop);
    expect(found?.map(rel)).toContain("src/lib/ai/connectors/index.ts");
  });

  it("flags a model SDK package, and allows only the egress types file", () => {
    const runFile = resolve("src/lib/routines/run.server.ts");
    const sdk: Edges = (f) => (f === runFile ? { files: [], pkgs: ["@anthropic-ai/sdk"] } : edgesOf(f));
    expect(pathToBanned(runFile, sdk)?.at(-1)).toBe("package @anthropic-ai/sdk");
    expect(banned(resolve("src/lib/ai/egress/types.ts"))).toBe(false);
    expect(banned(resolve("src/lib/ai/egress/index.ts"))).toBe(true);
    expect(banned(resolve("src/lib/ai/policy/enforce.ts"))).toBe(false);
    expect(banned(resolve("src/lib/integrations/slack/outbox.server.ts"))).toBe(true);
  });
});
