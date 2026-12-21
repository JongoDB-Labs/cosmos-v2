// @vitest-environment node
//
// A redirect target built from a page's URL params encodes them.
//
// A param is whatever the visitor's address held. Put unencoded at the front of
// a path, one that held a slash could change which host the redirect goes to.
// Next 16.4 hands a page its params still percent-encoded, so that does not
// happen today, but its docs don't promise it, and its source hands a route
// handler (route.ts) the decoded value. So every target encodes, and nothing
// depends on what Next does.
//
// Read from the syntax, following the value: the target is often built in a
// `base` variable, or inside a call, some lines before the redirect. Where it
// can't tell (a helper from another file given a param), it fails, and the
// helper is named in SAFE_CALLS once someone has read it.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/** Calls whose result is safe in a target, whatever param they were given. Each with its reason. */
const SAFE_CALLS = new Map([
  ["encodeURIComponent", "the fix itself"],
  ["ssoReturnTo", "encodes the slug, and checks the rest with safeReturnTo"],
  ["oidc.buildAuthorizationUrl", "the identity provider's address; ours is only a query parameter in it"],
  ["slotBoard", "finds a board; the param only selects it"],
  ["portfolioHref", "encodes the slug, and builds the query with URLSearchParams (portfolio/program-views.tsx)"],
]);
/** What the database returns is not what the address held. */
const isDatabaseCall = (callee: string) => /^(prisma|tx|db)\./.test(callee);
const REDIRECTS = new Set(["redirect", "permanentRedirect"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    // A composed plugin's own code is not core's to police.
    if (e.isDirectory()) { if (p !== "src/plugins") walk(p, out); }
    else if (/\.tsx?$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name) && !p.includes("__tests__")) out.push(p);
  }
  return out;
}

/** The names of the pages' dynamic segments: orgSlug, projectKey, boardId, ... */
function segmentNames(dir = "src/app/(dashboard)", out = new Set<string>()): Set<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const m = /^\[+(?:\.\.\.)?(\w+)\]+$/.exec(e.name);
    if (m) out.add(m[1]);
    segmentNames(join(dir, e.name), out);
  }
  return out;
}
const SEGMENTS = segmentNames();

/**
 * What an expression holds, worst first. `built`: text made from a param. `raw`:
 * a param as it came. `answer`: what an awaited helper said about a param, so
 * unsafe as text, but a field of it is taken to be a row's. `params`: the object.
 */
const KINDS = ["built", "raw", "answer", "params"] as const;
type Kind = (typeof KINDS)[number] | null;
const worst = (kinds: Kind[]): Kind => KINDS.find((k) => kinds.includes(k)) ?? null;
const built = (kinds: Kind[]): Kind => (worst(kinds) ? "built" : null);
const fieldOf = (k: Kind): Kind => (k === "params" ? "raw" : k === "answer" ? null : k);

type Fn = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;
const isFn = (n: ts.Node): n is Fn => ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n);
const visitAll = (n: ts.Node, f: (n: ts.Node) => void) => { f(n); ts.forEachChild(n, (c) => visitAll(c, f)); };

/** Each redirect in `source` whose target holds an unencoded param, as `line: call`. Every redirect goes in `seen`. */
function unencoded(source: string, seen: string[] = []): string[] {
  const name = "file.tsx";
  const sf = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost({}),
    getSourceFile: (f) => (f === name ? sf : undefined),
  };
  const checker = ts.createProgram([name], { noLib: true, noResolve: true, jsx: ts.JsxEmit.Preserve }, host).getTypeChecker();
  const text = (n: ts.Node) => n.getText(sf);

  // `let to; to = ...` gives a variable more values than its initialiser.
  const assigned = new Map<ts.Symbol, ts.Expression[]>();
  visitAll(sf, (n) => {
    if (!ts.isBinaryExpression(n) || ![ts.SyntaxKind.EqualsToken, ts.SyntaxKind.PlusEqualsToken].includes(n.operatorToken.kind)) return;
    // `url.pathname = ...` changes url.
    const to = ts.isPropertyAccessExpression(n.left) && ["pathname", "href"].includes(n.left.name.text) ? n.left.expression : n.left;
    const s = ts.isIdentifier(to) ? checker.getSymbolAtLocation(to) : undefined;
    if (s) assigned.set(s, [...(assigned.get(s) ?? []), n.right]);
  });
  const lookUp = (id: ts.Identifier) => {
    const s = ts.isShorthandPropertyAssignment(id.parent) ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id);
    return { decl: s?.declarations?.[0], more: (s && assigned.get(s)) ?? [] };
  };
  const unwrap = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)
      ? unwrap(e.expression)
      : e;
  /** Answers null for something defined in terms of itself. */
  const busy = new Set<ts.Node>();
  const once = (n: ts.Node, f: () => Kind): Kind => {
    if (busy.has(n)) return null;
    busy.add(n);
    try { return f(); } finally { busy.delete(n); }
  };
  /** The function in this file that a name stands for. */
  const localFn = (e: ts.Node): Fn | undefined => {
    const decl = ts.isIdentifier(e) ? lookUp(e).decl : undefined;
    const f = decl && ts.isVariableDeclaration(decl) ? decl.initializer && unwrap(decl.initializer) : decl;
    return f && isFn(f) ? f : undefined;
  };

  /** What this file passes for a parameter of one of its own functions, or for one field of it. */
  const passed = (param: ts.ParameterDeclaration, key?: string): Kind => once(param, () => {
    const out: Kind[] = [];
    visitAll(sf, (n) => {
      if (ts.isCallExpression(n) && localFn(n.expression) === param.parent) {
        const arg = n.arguments[param.parent.parameters.indexOf(param)];
        if (arg) out.push(key === undefined ? kindOf(arg) : fieldIn(arg, key));
      }
      if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && localFn(n.tagName) === param.parent) {
        for (const a of n.attributes.properties) {
          if (ts.isJsxAttribute(a) && text(a.name) === key && a.initializer && ts.isJsxExpression(a.initializer) && a.initializer.expression) out.push(kindOf(a.initializer.expression));
        }
      }
    });
    return worst(out);
  });
  /** `of.key` */
  const fieldIn = (of: ts.Expression, key: string): Kind => {
    if (key === "params") return "params";
    const e = unwrap(of);
    if (ts.isObjectLiteralExpression(e)) {
      const p = e.properties.find((q) => q.name && text(q.name) === key);
      if (p) return propertyKind(p);
    }
    const decl = ts.isIdentifier(e) ? lookUp(e).decl : undefined;
    // `props.orgSlug`, where props is the function's own parameter.
    if (decl && ts.isParameter(decl) && text(e) !== "params") return SEGMENTS.has(key) ? "raw" : passed(decl, key);
    return fieldOf(kindOf(of));
  };
  const propertyKind = (p: ts.ObjectLiteralElementLike): Kind =>
    ts.isPropertyAssignment(p) ? kindOf(p.initializer) : ts.isShorthandPropertyAssignment(p) ? kindOf(p.name) : null;

  const declKind = (d: ts.Declaration): Kind => {
    if (isFn(d)) return worst(returns(d));
    if (ts.isVariableDeclaration(d)) return d.initializer ? kindOf(d.initializer) : null;
    // A parameter named like a segment is taken to hold one: its caller may be in another file.
    if (ts.isParameter(d)) return text(d.name) === "params" ? "params" : SEGMENTS.has(text(d.name)) ? "raw" : passed(d);
    if (!ts.isBindingElement(d)) return null;
    const key = text(d.propertyName ?? d.name);
    const owner = d.parent.parent;
    let root: ts.Node = owner;
    while (ts.isBindingElement(root)) root = root.parent.parent;
    if (key === "params") return "params";
    if (ts.isParameter(root) && SEGMENTS.has(key)) return "raw";
    if (ts.isParameter(owner)) return passed(owner, key);
    // `const [p, q] = await Promise.all([params, searchParams])`: p is the first one's answer.
    if (ts.isArrayBindingPattern(d.parent) && ts.isVariableDeclaration(owner) && owner.initializer) {
      const all = unwrap(owner.initializer);
      const list = ts.isCallExpression(all) && text(all.expression) === "Promise.all" ? all.arguments[0] : undefined;
      if (list && ts.isArrayLiteralExpression(list)) {
        const item = list.elements[d.parent.elements.indexOf(d)];
        return item ? kindOf(item, true) : null;
      }
    }
    return fieldOf(declKind(owner));
  };

  const callKind = (e: ts.CallExpression, awaited: boolean): Kind => {
    const callee = text(e.expression);
    if (SAFE_CALLS.has(callee) || isDatabaseCall(callee)) return null;
    if (e.arguments.some((a) => SAFE_CALLS.has(text(a)))) return null; // .map(encodeURIComponent)
    const given = e.arguments.map((a) => ({ kind: kindOf(a), awaited: isAwaited(a) }));
    if (given.some((a) => a.kind === "built" || (a.kind === "answer" && a.awaited))) return "built";
    // The function's own answer, or `orgSlug.toLowerCase()`.
    const own = kindOf(e.expression);
    if (own || localFn(e.expression)) return own;
    // A helper from another file given a param. An awaited one is usually a lookup.
    return given.some((a) => a.kind === "raw" || a.kind === "params") ? (awaited ? "answer" : "built") : null;
  };

  const isAwaited = (e: ts.Expression): boolean => ts.isAwaitExpression(e) || (unwrap(e) !== e && isAwaited((e as ts.ParenthesizedExpression).expression));
  const kindOf = (e: ts.Expression, awaited = isAwaited(e)): Kind => once(unwrap(e), () => read(unwrap(e), awaited));
  const read = (e: ts.Expression, awaited: boolean): Kind => {
    if (ts.isConditionalExpression(e)) return worst([kindOf(e.whenTrue), kindOf(e.whenFalse)]);
    if (ts.isTemplateExpression(e)) return built(e.templateSpans.map((s) => kindOf(s.expression)));
    if (ts.isBinaryExpression(e)) {
      const sides = () => [kindOf(e.left), kindOf(e.right)];
      if (e.operatorToken.kind === ts.SyntaxKind.PlusToken) return built(sides());
      return ["||", "??", "&&"].includes(text(e.operatorToken)) ? worst(sides()) : null;
    }
    if (ts.isArrayLiteralExpression(e)) return built(e.elements.map((x) => kindOf(x)));
    if (ts.isObjectLiteralExpression(e)) return worst(e.properties.map(propertyKind));
    if (ts.isNewExpression(e)) return built((e.arguments ?? []).map((a) => kindOf(a)));
    if (ts.isPropertyAccessExpression(e)) return fieldIn(e.expression, e.name.text);
    if (ts.isElementAccessExpression(e)) return fieldIn(e.expression, text(e.argumentExpression).replace(/["'`]/g, ""));
    if (ts.isCallExpression(e)) return callKind(e, awaited);
    if (isFn(e)) return worst(returns(e));
    if (!ts.isIdentifier(e)) return null;
    const { decl, more } = lookUp(e);
    return worst([decl ? declKind(decl) : null, ...more.map((m) => kindOf(m))]);
  };
  const returns = (f: Fn): Kind[] => {
    if (!f.body) return [];
    if (!ts.isBlock(f.body)) return [kindOf(f.body)];
    const out: Kind[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isReturnStatement(n) && n.expression) out.push(kindOf(n.expression));
      if (!ts.isFunctionLike(n)) ts.forEachChild(n, visit);
    };
    ts.forEachChild(f.body, visit);
    return out;
  };

  /** `redirect(...)`, however imported, or `NextResponse.redirect(...)`. */
  const isRedirect = (c: ts.Expression): boolean => {
    if (ts.isPropertyAccessExpression(c)) return REDIRECTS.has(c.name.text);
    if (!ts.isIdentifier(c)) return false;
    const { decl } = lookUp(c);
    // `const go = redirect`
    if (decl && ts.isVariableDeclaration(decl) && decl.initializer && ts.isIdentifier(decl.initializer)) return isRedirect(decl.initializer);
    return REDIRECTS.has(decl && ts.isImportSpecifier(decl) ? (decl.propertyName ?? decl.name).text : c.text);
  };

  const out: string[] = [];
  visitAll(sf, (n) => {
    if (!ts.isCallExpression(n) || !isRedirect(n.expression) || !n.arguments[0]) return;
    const at = `${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}: ${text(n).replace(/\s+/g, " ")}`;
    seen.push(at);
    if (kindOf(n.arguments[0])) out.push(at);
  });
  return out;
}

const page = (body: string) => `
  import { redirect, permanentRedirect } from "next/navigation";
  export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
    const { orgSlug, projectKey, slot } = await params;
    const ctx = await getAuthContext(orgSlug);
    ${body}
  }`;

describe("redirects encode URL params", () => {
  it("no redirect in src puts an unencoded param in its target", () => {
    const seen: string[] = [];
    const bad = walk("src").flatMap((f) => {
      const src = readFileSync(f, "utf8");
      return /redirect/i.test(src) ? unencoded(src, seen).map((b) => `${f}:${b}`) : [];
    });
    expect(seen, "found no redirects in src: the walk is broken").not.toEqual([]);
    expect(bad, "wrap the param in encodeURIComponent(); if a helper already makes it safe, name it in SAFE_CALLS with the reason").toEqual([]);
  });

  it("finds the pages' dynamic segments", () => {
    for (const s of ["orgSlug", "projectKey", "boardId"]) expect(SEGMENTS).toContain(s);
  });

  it.each([
    ["a template", "redirect(`/${orgSlug}`);"],
    ["permanentRedirect", "permanentRedirect(`/${orgSlug}/x`);"],
    ["NextResponse.redirect", "return NextResponse.redirect(new URL(`/${orgSlug}/x`, origin));"],
    ["several lines", "redirect(\n`/${\norgSlug\n}/x`,\n);"],
    ["concatenation", 'redirect("/" + orgSlug + "/x");'],
    ["join", 'redirect(["", orgSlug, "x"].join("/"));'],
    ["a variable", "const base = `/${orgSlug}`; redirect(`${base}/x`);"],
    ["an assigned variable", "let to = '/'; if (ctx) to = `/${orgSlug}`; redirect(to);"],
    ["a conditional", 'redirect(ctx ? `/${orgSlug}` : "/");'],
    ["a local helper", "const href = (s: string) => `/${orgSlug}/${s}`; redirect(href('x'));"],
    ["an imported helper", "const to = hrefFor(orgSlug); redirect(to);"],
    ["through a loader", "const { tabs } = await load(ctx, `/${orgSlug}/p`); redirect(first(tabs).href);"],
    ["only the second param", "redirect(`/${encodeURIComponent(orgSlug)}/projects/${projectKey}`);"],
    ["an imported helper inside a template", "const base = projectBase(orgSlug, projectKey); redirect(`${base}/boards`);"],
    ["an imported helper inside a call", "redirect(boardHref(projectBase(orgSlug), board));"],
    ["an imported helper in a concatenation", 'redirect(orgHref(orgSlug) + "/x");'],
    ["a helper given an object", "redirect(hrefFor({ orgSlug }));"],
    ["an awaited helper", "redirect(await landing(orgSlug));"],
    ["an awaited helper inside a template", "const base = await projectBase(orgSlug); redirect(`${base}/boards`);"],
    ["an awaited helper in a concatenation", 'redirect((await projectBase(orgSlug)) + "/x");'],
    ["an awaited helper inside a call", "redirect(boardHref(await projectBase(orgSlug), board));"],
    ["a local helper given an object", "const h = ({ s }: O) => `/${s}`; redirect(h({ s: orgSlug }));"],
    ["a local helper given the param", "const h = (s: string) => `/${s}`; redirect(`${h(orgSlug)}/x`);"],
    ["a local function with a body", "function h(s: string) { if (s) { return `/${s}`; } return '/'; } redirect(h(orgSlug));"],
    ["a local wrapper around redirect", "const go = (to: string) => redirect(to); go(`/${orgSlug}`);"],
    ["a URL's pathname", "const url = request.nextUrl.clone(); url.pathname = `/${orgSlug}`; return NextResponse.redirect(url);"],
    ["a fallback", 'redirect("/" + (orgSlug || "x"));'],
    ["params read with use()", "const p = use(params); redirect(`/${p.orgSlug}`);"],
    ["a param read by name", 'const p = await params; redirect(`/${p["orgSlug"]}`);'],
    ["params read with Promise.all", "const [{ orgSlug: s }, sp] = await Promise.all([params, searchParams]); redirect(`/${s}`);"],
    ["params assigned later", "let p; p = await params; redirect(`/${p.orgSlug}`);"],
    ["redirect kept in a variable", "const go = redirect; go(`/${orgSlug}`);"],
    ["a renamed param", "const { orgSlug: slug } = await params; redirect(`/${slug}`);"],
    ["a param read in place", "redirect(`/${(await params).orgSlug}`);"],
    ["a changed param", "redirect(`/${orgSlug.toLowerCase()}`);"],
    ["a param kept in an object", "const o = { slug: orgSlug }; redirect(`/${o.slug}`);"],
    ["encodeURI, which keeps slashes", "redirect(`/${encodeURI(orgSlug)}`);"],
  ])("flags %s", (_n, body) => {
    expect(unencoded(page(body))).toHaveLength(1);
  });

  it("flags a renamed import, and a helper component given the param", () => {
    expect(unencoded('import { redirect as go } from "next/navigation"; async function P({ params }) { const { orgSlug } = await params; go(`/${orgSlug}`); }')).toHaveLength(1);
    expect(unencoded("async function Body({ orgSlug }: { orgSlug: string }) { redirect(`/${orgSlug}`); }")).toHaveLength(1);
    expect(unencoded("async function Body({ slug }: P) { redirect(`/${slug}`); } async function P({ params }) { const { orgSlug } = await params; return <Body slug={orgSlug} />; }")).toHaveLength(1);
    expect(unencoded("async function Body(props: P) { redirect(`/${props.slug}`); } async function P({ params }) { const { orgSlug } = await params; return <Body slug={orgSlug} />; }")).toHaveLength(1);
    expect(unencoded("async function Body(props: P) { redirect(`/${props.orgSlug}`); }")).toHaveLength(1);
    expect(unencoded("async function Body({ at: { orgSlug } }: P) { redirect(`/${orgSlug}`); }")).toHaveLength(1);
    expect(unencoded("async function P(props: P) { redirect(`/${(await props.params).orgSlug}`); }")).toHaveLength(1);
  });

  it.each([
    ["an encoded param", "redirect(`/${encodeURIComponent(orgSlug)}/x`);"],
    ["an encoded base, through a loader", "const { tabs } = await load(ctx, `/${encodeURIComponent(orgSlug)}`); redirect(first(tabs).href);"],
    ["a fixed target", 'if (!ctx) redirect("/");'],
    ["a value from the database", "const p = await prisma.project.findFirst({ where: { key: escapeLike(projectKey) } }); redirect(`/${ctx.org.slug}/projects/${p.key}`);"],
    ["a local variable that shares a segment's name", "const boardId = saved.slice(6); redirect(`/x/${boardId}`);"],
    ["a local helper that encodes", "const h = (s: string) => `/${encodeURIComponent(s)}`; redirect(`${h(orgSlug)}/x`);"],
    ["a local wrapper given a fixed target", 'const go = (o: O) => redirect(o.to); go({ to: "/x", from: orgSlug });'],
    ["a variable built from itself", 'let to = "/x"; to = to + "/y"; redirect(to);'],
    ["params encoded with map", 'redirect("/" + [orgSlug, projectKey].map(encodeURIComponent).join("/"));'],
    ["a row found by an awaited lookup", "const p = await findProject(ctx, projectKey); redirect(`/x/${p.key}`);"],
    ["a row found in Promise.all", "const [p] = await Promise.all([findProject(ctx, projectKey)]); redirect(`/x/${p.key}`);"],
    ["a board looked up by a param", "const b = slotBoard(boards, slot); const base = `/${encodeURIComponent(orgSlug)}`; redirect(boardHref(base, b));"],
    ["a link, not a redirect", "return <a href={`/${orgSlug}`}>x</a>;"],
    ["the SSO return helper", "return NextResponse.redirect(new URL(ssoReturnTo(back, orgSlug), origin));"],
  ])("leaves %s alone", (_n, body) => {
    expect(unencoded(page(body))).toEqual([]);
  });
});
