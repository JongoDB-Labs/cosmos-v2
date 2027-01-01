# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This section came from Next's agent-rules generator and is now ordinary text. `agentRules: false` in `next.config.ts` keeps `next dev` from rewriting this file, and with that setting `next dev` deletes anything between the generator's BEGIN/END markers, so this file must not carry them. `src/lib/__tests__/agents-md-survives-next-dev.arch.test.ts` checks both.

# Versioning

Bump `package.json`'s `version` for every user-visible code change using SemVer:
- **patch** (1.7.0 → 1.7.1): bug fixes, internal refactors, dependency bumps
- **minor** (1.7.0 → 1.8.0): new features, non-breaking additions
- **major** (1.7.0 → 2.0.0): breaking API or DB schema changes

The version is surfaced in the sidebar via `NEXT_PUBLIC_APP_VERSION`, built from `npm_package_version` in `next.config.ts:5` — `package.json` is the single source of truth for what's running.

**Use `npm run release:bump <version>`, not `npm version`.** The composed-plugin tree needs the bump staged specially, and CI's "Config assertions" job fails the build unless `package.json`'s version equals the TOP `version:` in `src/lib/changelog.ts` — so every bump needs a user-facing changelog entry in the same commit.

`release:bump` deliberately leaves the index and the working tree disagreeing: it stages the version-only `package.json`, then restores the composed tree **on disk**. Two consequences, in opposite directions:

- In the main checkout, `scripts/plugins/sync.mjs` marks `package.json`, `package-lock.json` and `prisma/schema.prisma` skip-worktree, so edits to those files silently never commit. Run `node scripts/plugins/sync.mjs --clean` before editing them.
- In a fresh `git worktree` nothing is skip-worktree, so a later **`git add -A` stages the restored file and reverts the bump**, and CI fails with `CHANGELOG top (X) != package.json version (Y)`.

Either way: run the bump, then commit immediately with only the changelog explicitly added — never `git add -A` afterwards. Verify with `git show HEAD:package.json | grep '"version"'` before pushing.

When several changes are in flight, pick the version against `origin/main` **at merge time**; a stale claim from an earlier rebase fails the parity gate.

**`main` is kept in step with a private copy, both ways and automatically.** A change merged on either side reaches the other within minutes. Open your pull request on whichever side you work on, not on both. Pull requests from `sync/drydock-*` branches are opened and merged by that sync: leave them alone, and never squash one, because a squash drops the shared history the sync relies on.

# Before you push: check `e2e/`

`eslint` and `vitest` never load `e2e/`. `tsc` **does** typecheck it (`tsconfig.json` includes `**/*.ts` and excludes only `node_modules` and `plugins`) — verified by planting a type error there and watching it fail — but that buys you almost nothing here, because the specs locate elements by accessible NAME: button text, tab labels, placeholders, `aria-label`s, headings. Those are strings. Rename one and every type still checks out, Playwright breaks silently, and CI fails 15+ minutes later.

For every label you rename or remove, `grep -rn "<old label>" e2e/`. If a *seeding* affordance goes away, replace it with a shared helper in `e2e/fixtures/` rather than patching each spec. Do this **before** implementing where you can: an existing spec's selector is a constraint on your design, not just a thing to fix afterwards.

# Verification

- **Mutation-test your tests.** Break the source, confirm a *named* test fails, restore. A test that passes either way is worse than no test, because it reads as coverage. Watch for vacuity in React tests specifically: re-rendering an identical element lets React bail out, so a test can pass against the very bug it guards.
- **`npx vitest run` has a large local baseline.** ~82 failures across ~31 files under `src/lib/{ai,feedback,files,ingest,org,rbac,work-items}` and `src/app/api/**` are `PrismaClientKnownRequestError`s from having no seeded test database. That set is expected; compare against it, and never let it mask a real failure in `src/components`.
- **`tsc` catches what vitest runs straight past** — vitest does not typecheck, so a test can pass with a missing required prop. Always finish with `npx tsc --noEmit 2>&1 | grep -v "^\.next/"`.
- **Validate a migration by applying it**, from scratch, to a throwaway database — then assert the behaviour it promises (defaults on existing rows, `ON DELETE` semantics), not just that it applied.
- **A green pipeline is not a delivered feature.** Deployment is pull-based: CI publishes an image and the Foreman daemon polls and deploys it. After it lands, drive the actual screen.

# Concurrent agents need separate worktrees

Two agents sharing one working tree destroy each other's uncommitted work — a branch switch in a shared checkout discards the other's edits and can land a commit on the wrong branch. Give each concurrent worker its own:

```
git worktree add <dir> origin/main -b <branch>
cd <dir> && npm ci && npx prisma generate
```

`prisma generate` is not optional — without it `tsc` reports dozens of phantom errors in `prisma/seed/**` and `e2e/**`. Note a worktree checks out **tracked files only**, so anything gitignored (`node_modules`, `.env`, `CLAUDE.md`) is absent and must be symlinked or copied in.

# Container image: never bake secrets in

**Two images are built from this repo, and the one that runs is not the one that is signed.** Do not let "the image is signed" stand in for the thing in production:

- `.github/workflows/release.yml` builds `ghcr.io/jongodb-labs/cosmos-v2`, generates a Syft SBOM, signs by digest with cosign and attaches SLSA build provenance. It may be **public**.
- `cosmos/assembly` (GitLab) composes core + the private plugins and pushes `cosmos/assembly/<product>` to the **private registry**. **This is what Foreman deploys** — verified 2026-08-26 by inspecting the running container on the deployed host. Its `.gitlab-ci.yml` contains no cosign, no SBOM and no attestation step at all.

So the deployed artifact is currently unsigned and unattested; the signing ceremony applies to an image nothing pulls. Treat every image filesystem as world-readable regardless — the private registry is access control, not confidentiality, and a layer's contents outlive any decision to publish it. Never bake secrets or sensitive info into a layer:

- **Secrets are runtime-only.** Credentials, tokens, keys, and connection strings come from env / mounted secrets / the sealed `ConnectorCredential` store — never `COPY`/`ADD`'d in or set via `ENV`/`ARG`. The DB URL stays `env("DATABASE_URL")` in `prisma/schema.prisma`; never hardcode one.
- **`NEXT_PUBLIC_*` is inlined into the public client bundle at build time** (`next.config.ts`), so it ships in readable JS. Only non-secret values may use that prefix (today: `APP_VERSION`, `PRODUCT`). Never put a secret behind a `NEXT_PUBLIC_*` name.
- **`public/` is served publicly** — static assets only; no `.env`, configs, or keys.
- **The runtime stage copies only specific build outputs** (`.next/standalone`, `.next/static`, `public`, `prisma`, `node_modules/.prisma`, the ML libs) — NOT the root context. When you add a `COPY --from=build` to the runtime stage, scope it to the exact artifact; never `COPY . .` into runtime.
- **`.dockerignore` keeps `.env*`, `deploy/secrets/`, and key material out of the build context** — keep those exclusions. They guard local builds (`.deploy/deploy-v2.sh`) where a developer's real `.env`/`.env.local` is on disk and would otherwise ride into the build stage via `COPY . .`.

# Cosmos-specific patterns (read before writing code that touches these surfaces)

## Cache Components is ON

`cacheComponents: true` is enabled in `next.config.ts`. Consequences for any code you write:

- **No dynamic API reads outside a `<Suspense>` boundary.** `cookies()`, `headers()`, `searchParams`, `params`, and `getCurrentUser()`/`getAuthContext()` (which read cookies) must all live inside a Suspense-wrapped child. The dashboard layout already follows this — model new pages after `(dashboard)/[orgSlug]/page.tsx`.
- **Pages that `await params` at the top break instant validation.** Pass `params` as a Promise into a Suspense child; await inside the child. See `(dashboard)/[orgSlug]/page.tsx` for the pattern.
- **No `runtime = "nodejs"` or `dynamic = "force-dynamic"`** as route-segment exports — Cache Components disallows them. Routes pick up the right behavior automatically.

## `unstable_instant` is DISABLED project-wide — do not add one

Instant-nav is currently off across the whole app: every `unstable_instant` export has been removed while a Turbopack build-validation bug is investigated. **Adding one back makes your route the only one that has it.** `grep -rn "unstable_instant" src/` returns only comments recording the removal; `(dashboard)/[orgSlug]/page.tsx` carries the canonical note.

This section used to point at that file and `.../projects/page.tsx` as "working examples", which stopped being true when the exports came out — a doc that survived the code it described, and then told people to add the one thing the codebase had deliberately removed.

Keep the knowledge for when it is re-enabled: a route reading dynamic params or cookies needs explicit `samples`, or the build fails with `E1109` / `E1115` even though TypeScript accepts the bare `{ prefetch: "static" }`. The Next.js docs (`instant.md`) don't mention it — only the build error catches it.

```ts
export const unstable_instant = {
  prefetch: "static" as const,
  samples: [
    { params: { orgSlug: "_" }, cookies: [{ name: "session", value: null }] },
  ],
  unstable_disableBuildValidation: true,
};
```

## Multi-tenant client cache (React Query)

Every client `useQuery` key MUST flow through `useOrgQueryKey(...)` from `@/lib/query/keys`. This prefixes the key with the current URL's org slug so switching orgs serves a different cache namespace — preventing cross-tenant cache bleed.

```tsx
const queryKey = useOrgQueryKey("themes");
// becomes ["org", "fsc", "themes"] when /fsc/... is loaded
```

Mutations use `useOrgMutation({ mutationFn, invalidate: [["themes"]] })` — same prefix, automatic invalidation.

**Exception — instance-level `/admin/*` routes.** `useOrgSlug()` returns `null` for `admin`, `internal`, `onboarding` and `login`, so `useOrgQueryKey("x")` there produces `["org", null, "x"]`: a shared namespace that looks org-scoped and is not. These surfaces are instance-wide, so there is no cross-tenant bleed to prevent. Use a flat literal key instead, and match it in any server-side prefetch — `admin/allowlist` uses `["admin", "allowed-emails"]`, `admin/updates` uses `["admin", "updates"]`.

## Server-side response patterns

- **Permission masks are decimal-string `TEXT`, not `BigInt`.** `OrgMember.permissions` and `WorkRole.grants` store a permission bitmask as a decimal string (the bitfield in `src/lib/rbac/permissions.ts` assigns bits ≥ 63, which overflow Postgres `BIGINT`). Keep ALL bit-math on `bigint` and cross the DB boundary with `maskFromDb()` (read) / `maskToDb()` (write) from `@/lib/rbac/permissions` — never `BigInt(row.permissions)` or `mask` written raw. The `JSON.stringify`-throws-on-BigInt crash class is gone, but these are still permission masks: don't `select`/`include` them into a `success()` payload carelessly. Project members with an explicit `select` that excludes `permissions`, and expose `WorkRole.grants` only as permission KEYS via `toWorkRoleDto` — never the raw value.
- **Caddy is the edge.** `compose/Caddyfile` puts Caddy in front of the app, so `request.url` resolves to the bind hostname (`localhost:3000`), never the public URL. For any redirect, use `getPublicOrigin(request)` from `@/lib/auth/public-url`, which honors the `X-Forwarded-Host` + `X-Forwarded-Proto` Caddy sets. For the client's IP address, use only `trustedClientIp()` (access decisions) or `clientIpForRecords()` (audit, rate limits) from `@/lib/auth/client-ip`. Never read `X-Forwarded-For`, `X-Real-IP` or a CDN's client-IP header yourself: a client can send any of them, and only the header the deployment's own edge writes is trustworthy. Which header that is belongs to the deployment (`TRUSTED_CLIENT_IP_HEADER` / `TRUSTED_PROXY_HOPS`, see `.env.example`), not to code, so don't assume any particular proxy sits in front of Caddy.

## Public API routes: contract first (`route.contract.ts`)

`/api/v1` is a documented public API (`/developers`, `openapi/cosmos-v1.json`). Its single source of truth is a zod contract beside each route, `route.contract.ts` (see `src/app/api/v1/orgs/[orgId]/projects/` for the pattern, and `src/lib/openapi/`):

- **Adding a v1 route? Give it a contract.** `openapi/internal-routes.txt` lists the operations that don't have one yet. It's a ratchet: CI fails if it grows. A new route gets `defineRoute({ ..., stability: "internal" })`, which keeps it out of the public spec.
- A `stable`/`beta` handler validates with `parseRequest(contract, request, params)` (unknown query params are dropped, as before contracts; an invalid value for a known one is a 400) and answers with `respond(contract, status, data)`. The response schema is a **projection**: undeclared fields are stripped in production and are a 500 everywhere else (tests and `next dev`), so select only what the contract declares, and add a column to the schema when the UI needs it.
- Paged lists (`pagination: "cursor"`) are **opt-in**: no `limit`/`cursor` returns the whole list, as existing clients expect. Put visibility in the query's WHERE, never in a filter after the fetch: the cursor comes from a page's last row and would carry a hidden row's id.
- Errors are RFC 9457 problems (`problem()`, `ProblemError`, or `handleApiError(e, request)`); the legacy `error` key is always kept.
- **A new problem code is one line in `src/lib/openapi/problem-codes.ts`, nothing else.** `Problem.code` is an open string with `x-extensible-enum` (clients treat an unknown code like its HTTP status), so a new code is not a breaking change and needs no `api-breaking` label. `spec-lint.test.ts` fails if the code is ever made a closed `enum` again: every endpoint's error response would then change with each new code.
- **Scopes narrow, including who a key can see.** A project-scoped key (`ctx.projectScope`) sees the member roster only as far as its projects reach (`scopedRosterUserIds` in `src/lib/members/scoped-roster.server.ts`: project members, and assignees, creators and commenters of their items). That applies to `listMembers`, the work-item facets' `members`, and any new route that lists people. Browser sessions and org-wide keys see the whole org; emails stay behind `members:read`.
- Changed a contract? `npm run openapi` and commit `openapi/cosmos-v1.json`. `npm run check:openapi` is the CI drift gate; oasdiff fails breaking changes unless the PR has the `api-breaking` label.
- Contract files are pure (zod + `@/lib/openapi/*` only); `coverage.arch.test.ts` enforces it.
- **Scopes.** A contract's `scopes` is a gate, checked in `orgContext(orgId, contract)` for API keys only; the key's permission mask still decides what it can do. Implications such as "a write scope covers `read`" live in ONE place, `IMPLIES` in `src/lib/auth/api-key-scopes.ts`. `scope-compat.test.ts` fails if a scope that existed before loses an operation its mask reached, apart from its two named exceptions. **`documents:write` over-grants today**: its mask carries `PROJECT_UPDATE` and `ITEM_CREATE`, so it implies `items:write` and `planning:write` at the gate. Narrowing it is a future change, announced in the API changelog, never a silent one. **Never add a bit to an existing scope's mask.** A key's mask is recomputed from its scopes on every request, so the new bit reaches every existing key on every route, including the ~300 routes the gate doesn't cover yet. Ask a key for a bit its scopes already carry instead, and ALSO require the key owner's session bit, through `keyMay(ctx, keyBit, sessionBit)` in `src/lib/rbac/key-role.ts` (labels: `requireKeyMay(ctx, "PROJECT_READ", "ORG_READ")`; a project gate passes `{ key, session }` to `requireProjectRead`). A bare `ctx.isApiKey ? A : B` lets a role that holds A but not B reach through its key what its session is refused, and `src/lib/rbac/key-may.arch.test.ts` fails on one. `read-mask-writes.test.ts` fails if a `read` bit alone gates a write. A contract with empty `scopes` refuses every key.

## Querying work items: CQL (`src/lib/query/`)

`CqlQuery` v1 (`src/lib/query/ast.ts`) is the one filter format for work items: Issues, boards, saved filters, dashboards, subscriptions and the assistant all store or send it. Run one ONLY through `executeCql(ctx, { cql } | { query }, opts)` / `prepareCql` in `execute.server.ts`: it computes the readable projects itself and puts the compiled predicate inside `buildScopedWhere`'s envelope. Never import `compile.ts` (an arch test allows only the executor), never hand a project list to the query layer, and never build SQL from strings there. The modules without `.server` are client-safe (the editor parses and typechecks in the browser). Routes gate with `cqlGate` (raw ITEM_READ + the org's `settings.cql.enabled` switch while the feature is rolling out).

## base-ui primitives don't support `asChild`

The project uses `@base-ui/react` for `Button`, `DropdownMenu`, and `Dialog` — NOT Radix shadcn. Consequence: `<Button asChild><Link href="..."/></Button>` doesn't compile.

Use one of:
- `<Link className={cn(buttonVariants(), "...")}>...</Link>` (standard pattern in topbar/sidebar)
- `<DropdownMenuItem onClick={() => router.push("...")}>...` (for menu items)

## `googleapis` + `pdfkit` are externalized

They're listed in `next.config.ts` `serverExternalPackages` because their CJS shape doesn't bundle cleanly. If you add another CJS-heavy server-side dep and the build complains about file-tracing or `.afm`-style asset loading, add it to that list.
