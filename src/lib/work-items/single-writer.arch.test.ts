import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/**
 * Work items have ONE writer: `write.server.ts`, which only the change service
 * may use for status fields.
 *
 * Seven write paths each used to carry their own copy of what a status change
 * does, and they disagreed: a bulk move stamped no dates and wrote no history,
 * the assistant decided "done" from the column's spelling, and the Kanban-only
 * guards were skipped by everything else. Moving them onto
 * `applyWorkItemChange` fixed that once; this test keeps it fixed, because the
 * next route that reaches for `prisma.workItem.update` would quietly start an
 * eighth.
 *
 * The workflow engine and automations build on this: a transition rule or an
 * outbox event is only enforced if no write can go around it. So does Cosmo's
 * item cap (one agent run creates at most 3 items), which counts only calls
 * that reach the `create…` writers of `write.server.ts`.
 */

/** The ways a module can write `work_items` rows without the writer. */
const DIRECT_WRITE = new RegExp(
  [
    // Through the client: prisma.workItem.update(…), tx.workItem.createMany(…).
    String.raw`\.workItem\.(?:update|updateMany|updateManyAndReturn|create|createMany|createManyAndReturn|upsert)\s*\(`,
    // Raw SQL, quoted or schema-qualified: UPDATE "public"."work_items" …, INSERT INTO work_items(…)
    String.raw`\b(?:UPDATE|INSERT\s+INTO)\s+(?:"?\w+"?\.)?"?work_items"?(?!\w)`,
    // Raw SQL against a table chosen at runtime: UPDATE "${table}" …
    String.raw`\b(?:UPDATE|INSERT\s+INTO)\s+"?\$\{`,
    // A nested write through a relation: project.update({ data: { workItems: { updateMany … } } }).
    String.raw`\bworkItems\s*:\s*\{\s*(?:create|createMany|connectOrCreate|update|updateMany|upsert|set|connect|disconnect|delete|deleteMany)\b`,
    // The delegate itself handed on (aliased, wrapped), where its writes can no longer be seen.
    String.raw`\b(?:prisma|tx|db|client|trx)\.workItem\b(?!\s*\.)`,
  ].join("|"),
  "i",
);

/** The module every write goes through. */
const WRITER = "src/lib/work-items/write.server.ts";
const REGISTRY = "src/lib/mentions/registry.server.ts";

const ALLOWED = new Set([
  WRITER,
  // Writes only the `embedding` vector column, for any embeddable table.
  // Search data, not item state: no status, no history.
  "src/lib/rag/embed.ts",
  // Hands `prisma.workItem` to its mention lookup, which only calls findMany.
  REGISTRY,
]);

/** May write status fields without a transition: the change service itself, and
 *  an import restoring another system's recorded state. */
const UNCHECKED_CALLERS = new Set([
  "src/lib/work-items/apply-change.server.ts",
  "src/lib/import/import-engine.ts",
  "src/lib/import/linear/run.server.ts",
]);

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      sourceFiles(full, acc);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      acc.push(relative(process.cwd(), full));
    }
  }
  return acc;
}

/** `src/…` paths whose source matches `pattern`, minus `allowed`. */
function offenders(files: Map<string, string>, pattern: RegExp, allowed: Set<string>): string[] {
  return [...files].filter(([path, src]) => !allowed.has(path) && pattern.test(src)).map(([path]) => path);
}

// `plugins/` holds composed plugins when present (it is absent in a core checkout).
const roots = ["src", ...(existsSync("plugins") ? ["plugins"] : [])];
const files = new Map(roots.flatMap((r) => sourceFiles(r)).map((f) => [f, readFileSync(f, "utf8")]));

/*
 * The syntax-tree check. The regex above needs the text in one shape; this
 * parses each file (TypeScript parser, no type checker, one file at a time, as
 * the meeting guard in src/lib/meetings/create-meeting.arch.test.ts does) and
 * fails on this fixed list of forms (owner decision D-4b-6):
 *
 * - a create or update verb on `.workItem` / `["workItem"]` of any receiver;
 *   when the receiver is prisma/tx/db/client/trx, also the delegate used through
 *   a computed member or taken as a value;
 * - any destructuring that takes out `workItem`: a variable, a parameter
 *   (`$transaction(async ({ workItem }) => …)`), or a destructuring assignment
 *   (`({ workItem: wi } = tx)`, `[{ workItem }] = rows`);
 * - a nested create (`create`, `createMany`, `connectOrCreate`, `upsert`) under
 *   any relation to WorkItem, anywhere: as a property value, or assigned as
 *   `x.<rel> = …`, `x["<rel>"] = …` or `x.<rel>.create = …` (`??=`, `||=` and
 *   `&&=` count as `=`). A name is followed to every value this file gives it
 *   (`const`/`let`/`var`, `name = …`, `Object.assign(name, …)`, `name.create = …`),
 *   and a `...name` spread inside the value to that name;
 * - a relation value it can't read (a name with no nested create, a call, a
 *   member, a spread, a computed key). `workItem`, `workItems`, `parent`,
 *   `children` and `mergedFrom` are ordinary keys outside writes, so for those
 *   five this counts only in a write (under `data`/`create`/…, in a write call,
 *   or in a variable the same function passes to one).
 *
 * Every rule looks through parentheses, `as`, `satisfies`, `!` and `<T>`; a comma
 * expression is judged by its last part, a ternary by both branches, and `&&`,
 * `||`, `??` by both sides.
 *
 * What it can't see (accepted, D-4b-6): any other form. Known: for the five
 * names, outside a write, a value built by a call or held in a parameter; a
 * delegate reached through another receiver and stored (`const r = ctx.db.workItem`);
 * `tx[m]`; a member or a destructured or array part of a local (`o.rel`,
 * `const { rel } = { … }`); write arguments held in a second variable
 * (`const args = { data }; create(args)`); and `.js` files.
 *
 * Fails safe: `parent` and `children` are relations of other models too, and a
 * read-side `const { workItem } = row` is flagged. Rename the local, or add the
 * file to ALLOWED with a reason.
 */
const MODEL = "workItem";
/** Every relation field that holds work items, from the schema (`workItems WorkItem[]`, `parent WorkItem?`). */
const RELATIONS = [
  ...new Set(
    [...readFileSync("prisma/schema.prisma", "utf8").matchAll(/^[ \t]+(\w+)[ \t]+WorkItem(?:\[\]|\?)?(?=[ \t]|$)/gm)].map((m) => m[1]),
  ),
].sort();
/** Relation names that are also everyday keys: a value it can't read counts only in a write. */
const GENERIC = new Set(["children", "mergedFrom", "parent", "workItem", "workItems"]);
const NESTED_CREATES = new Set(["create", "createMany", "connectOrCreate", "upsert"]);
const MODEL_VERBS = new Set(["create", "createMany", "createManyAndReturn", "update", "updateMany", "updateManyAndReturn", "upsert"]);
/** Where a key is a write: under one of these keys, or in a call to one. */
const WRITE_KEY = /^(?:data|create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|connectOrCreate)$/;
/** The regex's client receivers (`prisma.workItem` and the like). */
const CLIENT = /^(?:prisma|tx|db|client|trx)$/;
/** In an allowed file, the model findings that are not creates. */
const PLAIN_UPDATE = /^(?:update|updateMany|updateManyAndReturn) on the work-item model$/;
/** Raw SQL inserting rows into work_items, or into a table chosen at runtime. */
const RAW_INSERT = /\bINSERT\s+INTO\s+(?:(?:"?\w+"?\.)?"?work_items"?(?!\w)|"?\$\{)/i;

const ASSIGNS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
]);
const EITHER_SIDE = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

const isText = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
  ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
const isAssign = (n: ts.Node): n is ts.BinaryExpression => ts.isBinaryExpression(n) && ASSIGNS.has(n.operatorToken.kind);
const isMember = (n: ts.Node): n is ts.PropertyAccessExpression | ts.ElementAccessExpression =>
  ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n);
const isWrapper = (n: ts.Node): n is ts.ParenthesizedExpression | ts.AsExpression | ts.SatisfiesExpression | ts.NonNullExpression | ts.TypeAssertion =>
  ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n);

/** A property's key when it can be read: `a`, `"a"`, `["a"]`. */
function keyOf(name: ts.Node | undefined): string | null {
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name) && isText(name.expression)) return name.expression.text;
  return null;
}

/** The member a value is used through: its name, or null when it is computed. */
const memberOf = (n: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | null =>
  ts.isPropertyAccessExpression(n) ? n.name.text : isText(n.argumentExpression) ? n.argumentExpression.text : null;

/** `x.workItem` or `x["workItem"]`: the model's delegate. */
const isModel = (n: ts.Node): n is ts.PropertyAccessExpression | ts.ElementAccessExpression =>
  isMember(n) && memberOf(n) === MODEL;

/** Through `( )`, `as`, `satisfies`, `!`, `<T>`, and to a comma expression's last part. */
function unwrap(x: ts.Expression): ts.Expression {
  for (;;) {
    if (isWrapper(x)) x = x.expression;
    else if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.CommaToken) x = x.right;
    else return x;
  }
}

/** The values an expression can take: both branches of a ternary, both sides of `&&`, `||`, `??`. */
function branches(x: ts.Expression): ts.Expression[] {
  x = unwrap(x);
  if (ts.isConditionalExpression(x)) return [...branches(x.whenTrue), ...branches(x.whenFalse)];
  if (ts.isBinaryExpression(x) && EITHER_SIDE.has(x.operatorToken.kind)) return [...branches(x.left), ...branches(x.right)];
  return [x];
}

/** The plain names an expression can take (`d`, `c ? d : base`). */
const namesIn = (x: ts.Expression): string[] => branches(x).filter(ts.isIdentifier).map((i) => i.text);

const isObjectAssign = (n: ts.Node): n is ts.CallExpression =>
  ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) &&
  n.expression.expression.text === "Object" && n.expression.name.text === "assign";

/** The function (or file) that holds a node. */
function scopeOf(n: ts.Node): ts.Node {
  let scope = n;
  while (scope.parent && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  return scope;
}

/** The variable declaration of a local name, searched in the function that holds `at`. */
function declOf(name: string, at: ts.Node): ts.VariableDeclaration | null {
  let decl: ts.VariableDeclaration | null = null;
  const look = (n: ts.Node) => {
    if (decl) return;
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name) decl = n;
    else ts.forEachChild(n, look);
  };
  look(scopeOf(at));
  return decl;
}

/** Whether `name` (a local) is passed to a write by the function that declares it. */
const nameInWrite = (name: string, at: ts.Node, seen: Set<ts.Node>): boolean => {
  const decl = declOf(name, at);
  return decl ? passedToWrite(decl, seen) : false;
};

/** Whether a node sits in a write: under a write key, in a write call, or in a variable passed to one. */
function inWrite(n: ts.Node, seen = new Set<ts.Node>()): boolean {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isPropertyAssignment(p) && WRITE_KEY.test(keyOf(p.name) ?? "")) return true;
    if (ts.isVariableDeclaration(p)) return passedToWrite(p, seen);
    // `name = <value>` (and ??= ||= &&=): in a write when `name` is passed to one.
    if (isAssign(p)) {
      const left = unwrap(p.left);
      return ts.isIdentifier(left) && nameInWrite(left.text, p, seen);
    }
    // `Object.assign(name, <value>)`: in a write when `name` is passed to one.
    if (isObjectAssign(p)) {
      const target = p.arguments.length ? unwrap(p.arguments[0]) : null;
      return !!target && ts.isIdentifier(target) && nameInWrite(target.text, p, seen);
    }
    if (ts.isCallExpression(p)) return isMember(p.expression) && WRITE_KEY.test(memberOf(p.expression) ?? "");
    const passes =
      ts.isObjectLiteralExpression(p) || ts.isArrayLiteralExpression(p) || ts.isPropertyAssignment(p) ||
      ts.isShorthandPropertyAssignment(p) || ts.isSpreadAssignment(p) || ts.isSpreadElement(p) || isWrapper(p) ||
      ts.isConditionalExpression(p) || ts.isBinaryExpression(p);
    if (!passes) return false;
  }
  return false;
}

/** Whether the function holding `decl` passes it to a write: `{ data }`, `data: decl` (or `c ? decl : x`), `...decl`. */
function passedToWrite(decl: ts.VariableDeclaration, seen: Set<ts.Node>): boolean {
  if (!ts.isIdentifier(decl.name) || seen.has(decl)) return false;
  seen.add(decl);
  const name = decl.name.text;
  let passed = false;
  const look = (n: ts.Node) => {
    if (passed) return;
    const key = ts.isShorthandPropertyAssignment(n) && n.name.text === name ? name
      : ts.isPropertyAssignment(n) && namesIn(n.initializer).includes(name) ? keyOf(n.name) : null;
    const spread = (ts.isSpreadAssignment(n) || ts.isSpreadElement(n)) && namesIn(n.expression).includes(name);
    if (((key !== null && WRITE_KEY.test(key)) || spread) && inWrite(n, seen)) passed = true;
    else ts.forEachChild(n, look);
  };
  look(scopeOf(decl));
  return passed;
}

/** Whether an object literal is the target of a destructuring assignment: `({ … } = x)`, `[{ … }] = x`. */
function isDestructuringTarget(literal: ts.Node): boolean {
  let c = literal;
  for (let p: ts.Node | undefined = literal.parent; p; c = p, p = p.parent) {
    if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) return p.left === c;
    if ((ts.isForOfStatement(p) || ts.isForInStatement(p)) && p.initializer === c) return true;
    const passes =
      ts.isParenthesizedExpression(p) || ts.isObjectLiteralExpression(p) || ts.isArrayLiteralExpression(p) ||
      ts.isSpreadElement(p) || ts.isSpreadAssignment(p) || (ts.isPropertyAssignment(p) && p.initializer === c);
    if (!passes) return false;
  }
  return false;
}

interface Finding {
  what: string;
  node: ts.Node;
}

/** Each way `source` writes work items, or could, by the rules above. With `rawInsert`, also raw SQL INSERTs. */
function scanWorkItems(source: string, fileName: string, rawInsert = false): { sf: ts.SourceFile; found: Finding[] } {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: Finding[] = [];
  const at = (node: ts.Node, what: string) => found.push({ what, node });
  const isRelation = (k: string | null): k is string => k !== null && RELATIONS.includes(k);

  /** Every value this file gives `name`: `const/let/var name = v`, `name = v`, `Object.assign(name, v…)`. */
  const valuesOf = (name: string): ts.Expression[] => {
    const out: ts.Expression[] = [];
    const look = (n: ts.Node) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer) out.push(n.initializer);
      if (isAssign(n)) {
        const left = unwrap(n.left);
        if (ts.isIdentifier(left) && left.text === name) out.push(n.right);
      }
      if (isObjectAssign(n) && n.arguments.length) {
        const target = unwrap(n.arguments[0]);
        if (ts.isIdentifier(target) && target.text === name) out.push(...n.arguments.slice(1));
      }
      ts.forEachChild(n, look);
    };
    look(sf);
    return out;
  };
  /** `name.create = v` or `name["create"] = v` (any nested-create key) anywhere in this file. */
  const nestedSetOn = (name: string): boolean => {
    let hit = false;
    const look = (n: ts.Node) => {
      if (hit) return;
      const left = isAssign(n) ? unwrap(n.left) : null;
      if (left && isMember(left) && NESTED_CREATES.has(memberOf(left) ?? "")) {
        const target = unwrap(left.expression);
        if (ts.isIdentifier(target) && target.text === name) hit = true;
      }
      if (!hit) ts.forEachChild(n, look);
    };
    look(sf);
    return hit;
  };
  /** Whether a value holds a nested create: directly, beside a spread, through a spread, or through a name's values. */
  const hasNested = (x: ts.Expression, seen = new Set<string>()): boolean =>
    branches(x).some((b) => {
      if (ts.isObjectLiteralExpression(b)) {
        return b.properties.some((p) => (ts.isSpreadAssignment(p) ? hasNested(p.expression, seen) : NESTED_CREATES.has(keyOf(p.name) ?? "")));
      }
      if (ts.isIdentifier(b) && !seen.has(b.text)) {
        seen.add(b.text);
        return nestedSetOn(b.text) || valuesOf(b.text).some((v) => hasNested(v, seen));
      }
      return false;
    });
  /** Whether the scan can read a value whole: true/false, null/undefined, an object literal with only plain keys. */
  const readable = (x: ts.Expression): boolean =>
    branches(x).every((b) =>
      b.kind === ts.SyntaxKind.TrueKeyword || b.kind === ts.SyntaxKind.FalseKeyword || b.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(b) && b.text === "undefined") ||
      (ts.isObjectLiteralExpression(b) && b.properties.every((p) => !ts.isSpreadAssignment(p) && keyOf(p.name) !== null)));
  /** Judge a relation's value. `assignedInWrite` is given for `x.<rel> = v`, where the write is `x`'s. */
  const judge = (n: ts.Node, key: string, value: ts.Expression, assignedInWrite?: boolean) => {
    if (hasNested(value)) at(n, `a nested create through ${key}`);
    else if (!readable(value) && (!GENERIC.has(key) || (assignedInWrite ?? inWrite(n)))) at(n, `a write through ${key} this scan can't read`);
  };

  const visit = (n: ts.Node) => {
    // Destructuring assignment: `({ workItem } = tx)`, `({ workItem: wi } = tx)`, `[{ workItem }] = rows`.
    const target = (ts.isShorthandPropertyAssignment(n) || ts.isPropertyAssignment(n)) && isDestructuringTarget(n.parent);
    if (target && keyOf(n.name) === MODEL) at(n, "the work-item model destructured");
    // `{ workItems }`, `{ parent: … }`
    if (!target && ts.isShorthandPropertyAssignment(n) && isRelation(n.name.text)) judge(n, n.name.text, n.name);
    if (!target && ts.isPropertyAssignment(n)) {
      const key = keyOf(n.name);
      if (isRelation(key)) judge(n, key, n.initializer);
    }
    if (isAssign(n)) {
      const left = unwrap(n.left);
      if (isMember(left)) {
        const member = memberOf(left);
        // `x.<rel> = v`, `x["<rel>"] ??= v`: for the five names, a write when `x` is passed to one.
        if (isRelation(member)) {
          const receiver = unwrap(left.expression);
          const assignedInWrite = GENERIC.has(member) ? ts.isIdentifier(receiver) && nameInWrite(receiver.text, n, new Set()) : undefined;
          judge(n, member, n.right, assignedInWrite);
        }
        // `x.<rel>.create = v`, `x.<rel>["createMany"] = v`
        if (member !== null && NESTED_CREATES.has(member)) {
          const inner = unwrap(left.expression);
          const relation = isMember(inner) ? memberOf(inner) : null;
          if (isRelation(relation)) at(n, `a nested create through ${relation}`);
        }
      }
    }
    if (isModel(n)) {
      let c: ts.Node = n;
      let p = n.parent;
      while (isWrapper(p)) {
        c = p;
        p = p.parent;
      }
      const receiver = unwrap(n.expression);
      const client = ts.isIdentifier(receiver) && CLIENT.test(receiver.text);
      if (isMember(p) && p.expression === c) {
        const member = memberOf(p);
        if (member === null) {
          if (client) at(n, "the work-item model used through a computed member");
        } else if (MODEL_VERBS.has(member)) at(n, `${member} on the work-item model`);
      } else if (client) at(n, "the work-item model taken as a value");
    }
    // `const { workItem } = prisma`, `async ({ workItem }) => …`, `const { workItem: wi } = tx`
    if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent) && keyOf(n.propertyName ?? n.name) === MODEL) {
      at(n, "the work-item model destructured");
    }
    if (rawInsert && (isText(n) || ts.isTemplateExpression(n)) && RAW_INSERT.test(n.getText())) at(n, "raw SQL inserting work items");
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { sf, found };
}

/** The syntax-tree findings for one file, as `<what> at line <n>`. */
function workItemWrites(source: string, fileName = "x.ts"): string[] {
  const { sf, found } = scanWorkItems(source, fileName);
  return found.map((f) => `${f.what} at line ${sf.getLineAndCharacterOfPosition(f.node.getStart()).line + 1}`);
}

/** The top-level declaration holding a node: a function's name, `const NAME`, `class Name`. */
function ownerOf(sf: ts.SourceFile, node: ts.Node): string {
  const st = sf.statements.find((s) => s.pos <= node.pos && node.end <= s.end);
  if (!st) return "(module scope)";
  if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) return `${ts.isClassDeclaration(st) ? "class " : ""}${st.name.text}`;
  if (ts.isVariableStatement(st)) {
    const kind = st.declarationList.flags & ts.NodeFlags.Const ? "const" : st.declarationList.flags & ts.NodeFlags.Let ? "let" : "var";
    return `${kind} ${st.declarationList.declarations.map((d) => d.name.getText(sf)).join(", ")}`;
  }
  return "(module scope)";
}

/** In an allowed file: where it creates a work item, or could. Every finding but a plain update, by declaration. */
function allowedFileCreates(source: string, fileName: string): string[] {
  const { sf, found } = scanWorkItems(source, fileName, true);
  return found.filter((f) => !PLAIN_UPDATE.test(f.what)).map((f) => `${fileName}: ${ownerOf(sf, f.node)}`);
}

/** Today's creates in the allowed files. A new entry must be reviewed: a new create belongs in a `create…` writer. */
const WRITER_CREATES = [
  `${WRITER}: createWorkItemRow`,
  `${WRITER}: createWorkItemRow`,
  `${WRITER}: createWorkItemRows`,
];
const ALLOWED_CREATES = [
  ...WRITER_CREATES,
  // `d(prisma.workItem)` and `d(tx.workItem)`: cast to a type with only `findMany`.
  `${REGISTRY}: const HANDLERS`,
  `${REGISTRY}: const HANDLERS`,
];

describe("work items have a single writer", () => {
  it("no module outside write.server.ts writes work_items rows directly", () => {
    expect(offenders(files, DIRECT_WRITE, ALLOWED)).toEqual([]);
  });

  it("no nested work-item create through any relation", () => {
    // Exactly these: a schema change shows here, in review.
    expect(RELATIONS).toEqual([
      "children", "itemA", "itemB", "mergedFrom", "mergedInto", "parent", "primaryAssignedWorkItems",
      "sourceItem", "targetItem", "workItem", "workItems",
    ]);
    expect([...GENERIC].sort()).toEqual(["children", "mergedFrom", "parent", "workItem", "workItems"]);
    expect(RELATIONS.filter((r) => !GENERIC.has(r))).toEqual([
      "itemA", "itemB", "mergedInto", "primaryAssignedWorkItems", "sourceItem", "targetItem",
    ]);
    const found = [...files]
      .filter(([path]) => !ALLOWED.has(path))
      .map(([path, src]) => ({ path, found: workItemWrites(src, path) }))
      .filter((x) => x.found.length)
      .map((x) => `${x.path}: ${x.found.join("; ")}`);
    expect(found).toEqual([]);
  });

  it("the allowed files create work items only in the known writers", () => {
    expect([...ALLOWED].flatMap((f) => allowedFileCreates(readFileSync(f, "utf8"), f))).toEqual(ALLOWED_CREATES);
    // A create planted in another function of the writer is caught there. Each in its own copy, in memory.
    const writer = readFileSync(WRITER, "utf8");
    const fn = ts.createSourceFile(WRITER, writer, ts.ScriptTarget.Latest, true).statements
      .find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === "updateWorkItemsUnchecked" && !!s.body);
    expect(fn).toBeDefined();
    const plant = (code: string, after = "") => {
      const open = fn!.body!.getStart() + 1;
      return `${writer.slice(0, open)}\n${code}\n${writer.slice(open)}\n${after}`;
    };
    const planted = [
      plant('  await tx.workItem.upsert({ where: { id: "x" }, create: {} as never, update: {} });'),
      plant("  await tx.$executeRaw`INSERT INTO work_items(id) VALUES (1)`;"),
      plant('  await tx.project.update({ where: { id: "p" }, data: { workItems: { create: rows } } });'),
      plant("  const { workItem } = tx;"),
      plant('  await tx.project.update({ where: { id: "p" }, data: { workItems: wrapCreate(rows) } });', "function wrapCreate(x: unknown) { return { create: x }; }"),
    ];
    for (const src of planted) {
      expect(allowedFileCreates(src, WRITER)).toEqual([...WRITER_CREATES, `${WRITER}: updateWorkItemsUnchecked`]);
    }
  });

  it("only the change service and the import write status fields unchecked", () => {
    expect(offenders(files, /\bupdateWorkItemsUnchecked\b/, new Set([WRITER, ...UNCHECKED_CALLERS]))).toEqual([]);
  });

  it("recognises the writes it guards against", () => {
    // The guard is only as good as its pattern: prove it fires on each shape.
    const planted = new Map([
      ["a.ts", "await prisma.workItem.update({ where: { id } })"],
      ["b.ts", "await tx.workItem.updateMany({ where: {} })"],
      ["c.ts", "await db.workItem.create({ data })"],
      ["d.ts", "await tx.workItem.upsert({})"],
      ["e.ts", "await db.$executeRaw`UPDATE work_items SET tags = '{}'`"],
      ["f.ts", 'await db.$executeRaw`UPDATE "public"."work_items" SET x = 1`'],
      ["g.ts", 'await db.$executeRawUnsafe(`UPDATE "${table}" SET x = 1`)'],
      ["h.ts", "await tx.project.update({ where, data: { workItems: { updateMany: { where: {}, data: {} } } } })"],
      ["i.ts", "await tx.interval.update({ where, data: { workItems: { set: [] } } })"],
      ["j.ts", "const items = tx.workItem; await items.update({})"],
      ["j2.ts", "await tx.workItem.createManyAndReturn({ data })"],
      ["j3.ts", "await tx.workItem.updateManyAndReturn({ where, data })"],
      ["j4.ts", "await tx.$executeRaw`INSERT INTO work_items(id) VALUES (1)`"],
      // Reads, and a relation field on a loaded row, are not writes.
      ["k.ts", "await prisma.workItem.findMany({})"],
      ["l.ts", "const linked = links.map((l) => l.workItem)"],
      ["m.ts", "include: { workItems: { select: { id: true } } }"],
      ["n.ts", "await db.$executeRaw`UPDATE work_items_archive SET x = 1`"],
    ]);
    expect(offenders(planted, DIRECT_WRITE, new Set())).toEqual([
      "a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.ts", "h.ts", "i.ts", "j.ts", "j2.ts", "j3.ts", "j4.ts",
    ]);
  });

  it("the syntax-tree check catches each form it claims to, and not reads", () => {
    // Each case is its own in-memory file: the name lookup is file-wide.
    const one = (src: string) => workItemWrites(src);
    const model = (verb: string, line = 1) => [`${verb} on the work-item model at line ${line}`];
    const destructured = (line = 1) => [`the work-item model destructured at line ${line}`];
    const nested = (rel: string, line = 1) => [`a nested create through ${rel} at line ${line}`];
    const unread = (rel: string, line = 1) => [`a write through ${rel} this scan can't read at line ${line}`];

    // The model: verbs on any receiver, written any way.
    expect(one("await prisma?.workItem?.create({ data })")).toEqual(model("create"));
    expect(one("await tx.workItem\n  .create({ data })")).toEqual(model("create"));
    expect(one('await prisma["workItem"].create({})')).toEqual(model("create"));
    expect(one("await ctx.db.workItem!.create({ data })")).toEqual(model("create"));
    expect(one("const r = (tx.workItem as any).createMany({ data });")).toEqual(model("createMany"));
    expect(one('await prisma.workItem["upsert"]({ where, create, update })')).toEqual(model("upsert"));
    expect(one("await tx.workItem.createManyAndReturn({ data })")).toEqual(model("createManyAndReturn"));
    expect(one("await tx.workItem.updateManyAndReturn({ where, data })")).toEqual(model("updateManyAndReturn"));
    // On a client receiver, also through a computed member or as a value.
    expect(one("await tx.workItem[verb]({ data })")).toEqual(["the work-item model used through a computed member at line 1"]);
    expect(one("const m = tx.workItem;\nawait m.create({ data })")).toEqual(["the work-item model taken as a value at line 1"]);
    expect(one("await insertAll(prisma.workItem, rows)")).toEqual(["the work-item model taken as a value at line 1"]);

    // Any destructuring of `workItem`.
    expect(one("const { workItem } = prisma;\nawait workItem.create({})")).toEqual(destructured());
    expect(one("await prisma.$transaction(async ({ workItem }) => workItem.createMany({ data }))")).toEqual(destructured());
    expect(one("let wi;\n({ workItem: wi } = tx);\nawait wi.createManyAndReturn({ data: [] })")).toEqual(destructured(2));
    expect(one("let workItem;\n({ workItem } = tx);")).toEqual(destructured(2));
    expect(one("let wi;\n[{ workItem: wi }] = clients;")).toEqual(destructured(2));
    expect(one("let workItem;\n[{ workItem }] = clients;")).toEqual(destructured(2));

    // Nested creates, judged everywhere, for every relation.
    expect(one("await tx.note.update({ where, data: { workItem: { create: x } } })")).toEqual(nested("workItem"));
    expect(one("await tx.workItemLink.create({ data: { parent: { connectOrCreate: x } } })")).toEqual(nested("parent"));
    expect(one("await tx.workItemLink.create({ data: { targetItem: { upsert: { create: x, update: x } } } })")).toEqual(nested("targetItem"));
    expect(one("function mk(x) { return { workItem: { create: x } }; }")).toEqual(nested("workItem"));
    expect(one("const p = (x, b, rows) => ({ ...x, workItems: { ...b, create: rows } });")).toEqual(nested("workItems"));
    // Unwrapping: ternary, satisfies, comma, &&, ||, ??.
    expect(one("const w = (rows) => ({ workItems: rows.length ? { create: rows } : undefined });")).toEqual(nested("workItems"));
    expect(one("const w = (x) => ({ children: { create: x } satisfies object });")).toEqual(nested("children"));
    expect(one("const w = (r) => ({ workItems: (0, { create: r }) });")).toEqual(nested("workItems"));
    expect(one("const w = (c, rows) => ({ workItems: c && { create: rows } });")).toEqual(nested("workItems"));
    expect(one("const w = (c, x) => ({ workItem: c || { create: x } });")).toEqual(nested("workItem"));
    expect(one("const w = (c, x) => ({ children: c ?? { createMany: x } });")).toEqual(nested("children"));
    // Assignments: `=`, `??=`, `||=`, `&&=`, by dot or by string key, and `x.<rel>.create = …`.
    expect(one("d.workItem = { create: x };")).toEqual(nested("workItem"));
    expect(one("patch.workItems = c ? { create: rows } : undefined;")).toEqual(nested("workItems"));
    expect(one("d.workItems ??= { create: r };")).toEqual(nested("workItems"));
    expect(one("d.workItems ||= { create: r };")).toEqual(nested("workItems"));
    expect(one('x["mergedInto"] = { create: r };')).toEqual(nested("mergedInto"));
    expect(one("const data: any = { workItems: {} };\ndata.workItems.create = rows;\nawait prisma.project.create({ data });")).toEqual(nested("workItems", 2));
    expect(one('x.sourceItem["create"] = r;')).toEqual(nested("sourceItem"));
    // A name, followed to every value the file gives it.
    expect(one("const rel = { create: x };\nawait tx.note.update({ where, data: { workItem: rel } })")).toEqual(nested("workItem", 2));
    expect(one("const rel: any = {};\nObject.assign(rel, { create: x });\nawait tx.note.update({ where, data: { workItem: rel } })")).toEqual(nested("workItem", 3));
    expect(one("function f(rows) { const items = { createMany: { data: rows } }; return { workItems: items }; }")).toEqual(nested("workItems"));
    expect(one("function f(rows) { const workItems = { create: rows }; return { name: 1, workItems }; }")).toEqual(nested("workItems"));
    expect(one("function f(x) { const c = { create: x }; return { workItems: { ...c } }; }")).toEqual(nested("workItems"));
    expect(one("function f(rows) { const rel: any = {}; rel.create = rows; return { workItems: rel }; }")).toEqual(nested("workItems"));
    expect(one("function f(r) { let i; i ??= { create: r }; return { workItems: i }; }")).toEqual(nested("workItems"));
    expect(one("function f(r) { let i = {}; i &&= { create: r }; return { workItems: i }; }")).toEqual(nested("workItems"));

    // Values it can't read: in a write for the five everyday names, everywhere for the other six.
    expect(one("await tx.note.create({ data: { workItem } })")).toEqual(unread("workItem"));
    expect(one("const extra = { itemA: rows };")).toEqual(unread("itemA"));
    expect(one("const data = { workItem: rel };\nawait tx.note.update({ where, data })")).toEqual(unread("workItem"));
    expect(one('const base = { workItems: r };\nawait prisma.project.create({ data: { ...base, name: "x" } })')).toEqual(unread("workItems"));
    expect(one("const base = { workItems: r };\nconst other = {};\nawait prisma.project.create({ data: c ? other : base })")).toEqual(unread("workItems"));
    expect(one("const data: any = {};\ndata.workItems = r;\nawait prisma.project.create({ data })")).toEqual(unread("workItems", 2));
    expect(one('let data: any = { name: "x" };\nif (r) data = { ...data, workItems: r };\nawait prisma.project.create({ data })')).toEqual(unread("workItems", 2));
    expect(one("const data: any = {};\nObject.assign(data, { workItems: r });\nawait prisma.project.create({ data })")).toEqual(unread("workItems", 2));
    expect(one("await tx.project.update({ where, data: { workItems: wrapCreate(rows) } })")).toEqual(unread("workItems"));

    // Not findings: reads, connects, and the five names as plain keys outside a write.
    expect(one("await tx.note.create({ data: { workItem: { connect: { id } } } })")).toEqual([]);
    expect(one("await tx.note.findMany({ include: { workItem: true } })")).toEqual([]);
    expect(one("function f(row) { return { workItem: row }; }")).toEqual([]);
    expect(one("function f(rows) { return { workItems: rows }; }")).toEqual([]);
    expect(one("await prisma.workItem.findMany({}); await tx.workItem.findUnique({ where })")).toEqual([]);
    expect(one("const linked = links.map((l) => l.workItem)")).toEqual([]);
    expect(one("const data = { version: 1, workItems: rows };\nreturn new Response(JSON.stringify(data));")).toEqual([]);
  });
});
