// @vitest-environment node
//
// Every assistant tool that can create a work item is tagged `createsWorkItems`
// and listed in ITEM_CREATING_TOOLS, so the agent loop's per-run cap counts it
// (item-creating.ts). A new tool that reaches a writer without the tag would
// create items past the cap, so this follows each `dispatchTool` case through
// every function it can reach and fails on one.
//
// HOW. A TypeScript program is built from tsconfig.json with
// src/lib/ai/tool-executor.ts as its root. The writers are the exported
// functions of src/lib/work-items/write.server.ts whose name starts with
// `create` (single-writer.arch.test.ts pins that nothing else in its allowed
// files creates a work item). Each `case` of `dispatchTool`'s `switch (name)`
// is a start point, with the code of the next label when it can fall through;
// the `default:` block is one too. The code outside the cases (`executeTool`,
// `dispatchTool` around the switch, `auditAssistantToolUse`) must reach no
// writer. `executeConnectorTool` and `executePluginTool` are not followed
// (accepted gaps: neither creates work items today).
//
// A body reaches a writer if any reference in it (nested functions and
// callbacks included) resolves, after aliases, to a writer, or to code under
// src/ that does:
//   - a function or method: its body (an overload: the declaration with a body);
//   - a `const`: its initializer; a `let`/`var`: its initializer and every value
//     assigned to it; a class field: its initializer and every value assigned;
//   - an object-literal member: its value or body;
//   - a class (`new X`, or X passed on): its constructor and instance field
//     initializers, and the same for each base class under src/;
//   - a `get`/`set` accessor: its body;
//   - a destructured name (including from `import("…")`): the property it takes.
// `f.call/apply/bind` reach `f` because `f` is a reference. A call through a
// parameter, or of a function another call returned, is a leaf: what it holds
// was reached where it was written. `node_modules` is a leaf.
//
// A call whose callee lands on an interface or type member under src/ (e.g.
// `getBus().publish(…)` on `BusAdapter.publish`) is followed to every class and
// object literal under src/ that has that member and is assignable to the
// receiver's type, implements clause or not, the member followed wherever it is
// written (an inherited method, a spread source). These FAIL unless on IGNORED:
// a callee that is a module-scope `let`/`var`, or a module-scope binding
// assigned anywhere besides its declaration (it can be swapped at setup); a
// callee on a member with no body and no implementation under src/; a call or
// `new` with no symbol; `import()` of a non-literal.
//
// The check is proved against planted fixtures (in-memory overrides through a
// custom CompilerHost; no real file is touched), each of which must fail with a
// message naming the case it planted.
import { describe, expect, it } from "vitest";
import path from "node:path";
import ts from "typescript";
import { cosmosTools } from "../tools";
import { ITEM_CREATING_TOOLS } from "../item-creating";

const TIMEOUT = 60_000;

const ROOT = process.cwd().split(path.sep).join("/");
const SRC = `${ROOT}/src/`;
const EXECUTOR = `${ROOT}/src/lib/ai/tool-executor.ts`;
const WRITE = `${ROOT}/src/lib/work-items/write.server.ts`;
/** The writer no assistant path may reach. */
const BULK_WRITER = "createWorkItemRows";
const SHARED = "shared code (executeTool, dispatchTool outside the cases, auditAssistantToolUse)";

/**
 * Callees the check cannot see into, each with why what it hides cannot create
 * a work item, or which owner decision accepts it. Keyed as the failure names
 * the callee (`Container.member` or `file:name`).
 */
const IGNORED: Record<string, string> = {
  "PluginServerHooks.onProjectCreate":
    "plugin lifecycle hook (create_project -> firePluginProjectCreate); plugin code is not in this repo, " +
    "so it is outside this check like plugin tools (owner decision D-4b-5)",
  "createSyncMeeting.opts.beforePush":
    "an optional callback its caller passes; only the REST meeting create passes one (its audit row). " +
    "The assistant's create_meeting passes none, and a literal passed anywhere in this program would have been followed",
  "FetchLike.json":
    "reads the body of the response of the fetch passed to the Teams helpers (the global fetch in production): " +
    "a node_modules/runtime call, not app code",
  "StatusSyncClient.workItem.findMany":
    "a narrowed view of the Prisma client (default `prisma`, or a transaction): a Prisma read of work items",
  "StatusSyncClient.workflowStatus.findMany":
    "a narrowed view of the Prisma client (default `prisma`, or a transaction): a Prisma read of workflow statuses",
  "StatusSyncClient.feedbackItem.updateMany":
    "a narrowed view of the Prisma client (default `prisma`, or a transaction): a Prisma update of feedback items, not work items",
  "src/lib/ai/executors/utility.ts:toLowerCase":
    "String#toLowerCase on fetch_url's content-type header, which TypeScript types `any` after `Array.isArray`",
  "src/lib/ai/executors/utility.ts:includes":
    "String#includes on the same lower-cased content-type header (typed `any` for the same reason)",
};

// ── Program ──────────────────────────────────────────────────────────────

const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(`${ROOT}/tsconfig.json`, ts.sys.readFile).config, ts.sys, ROOT);
const OPTIONS: ts.CompilerOptions = { ...parsed.options, noEmit: true, incremental: false, tsBuildInfoFile: undefined };
const baseHost = ts.createCompilerHost(OPTIONS, true);
/** Parsed once and shared by every program; overridden files are parsed per program. */
const sourceCache = new Map<string, ts.SourceFile>();

function makeProgram(overrides: Record<string, string> = {}, old?: ts.Program): ts.Program {
  const over = new Map(Object.entries(overrides).map(([rel, text]) => [`${ROOT}/${rel}`, text]));
  const host: ts.CompilerHost = {
    ...baseHost,
    fileExists: (f) => over.has(f) || baseHost.fileExists(f),
    readFile: (f) => over.get(f) ?? baseHost.readFile(f),
    getSourceFile(f, lang, onError, shouldCreate) {
      const text = over.get(f);
      if (text !== undefined) return ts.createSourceFile(f, text, lang, true);
      let sf = sourceCache.get(f);
      if (!sf) {
        sf = baseHost.getSourceFile(f, lang, onError, shouldCreate);
        if (sf) sourceCache.set(f, sf);
      }
      return sf;
    },
  };
  return ts.createProgram({ rootNames: [EXECUTOR], options: OPTIONS, host, oldProgram: old });
}

// ── The check ────────────────────────────────────────────────────────────

const inSrc = (n: ts.Node): boolean => {
  const f = n.getSourceFile().fileName;
  return f.startsWith(SRC) && !f.includes("/node_modules/");
};
const rel = (n: ts.Node): string => n.getSourceFile().fileName.slice(ROOT.length + 1);
const at = (n: ts.Node): string => {
  const sf = n.getSourceFile();
  return `${rel(n)}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
};
const nameText = (n: ts.Node | undefined): string | undefined =>
  n && (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isPrivateIdentifier(n) || ts.isNumericLiteral(n)) ? n.text : undefined;
const hasBody = (d: ts.Node): boolean => ts.isFunctionLike(d) && !!(d as ts.FunctionLikeDeclaration).body;
const isSignature = (d: ts.Node): boolean =>
  ts.isPropertySignature(d) || ts.isMethodSignature(d) || ts.isCallSignatureDeclaration(d) || ts.isIndexSignatureDeclaration(d);
const isModuleScope = (d: ts.VariableDeclaration): boolean =>
  ts.isVariableDeclarationList(d.parent) && ts.isVariableStatement(d.parent.parent) && ts.isSourceFile(d.parent.parent.parent);
const isConst = (d: ts.VariableDeclaration): boolean => (ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const) !== 0;
/** An expression without parentheses, `as`, `satisfies`, `!` and type assertions around it. */
function skipOuter(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e)) e = e.expression;
  return e;
}
const isAssignment = (k: ts.SyntaxKind): boolean =>
  k === ts.SyntaxKind.EqualsToken ||
  k === ts.SyntaxKind.BarBarEqualsToken ||
  k === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
  k === ts.SyntaxKind.QuestionQuestionEqualsToken;

/**
 * What a member is called in a failure: the names of its declarations, outer
 * first (`BusAdapter.publish`, `StatusSyncClient.workItem.findMany`,
 * `createSyncMeeting.opts.beforePush`).
 */
function memberKey(d: ts.Node, name: string): string {
  const names: string[] = [];
  for (let p: ts.Node | undefined = d.parent; p && !ts.isSourceFile(p); p = p.parent) {
    const n = "name" in p ? nameText((p as { name?: ts.Node }).name) : undefined;
    if (n) names.unshift(n);
  }
  return [...(names.length ? names : [`(${rel(d)})`]), name].join(".");
}

interface Unit {
  edges: Set<ts.Node>;
  writers: Set<string>;
  problems: Map<string, string>; // key → message
}

export interface CheckResult {
  errors: string[];
  /** Writers reached, per case label. */
  reach: Map<string, Set<string>>;
  sharedWriters: Set<string>;
  usedIgnores: Set<string>;
  labels: string[];
}

function check(program: ts.Program): CheckResult {
  const checker = program.getTypeChecker();
  const executor = program.getSourceFile(EXECUTOR)!;
  const writeFile = program.getSourceFile(WRITE)!;
  const usedIgnores = new Set<string>();

  const dealias = (s: ts.Symbol): ts.Symbol => (s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s);

  // Writers: from the file's symbols, every declaration (overloads included).
  const writerDecl = new Map<ts.Node, string>();
  for (const s of checker.getExportsOfModule(checker.getSymbolAtLocation(writeFile)!)) {
    const r = dealias(s);
    if (!s.name.startsWith("create") || !(r.flags & ts.SymbolFlags.Function)) continue;
    for (const d of r.declarations ?? []) writerDecl.set(d, s.name);
  }

  // Not followed: the dispatcher (its cases are start points) and the two accepted gaps.
  const excluded = new Set<ts.Node>();
  let dispatch: ts.FunctionDeclaration | undefined;
  let execute: ts.FunctionDeclaration | undefined;
  for (const st of executor.statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === "dispatchTool") dispatch = st;
    if (ts.isFunctionDeclaration(st) && st.name?.text === "executeTool") execute = st;
    if (ts.isImportDeclaration(st) && st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings)) {
      for (const el of st.importClause.namedBindings.elements) {
        if (el.name.text !== "executeConnectorTool" && el.name.text !== "executePluginTool") continue;
        for (const d of dealias(checker.getSymbolAtLocation(el.name)!).declarations ?? []) excluded.add(d);
      }
    }
  }
  if (!dispatch || !execute || excluded.size < 2) throw new Error("tool-executor.ts: dispatchTool, executeTool or the plugin/connector executors not found");
  excluded.add(dispatch);
  let theSwitch: ts.SwitchStatement | undefined;
  const findSwitch = (n: ts.Node): void => {
    if (!theSwitch && ts.isSwitchStatement(n) && ts.isIdentifier(n.expression) && n.expression.text === "name") theSwitch = n;
    else if (!theSwitch && !ts.isFunctionLike(n)) ts.forEachChild(n, findSwitch);
  };
  ts.forEachChild(dispatch.body!, findSwitch);
  if (!theSwitch) throw new Error("dispatchTool: switch (name) not found");
  const caseBlock = theSwitch.caseBlock;
  /** Stands for the shared code in the unit map. */
  const sharedKey: ts.Node = theSwitch.expression;

  // ── Pre-pass over src/: assignments, and candidates for interface members ──
  const assigned = new Map<ts.Symbol, ts.Expression[]>();
  /** Module-scope bindings assigned (or a property of them assigned) outside their declaration. */
  const reassignedModule = new Set<ts.Symbol>();
  /** Classes and object literals under src/, by member name. */
  const byMember = new Map<string, (ts.ClassLikeDeclaration | ts.ObjectLiteralExpression)[]>();
  const addMember = (name: string, c: ts.ClassLikeDeclaration | ts.ObjectLiteralExpression): void => {
    const list = byMember.get(name) ?? [];
    if (list[list.length - 1] !== c) list.push(c);
    byMember.set(name, list);
  };
  const moduleBinding = (s: ts.Symbol | undefined): boolean =>
    !!s?.declarations?.some((d) => ts.isVariableDeclaration(d) && isModuleScope(d));
  for (const sf of program.getSourceFiles()) {
    if (!sf.fileName.startsWith(SRC) || sf.isDeclarationFile) continue;
    const visit = (n: ts.Node): void => {
      if (ts.isBinaryExpression(n) && isAssignment(n.operatorToken.kind)) {
        const lhs = skipOuter(n.left);
        const target = ts.isPropertyAccessExpression(lhs) ? lhs.name : ts.isElementAccessExpression(lhs) ? lhs.argumentExpression : lhs;
        const s = checker.getSymbolAtLocation(target);
        if (s) assigned.set(s, [...(assigned.get(s) ?? []), n.right]);
        let root: ts.Expression = lhs;
        while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) root = skipOuter(root.expression);
        const rs = ts.isIdentifier(root) ? checker.getSymbolAtLocation(root) : undefined;
        if (rs && moduleBinding(rs)) reassignedModule.add(rs);
      }
      if (ts.isObjectLiteralExpression(n)) {
        let spread = false;
        for (const p of n.properties) {
          if (ts.isSpreadAssignment(p)) spread = true;
          const k = nameText(p.name);
          if (k) addMember(k, n);
        }
        if (spread) for (const p of checker.getTypeAtLocation(n).getProperties()) addMember(p.name, n);
      }
      if (ts.isClassLike(n)) {
        for (const m of n.members) {
          const k = nameText(m.name);
          if (k) addMember(k, n);
        }
        if (n.heritageClauses?.length) for (const p of checker.getTypeAtLocation(n).getProperties()) addMember(p.name, n);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }

  // ── Units: bodies to scan, each with what it reaches directly ──
  const units = new Map<ts.Node, Unit>();
  const implCache = new Map<ts.Type, Map<string, ts.Declaration[]>>();

  function implementations(type: ts.Type, name: string): ts.Declaration[] {
    const target = checker.getNonNullableType(type);
    let perType = implCache.get(target);
    if (!perType) implCache.set(target, (perType = new Map()));
    const hit = perType.get(name);
    if (hit) return hit;
    const out: ts.Declaration[] = [];
    for (const c of byMember.get(name) ?? []) {
      const ct = checker.getTypeAtLocation(c);
      if (!checker.isTypeAssignableTo(ct, target)) continue;
      for (const d of checker.getPropertyOfType(ct, name)?.declarations ?? []) {
        if (inSrc(d) && !isSignature(d) && !out.includes(d)) out.push(d);
      }
    }
    perType.set(name, out);
    return out;
  }

  function scan(node: ts.Node): Unit {
    const u: Unit = { edges: new Set(), writers: new Set(), problems: new Map() };
    const problem = (key: string, message: string): void => {
      if (key in IGNORED) usedIgnores.add(key);
      else u.problems.set(`${key} @ ${message}`, message);
    };
    const edge = (n: ts.Node | undefined): void => {
      if (n && inSrc(n)) u.edges.add(n);
    };

    /** A resolved symbol: follow what it names. `receiver` is the type a member was called on. */
    function follow(sym: ts.Symbol, site: ts.Node, callee: boolean, receiver?: ts.Type): void {
      const s = dealias(sym);
      const decls = s.declarations ?? [];
      if (decls.length === 0) {
        if (callee) problem(`${rel(site)}:${s.name}`, `call of ${s.name} at ${at(site)} resolves to no declaration`);
        return;
      }
      for (const d of decls) {
        const w = writerDecl.get(d);
        if (w) {
          u.writers.add(w);
          return;
        }
      }
      if (decls.some((d) => excluded.has(d))) return;
      const anyBody = decls.some(hasBody);
      for (const d of decls) {
        if (!inSrc(d)) continue;
        declaration(s, d, site, callee, receiver, anyBody);
      }
    }

    function declaration(s: ts.Symbol, d: ts.Declaration, site: ts.Node, callee: boolean, receiver: ts.Type | undefined, anyBody: boolean): void {
      if (ts.isFunctionLike(d) && !isSignature(d)) {
        if (hasBody(d)) return edge(d);
        if (anyBody) return; // an overload: the declaration with a body is followed
        if (ts.isMethodDeclaration(d) && callee) return implement(s, d, site, receiver);
        if (callee) problem(memberKey(d, s.name), `call of ${s.name} at ${at(site)} lands on a declaration with no body (${at(d)})`);
        return;
      }
      if (ts.isVariableDeclaration(d)) {
        if (callee && isModuleScope(d) && (!isConst(d) || reassignedModule.has(s))) {
          const key = `${rel(d)}:${s.name}`;
          problem(key, `call of ${s.name} at ${at(site)}: a module-scope ${isConst(d) ? "binding assigned outside its declaration" : "let/var"} (${at(d)}) can be swapped at setup`);
        }
        edge(d.initializer);
        for (const e of assigned.get(s) ?? []) edge(e);
        return;
      }
      if (ts.isBindingElement(d)) return binding(d, site, callee);
      if (ts.isParameter(d)) return; // a leaf: what it holds was reached where it was passed
      if (ts.isPropertyAssignment(d)) {
        if (callee) objectOwner(d.parent, s, site);
        return edge(d.initializer);
      }
      if (ts.isShorthandPropertyAssignment(d)) {
        if (callee) objectOwner(d.parent, s, site);
        const v = checker.getShorthandAssignmentValueSymbol(d);
        if (v) follow(v, site, callee);
        return;
      }
      if (ts.isPropertyDeclaration(d)) {
        const values = assigned.get(s) ?? [];
        edge(d.initializer);
        for (const e of values) edge(e);
        if (callee && !d.initializer && values.length === 0) problem(memberKey(d, s.name), `call of ${s.name} at ${at(site)} lands on a field with no value under src/ (${at(d)})`);
        return;
      }
      if (isSignature(d)) {
        for (const e of assigned.get(s) ?? []) edge(e);
        if (callee) implement(s, d, site, receiver, (assigned.get(s) ?? []).length > 0);
        return;
      }
      if (ts.isClassLike(d)) return edge(d);
      if (ts.isExportAssignment(d)) return edge(d.expression);
      // Interfaces, type aliases, enums, namespaces, modules: nothing runs.
    }

    /** A callee on a member with no body: every implementation under src/. */
    function implement(s: ts.Symbol, d: ts.Declaration, site: ts.Node, receiver: ts.Type | undefined, assignedElsewhere = false): void {
      const type = receiver ?? (d.parent ? checker.getTypeAtLocation(d.parent) : undefined);
      const impls = type ? implementations(type, s.name) : [];
      for (const i of impls) {
        const w = writerDecl.get(i);
        if (w) u.writers.add(w);
        else if (ts.isPropertyAssignment(i) || ts.isPropertyDeclaration(i)) edge(i.initializer);
        else if (ts.isShorthandPropertyAssignment(i)) {
          const v = checker.getShorthandAssignmentValueSymbol(i);
          if (v) follow(v, site, true);
        } else edge(i);
      }
      if (impls.length === 0 && !assignedElsewhere) {
        problem(memberKey(d, s.name), `call of ${memberKey(d, s.name)} at ${at(site)} has no implementation under src/ (${at(d)})`);
      }
    }

    /** A member of an object literal held by a module-scope binding that is assigned elsewhere. */
    function objectOwner(obj: ts.ObjectLiteralExpression, s: ts.Symbol, site: ts.Node): void {
      let p: ts.Node = obj.parent;
      while (ts.isAsExpression(p) || ts.isSatisfiesExpression(p) || ts.isParenthesizedExpression(p)) p = p.parent;
      if (!ts.isVariableDeclaration(p) || !isModuleScope(p) || !ts.isIdentifier(p.name)) return;
      const owner = checker.getSymbolAtLocation(p.name);
      if (owner && (reassignedModule.has(owner) || !isConst(p))) {
        problem(`${rel(p)}:${p.name.text}`, `call of ${p.name.text}.${s.name} at ${at(site)}: ${p.name.text} (${at(p)}) is assigned outside its declaration`);
      }
    }

    /** A destructured name: the property it takes from its source's type. */
    function binding(d: ts.BindingElement, site: ts.Node, callee: boolean): void {
      let top: ts.Node = d;
      while (ts.isBindingElement(top) || ts.isObjectBindingPattern(top) || ts.isArrayBindingPattern(top)) top = top.parent;
      const inParameter = ts.isParameter(top);
      const key = nameText(d.propertyName ?? d.name);
      const pattern = d.parent;
      const prop = ts.isObjectBindingPattern(pattern) && key ? checker.getPropertyOfType(checker.getTypeAtLocation(pattern), key) : undefined;
      if (prop) {
        const real = dealias(prop);
        const decls = real.declarations ?? [];
        if (inParameter && decls.every(isSignature)) return; // a parameter's field: a leaf
        return follow(prop, site, callee, checker.getTypeAtLocation(pattern));
      }
      if (ts.isVariableDeclaration(top)) edge(top.initializer);
    }

    function call(c: ts.CallExpression | ts.NewExpression): void {
      if (ts.isCallExpression(c) && c.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const arg = c.arguments[0];
        if (!arg || !ts.isStringLiteralLike(arg)) problem(`${rel(c)}:import()`, `import() of a non-literal at ${at(c)}`);
        return; // the names taken from it resolve like imported names
      }
      const callee = skipOuter(c.expression);
      if (callee.kind === ts.SyntaxKind.SuperKeyword) return; // the base constructor: followed with the class
      if (ts.isNewExpression(c)) {
        const s = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(callee) ? callee.name : callee);
        if (!s || (dealias(s).declarations ?? []).length === 0) problem(`${rel(c)}:new`, `new at ${at(c)} resolves to no class`);
        return; // the class name is a reference, followed as one
      }
      if (ts.isIdentifier(callee)) {
        const s = checker.getSymbolAtLocation(callee);
        if (!s) return problem(`${rel(c)}:${callee.text}`, `call of ${callee.text} at ${at(c)} resolves to no symbol`);
        return follow(s, c, true);
      }
      if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
        const target = ts.isPropertyAccessExpression(callee) ? callee.name : callee.argumentExpression;
        const s = checker.getSymbolAtLocation(target) ?? signatureSymbol(c);
        if (!s) return problem(`${rel(c)}:${target.getText()}`, `call of ${callee.getText()} at ${at(c)} resolves to no symbol`);
        return follow(s, c, true, checker.getTypeAtLocation(callee.expression));
      }
      // A function another call returned, an inline function, or a choice between
      // references (`(a ?? b)(…)`): its parts are scanned as references.
      if (ts.isCallExpression(callee) || ts.isAwaitExpression(callee) || ts.isFunctionLike(callee) || ts.isConditionalExpression(callee) || ts.isBinaryExpression(callee)) return;
      const s = signatureSymbol(c);
      if (!s) problem(`${rel(c)}:${callee.getText()}`, `call of ${callee.getText()} at ${at(c)} resolves to no symbol`);
      else follow(s, c, true);
    }

    /** The symbol of the declaration a call's resolved signature comes from. */
    function signatureSymbol(c: ts.CallExpression): ts.Symbol | undefined {
      const d = checker.getResolvedSignature(c)?.declaration;
      const n = d && "name" in d ? (d as ts.NamedDeclaration).name : undefined;
      return n ? checker.getSymbolAtLocation(n) : undefined;
    }

    /** Whether an identifier is the callee `call()` already resolved. */
    const isCallee = (id: ts.Identifier): boolean => {
      let e: ts.Node = id;
      if (ts.isPropertyAccessExpression(id.parent) && id.parent.name === id) e = id.parent;
      let p = e.parent;
      while (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isNonNullExpression(p) || ts.isSatisfiesExpression(p)) {
        e = p;
        p = p.parent;
      }
      return ts.isCallExpression(p) && p.expression === e;
    };

    function visit(n: ts.Node): void {
      if (n === caseBlock) return; // the cases are start points of their own
      if (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n)) return;
      if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return;
      if (ts.isHeritageClause(n)) return; // base classes: followed with construction
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) call(n);
      if (ts.isIdentifier(n)) identifier(n);
      if (ts.isShorthandPropertyAssignment(n)) {
        const v = checker.getShorthandAssignmentValueSymbol(n);
        if (v) follow(v, n, false);
      }
      ts.forEachChild(n, visit);
    }

    function identifier(id: ts.Identifier): void {
      const p = id.parent as ts.Node & { name?: ts.Node; propertyName?: ts.Node };
      if (!ts.isPropertyAccessExpression(p) && (p.name === id || p.propertyName === id)) return; // a declaration's name or a key
      if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p) || ts.isQualifiedName(p)) return;
      if (isCallee(id)) return;
      const s = checker.getSymbolAtLocation(id);
      if (s) follow(s, id, false);
    }

    // What runs for this unit.
    if (ts.isClassLike(node)) {
      // Construction: constructor, instance field initializers, base classes.
      for (const m of node.members) {
        if (ts.isConstructorDeclaration(m)) visit(m);
        if (ts.isPropertyDeclaration(m) && m.initializer && !m.modifiers?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword)) visit(m.initializer);
      }
      const base = node.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
      if (base) {
        const s = checker.getSymbolAtLocation(base.expression);
        if (!s) problem(`${rel(base)}:extends`, `base class at ${at(base)} resolves to no symbol`);
        else for (const d of dealias(s).declarations ?? []) if (ts.isClassLike(d)) edge(d);
      }
    } else if (ts.isCaseClause(node) || ts.isDefaultClause(node)) {
      for (const st of node.statements) visit(st);
      if (fallsThrough(node.statements)) {
        const clauses = caseBlock.clauses;
        edge(clauses[clauses.indexOf(node) + 1]);
      }
    } else if (node === sharedKey) {
      // The shared code: executeTool and dispatchTool, without the cases.
      visit(execute!);
      visit(dispatch!);
    } else visit(node);
    return u;
  }

  const unit = (n: ts.Node): Unit => {
    let u = units.get(n);
    if (!u) units.set(n, (u = scan(n)));
    return u;
  };

  function closure(start: ts.Node): { writers: Set<string>; problems: string[] } {
    const seen = new Set<ts.Node>([start]);
    const queue = [start];
    const writers = new Set<string>();
    const problems = new Set<string>();
    while (queue.length) {
      const u = unit(queue.pop()!);
      u.writers.forEach((w) => writers.add(w));
      u.problems.forEach((m) => problems.add(m));
      for (const e of u.edges) {
        if (seen.has(e)) continue;
        seen.add(e);
        queue.push(e);
      }
    }
    return { writers, problems: [...problems] };
  }

  // ── Judge ──
  const tagged = new Set(cosmosTools.filter((t) => t.createsWorkItems).map((t) => t.name));
  const allowed = new Set<string>(ITEM_CREATING_TOOLS);
  const errors: string[] = [];
  const reach = new Map<string, Set<string>>();
  const labels: string[] = [];

  const shared = closure(sharedKey);
  for (const w of shared.writers) errors.push(`${SHARED} reaches ${w}`);
  for (const p of shared.problems) errors.push(`${SHARED}: ${p}`);

  for (const clause of caseBlock.clauses) {
    const label = ts.isCaseClause(clause) ? (ts.isStringLiteralLike(clause.expression) ? clause.expression.text : clause.expression.getText()) : "default";
    labels.push(label);
    const r = closure(clause);
    reach.set(label, r.writers);
    for (const p of r.problems) errors.push(`${label}: ${p}`);
    if (r.writers.size === 0) continue;
    const ws = [...r.writers].sort().join(", ");
    if (!tagged.has(label)) errors.push(`${label}: reaches ${ws} but is not tagged createsWorkItems`);
    if (!allowed.has(label)) errors.push(`${label}: reaches ${ws} but is not in ITEM_CREATING_TOOLS`);
    if (r.writers.has(BULK_WRITER)) errors.push(`${label}: reaches ${BULK_WRITER}, which no assistant path may use`);
  }
  for (const t of tagged) if (!reach.get(t)?.size) errors.push(`${t}: tagged createsWorkItems but reaches no writer`);
  const sortedTagged = [...tagged].sort().join(",");
  const sortedAllowed = [...allowed].sort().join(",");
  if (sortedTagged !== sortedAllowed) errors.push(`tagged tools (${sortedTagged}) differ from ITEM_CREATING_TOOLS (${sortedAllowed})`);

  return { errors, reach, sharedWriters: shared.writers, usedIgnores, labels };
}

/** Whether a label's statements can run to their end (and so into the next label). */
function fallsThrough(stmts: ts.NodeArray<ts.Statement> | readonly ts.Statement[]): boolean {
  const last = stmts[stmts.length - 1];
  if (!last) return true;
  return !endsAbruptly(last);
}
function endsAbruptly(s: ts.Statement): boolean {
  if (ts.isReturnStatement(s) || ts.isThrowStatement(s) || ts.isBreakStatement(s) || ts.isContinueStatement(s)) return true;
  if (ts.isBlock(s)) return s.statements.length > 0 && endsAbruptly(s.statements[s.statements.length - 1]);
  if (ts.isIfStatement(s)) return !!s.elseStatement && endsAbruptly(s.thenStatement) && endsAbruptly(s.elseStatement);
  return false;
}

// ── Fixtures ─────────────────────────────────────────────────────────────

const EXECUTOR_REL = "src/lib/ai/tool-executor.ts";
const WRITE_REL = "src/lib/work-items/write.server.ts";
const executorText = ts.sys.readFile(EXECUTOR)!;

/** tool-executor.ts with a planted case calling `fn` from the planted module. */
function withCase(label: string, fn: string, file: string, text = executorText): string {
  const imported = `import { ${fn} } from "./${file.replace(/^src\/lib\/ai\//, "").replace(/\.ts$/, "")}";\n${text}`;
  return replaceOnce(imported, "  switch (name) {\n", `  switch (name) {\n    case "${label}":\n      return ${fn}(input, ctx);\n`);
}
function replaceOnce(text: string, find: string, put: string): string {
  const i = text.indexOf(find);
  if (i < 0 || text.indexOf(find, i + 1) >= 0) throw new Error(`fixture anchor not found exactly once: ${JSON.stringify(find)}`);
  return text.slice(0, i) + put + text.slice(i + find.length);
}
const file = (n: string): string => `src/lib/ai/__arch_planted_${n}.ts`;
const W = `import { createWorkItemRow, createWorkItemRows } from "@/lib/work-items/write.server";\nimport type { BusAdapter } from "@/lib/realtime/adapter-memory";\nvoid createWorkItemRows;\n`;
const ARGS = `({} as never, {} as never, {} as never)`;

interface Mutation {
  what: string;
  /** The case (or SHARED) the failure must name. */
  names: string;
  /** What that failure must say, so the fixture proves the rule it was written for. */
  because: RegExp;
  files: Record<string, string>;
}

const REACHES = /reaches createWorkItemRow\b/;

function planted(what: string, label: string, body: string, because = REACHES): Mutation {
  const f = file(label);
  return { what, names: label, because, files: { [EXECUTOR_REL]: withCase(label, "planted", f), [f]: body } };
}

const MUTATIONS: Mutation[] = [
  planted(
    "untagged creator through an aliased import inside a transaction callback",
    "planted_alias_tx",
    `import { createWorkItemRow as makeRow } from "@/lib/work-items/write.server";
import { prisma } from "@/lib/db/client";
export async function planted() {
  return prisma.$transaction(async (tx) => makeRow(tx, {} as never, {} as never));
}`,
  ),
  planted(
    "writer through a function stored in an object field",
    "planted_field",
    `${W}
type Handlers = { run: (...a: never[]) => unknown };
export const handlers: Handlers = { run: createWorkItemRow as never };
export async function planted() {
  return handlers.run();
}`,
  ),
  planted(
    "local helper calling createWorkItemRows",
    "planted_bulk",
    `import { createWorkItemRows } from "@/lib/work-items/write.server";
async function helper() {
  return createWorkItemRows({} as never, [] as never, {} as never);
}
export async function planted() {
  return helper();
}`,
    /reaches createWorkItemRows, which no assistant path may use/,
  ),
  planted(
    "writer through .call",
    "planted_call",
    `${W}
export async function planted() {
  return (createWorkItemRow as (...a: unknown[]) => unknown).call(null, {}, {}, {});
}`,
  ),
  {
    what: "a new overloaded create… writer",
    names: "planted_overload",
    because: /reaches createPlantedRow\b/,
    files: {
      [WRITE_REL]: `${ts.sys.readFile(WRITE)!}
export function createPlantedRow(a: string): void;
export function createPlantedRow(a: number): void;
export function createPlantedRow(a: unknown): void {
  void a;
}
`,
      [EXECUTOR_REL]: withCase("planted_overload", "planted", file("planted_overload")),
      [file("planted_overload")]: `import { createPlantedRow } from "@/lib/work-items/write.server";
export async function planted() {
  createPlantedRow("x");
}`,
    },
  },
  {
    what: "a writer called from the shared code",
    names: SHARED,
    because: REACHES,
    files: {
      [EXECUTOR_REL]: replaceOnce(
        `import { plantedShared } from "./__arch_planted_shared";\n${executorText}`,
        "  switch (name) {\n",
        `  if (name === "planted_shared") await plantedShared();\n  switch (name) {\n`,
      ),
      [file("shared")]: `${W}
export async function plantedShared() {
  await createWorkItemRow${ARGS};
}`,
    },
  },
  planted(
    "a module-scope alias of a writer returned by a helper, then called",
    "planted_alias_returned",
    `${W}
const alias = createWorkItemRow;
function pick() {
  return alias;
}
export async function planted() {
  return pick()${ARGS};
}`,
  ),
  planted(
    "a module-scope let callback swapped for a writer at setup, called through a wrapper",
    "planted_let",
    `${W}
let callback: (...a: never[]) => unknown = () => null;
export function setup() {
  callback = createWorkItemRow as never;
}
setup();
function wrapper() {
  return callback();
}
export async function planted() {
  return wrapper();
}`,
    /call of callback .*: a module-scope let\/var .* can be swapped at setup/,
  ),
  planted(
    "new LocalService() whose constructor calls a writer",
    "planted_ctor",
    `${W}
class LocalService {
  constructor() {
    void createWorkItemRow${ARGS};
  }
}
export async function planted() {
  return new LocalService();
}`,
  ),
  planted(
    "a class whose instance field initializer calls a writer",
    "planted_field_init",
    `${W}
class Holder {
  row = createWorkItemRow${ARGS};
}
export async function planted() {
  return new Holder();
}`,
  ),
  planted(
    "a getter that calls a writer",
    "planted_getter",
    `${W}
class Lazy {
  get row() {
    return createWorkItemRow${ARGS};
  }
}
export async function planted(lazy: Lazy) {
  return lazy.row;
}`,
  ),
  planted(
    "a writer in a new class that implements an existing src/ interface, reached through it",
    "planted_implements",
    `${W}
export class PlantedBus implements BusAdapter {
  async publish() {
    await createWorkItemRow${ARGS};
  }
  subscribe() {
    return () => {};
  }
  async close() {}
}
export async function planted(_i: unknown, _c: unknown, bus: BusAdapter = {} as BusAdapter) {
  return bus.publish("t", "x", null);
}`,
  ),
  planted(
    "a writer in publish of a new class with no implements clause, returned as a BusAdapter by a factory",
    "planted_duck",
    `${W}
class DuckBus {
  async publish(_t: string, _y: string, _d: unknown) {
    await createWorkItemRow${ARGS};
  }
  subscribe(_t: string[], _h: unknown) {
    return () => {};
  }
  async close() {}
}
export function makeBus(): BusAdapter {
  return new DuckBus();
}
export async function planted(_i: unknown, _c: unknown, bus: BusAdapter = {} as BusAdapter) {
  return bus.publish("t", "x", null);
}`,
  ),
  planted(
    "a writer in an inherited method: B2 extends Base, only Base.publish calls it, B2 returned as a BusAdapter",
    "planted_inherited",
    `${W}
class Base {
  async publish(_t: string, _y: string, _d: unknown) {
    await createWorkItemRow${ARGS};
  }
}
class B2 extends Base {
  subscribe(_t: string[], _h: unknown) {
    return () => {};
  }
  async close() {}
}
export function makeBus(): BusAdapter {
  return new B2();
}
export async function planted(_i: unknown, _c: unknown, bus: BusAdapter = {} as BusAdapter) {
  return bus.publish("t", "x", null);
}`,
  ),
  planted(
    "a writer in a spread source: { ...impl, subscribe, close } with impl.publish calling it",
    "planted_spread",
    `${W}
const impl = {
  async publish(_t: string, _y: string, _d: unknown) {
    await createWorkItemRow${ARGS};
  },
};
export function makeBus(): BusAdapter {
  const subscribe = () => () => {};
  const close = async () => {};
  return { ...impl, subscribe, close };
}
export async function planted(_i: unknown, _c: unknown, bus: BusAdapter = {} as BusAdapter) {
  return bus.publish("t", "x", null);
}`,
  ),
  {
    what: "a writer called in the default: block outside executePluginTool",
    names: "default",
    because: REACHES,
    files: {
      [EXECUTOR_REL]: replaceOnce(
        `import { plantedDefault } from "./__arch_planted_default";\n${executorText}`,
        "      const fromPlugin = await executePluginTool(name, input, ctx);\n",
        "      await plantedDefault();\n      const fromPlugin = await executePluginTool(name, input, ctx);\n",
      ),
      [file("default")]: `${W}
export async function plantedDefault() {
  await createWorkItemRow${ARGS};
}`,
    },
  },
  {
    what: 'a new untagged label with one harmless statement that falls through to case "create_work_item"',
    names: "planted_fallthrough",
    because: REACHES,
    files: {
      [EXECUTOR_REL]: replaceOnce(executorText, '    case "create_work_item":\n', '    case "planted_fallthrough":\n      void input;\n    case "create_work_item":\n'),
    },
  },
  planted(
    'import("@/lib/work-items/write.server") and then a writer called',
    "planted_dynamic_import",
    `export async function planted() {
  const { createWorkItemRow: write } = await import("@/lib/work-items/write.server");
  return write({} as never, {} as never, {} as never);
}`,
  ),
];

// ── Tests ────────────────────────────────────────────────────────────────

let baseline: ts.Program | undefined;
let base: CheckResult | undefined;
function baselineResult(): CheckResult {
  if (!base) {
    baseline = makeProgram();
    base = check(baseline);
  }
  return base;
}

describe("item-creating tools are tagged (decision 8, both ways)", () => {
  it(
    "today's code passes: every case that reaches a writer is tagged and on ITEM_CREATING_TOOLS, and only those",
    () => {
      const r = baselineResult();
      console.info(
        `item-creating.arch: ignored callees (each must say why it cannot create a work item):\n${Object.entries(IGNORED)
          .map(([k, why]) => `  - ${k}: ${why}`)
          .join("\n")}`,
      );
      expect(r.labels.length).toBeGreaterThan(50);
      expect(r.errors).toEqual([]);
      const found = [...r.reach].filter(([, w]) => w.size > 0).map(([l]) => l).sort();
      expect(found).toEqual([...ITEM_CREATING_TOOLS].sort());
      expect(cosmosTools.filter((t) => t.createsWorkItems).map((t) => t.name).sort()).toEqual([...ITEM_CREATING_TOOLS].sort());
    },
    TIMEOUT,
  );

  it(
    "positive controls: the creators are found, the draft and plain action tools are not",
    () => {
      const r = baselineResult();
      expect(r.reach.get("create_work_item")?.has("createWorkItemRow")).toBe(true);
      expect(r.reach.get("promote_ceremony_action")?.has("createWorkItemRow")).toBe(true);
      expect(r.reach.get("add_ceremony_action")?.size).toBe(0);
      expect(r.reach.get("draft_work_item_batch")?.size).toBe(0);
      for (const [label, ws] of r.reach) expect(ws.has(BULK_WRITER), label).toBe(false);
      expect(r.sharedWriters.size).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "every IGNORED entry is still needed",
    () => {
      expect(Object.keys(IGNORED).filter((k) => !baselineResult().usedIgnores.has(k))).toEqual([]);
    },
    TIMEOUT,
  );

  describe("fails on each planted fixture, naming the case it planted", () => {
    it.each(MUTATIONS.map((m) => [m.what, m] as const))(
      "%s",
      (_what, m) => {
        baselineResult();
        const r = check(makeProgram(m.files, baseline));
        const named = r.errors.filter((e) => e.startsWith(`${m.names}:`) || e.startsWith(`${m.names} `));
        expect(named.some((e) => m.because.test(e)), r.errors.join("\n")).toBe(true);
      },
      TIMEOUT,
    );
  });
});
