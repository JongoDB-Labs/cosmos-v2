# Spikes: MCP TS SDK v2 and Scalar inside the Cosmos CSP

Date: 2026-10-23. Phase 0, item 3 of `2026-10-23-public-api-and-mcp-design.md`.
Both spikes ran outside the repo (scratch projects); nothing here is a dependency
yet. The packages land with the PRs that use them.

## 1. MCP server: `@modelcontextprotocol/server` v2

**Result: use SDK v2 (2.3.1, Apache-2.0, GA). The v1 fallback isn't needed.**

`createMcpHandler(factory, opts)` returns `{ fetch(request, { authInfo }) }`, a
web-standard `Request → Response` function. A Next route handler is exactly
that, so `src/app/api/mcp/route.ts` stays as thin as the design says:

```ts
const handler = createMcpHandler(buildServer, { legacy: "stateless", responseMode: "json" });
export async function POST(req: Request) {
  // auth, org switch, Origin check, rate limit first (src/lib/mcp/auth.ts) ...
  return handler.fetch(req, { authInfo });
}
```

What was exercised, through a plain `node:http` → `Request` bridge with the
official `@modelcontextprotocol/client`:

| Client mode | Negotiated | `tools/list` | `tools/call` | Factory saw |
|---|---|---|---|---|
| default (2025 handshake) | `2025-11-25` | ok | ok | `era: "legacy"`, `authInfo` passed through |
| `{ pin: "2026-07-28" }` | `2026-07-28` | ok | ok | `era: "modern"` |
| `"auto"` (probe `server/discover`) | `2026-07-28` | ok | ok | `era: "modern"` |

- `GET /api/mcp` → **405** from the handler itself (stateless legacy posture), as the design wants.
- **No `initialize` session state.** The factory runs once per request, which suits a stateless route handler.
- **`fromJsonSchema(def.input_schema)`** registers the assistant's existing JSON Schema
  directly, so the ~70 tools need no zod rewrite. Validation is built in (Ajv, via
  `@modelcontextprotocol/server/validators/ajv`): a call with an extra property and a
  non-uuid `projectId` came back as `isError: true` with
  `data must NOT have additional properties, data/projectId must match format "uuid"`.
  **Design deviation (simplification):** §4.4 step 3's own Ajv pass and the separate `ajv` /
  `ajv-formats` dependencies aren't needed. The MCP copy of each schema still gets
  `additionalProperties: false` and `format: "uuid"` on `*Id` fields; the SDK enforces them.
- `responseMode: "json"` keeps replies as single JSON bodies (no long-running tools). The SDK
  warns that it drops mid-call notifications, which is fine because we emit none.
- The SDK ships `originValidationResponse`, `hostHeaderValidationResponse`,
  `bearerAuthChallengeResponse`, `buildOAuthProtectedResourceMetadata`, `inputRequired`
  (MRTR, for ELICIT mode) and `scopeChallenge` per tool. Phase 4 should use these
  rather than hand-rolling the same headers.
- The entry does **no** token verification (`authInfo` is pass-through), so Cosmos's own
  bearer verification stays the only authority, as designed.

Still to verify in phase 4, against the real app: the same handler inside a
`next dev`/`next build` route with Cache Components on. Nothing in the handler reads
`cookies()`/`headers()`. It takes the `Request` it is given, and a POST route
handler is dynamic.

## 2. Docs renderer: `@scalar/api-reference-react`

**Result: Scalar works under the current CSP with no changes to
`src/lib/security/headers.ts`. Two settings the design didn't list are required.**

Method: bundled `ApiReferenceReact` (0.9.83, MIT) with esbuild, served a stub
spec with the CSP header copied verbatim from `headers.ts`, drove it in
Chromium, and logged every request that left the origin and every console
error.

- Renders the reference, opens the try-it client, sends. **Zero requests left the origin.
  Zero CSP violations.** `style-src 'self' 'unsafe-inline'` already covers the injected
  styles, so the `/developers`-scoped CSP exception the design anticipated **isn't needed**.
- The bundle references `proxy.scalar.com`, `api.scalar.com/request-proxy`,
  `fonts.scalar.com`, `dashboard.scalar.com` and `client.scalar.com`. `connect-src` /
  `font-src 'self'` block them anyway. Configuration also turns them off, so we don't rely
  on the CSP alone.

Configuration for `src/components/developers/api-reference.client.tsx`:

```ts
{
  url: "/api/v1/openapi.json",
  withDefaultFonts: false,      // else fonts.scalar.com
  telemetry: false,             // PostHog: only loads as an explicit plugin, belt and braces
  agent: { disabled: true },    // "Agent Scalar" chat drawer calls Scalar's hosted API
  mcp: { disabled: true },
  persistAuth: false,
  hideClientButton: true,       // DEVIATION: see below
  fetch: (input, init) => fetch(input, { ...init, credentials: "omit" }),  // REQUIRED: see below
  // proxyUrl left unset: same-origin needs no CORS proxy
}
```

**Two findings that change the design:**

1. **Try-it sends the session cookie by default.** With a `session` cookie set, Scalar's
   default `fetch` sent `cookie: session=…` on the try-it request. So the cookie, not the
   pasted token, would have authorized it, which breaks §3.6's rule that "the session cookie
   never authorizes a try-it call". The custom `fetch` above with `credentials: "omit"` was
   re-run against the same page: no cookie header. This line is mandatory, and the phase 2
   e2e asserts it.
2. **`hideClientButton` must be `true`, not `false`.** "Open API Client" is a link to
   `https://client.scalar.com/?url=<our spec URL>`. That hands the instance hostname and spec
   location to a third party and does nothing on an airgapped deploy. The in-page try-it
   (the "Test Request" button) is unaffected.

Size: `@scalar/*` is ~166 MB in `node_modules` and ~5.5 MB minified JS / 275 KB CSS
when bundled. The design already loads it only on `/developers/reference`, so it
must stay behind a dynamic import (`next/dynamic`, `ssr: false`) and never reach the
dashboard bundle.

## 3. Phase 3 (OAuth server): where the build departs from the design

Date: 2027-01-01.

- **The authorization request is stored, and the consent page has a short address**
  (`/oauth/consent/<id>`). The sign-in redirect drops `state` and `code` from a return
  address on purpose (`pageReturnTo`), so a request carried in the consent URL would lose
  `state` for anyone who has to sign in first.
- **A loopback redirect matches on any port** (RFC 8252 §7.3). §4.2 says "exact", but Claude
  Code's own client document registers `http://localhost/callback` with no port and listens on
  a free one. Every other address is still matched exactly.
- **Public clients only.** No client secret is issued (`client_secret_basic` is dropped): PKCE
  is required of everyone, and there is no secret to store.
- **A refresh token repeated once within 30 seconds is answered like the first use**, and
  audited. Two windows of one app renew in the same moment, and a renewal whose answer is lost
  is retried. A second repeat, or a later one, ends the grant.
- **A bad authorization request is sent back only to an app on this computer.** Anyone can
  register an https address, so those errors are shown in Cosmos instead (RFC 9700 §4.11.2).
- **`items:write` is asked for by default**, since creating and updating tickets is what people
  connect an app for. The person sees it on the consent page and can turn it off. `items:delete`
  isn't offered until deletions need an approval in Cosmos (phase 5).
- **Naming a client keeps nothing.** A metadata document is stored only with a request that has
  passed every check, unapproved clients are dropped after a day (30 for registered ones), and
  new ones are refused past 5,000, so a stranger can't fill the database.
- **Turning on Require MFA ends every connection**, as it does calendar links.
- **"Stay connected" is the person's choice** on the consent page, and is what decides whether a
  refresh token is issued.
- `OrgApiAccessSettings` has only the fields something reads today. Personal-token limits,
  confirmation mode, allowed origins and rate-limit overrides arrive with what uses them.

## 4. Phases 4 and 5 (MCP server): where the build departs from the design

Date: 2027-01-01. Checked with Claude Code 2.1.358 against a running app: discovery, consent,
create, label, move, comment and search.

- **Reads and ordinary writes ship together; deletions came after**, with the browser approval of
  §4.6 (see §7).
- **Every offered tool is tested with the scope it asks for.** The first release left out tools
  whose permissions no scope carried; §6 adds them.
- **A new scope, `projects:create`.** No scope carried `PROJECT_CREATE`, and widening an existing
  one would reach every key already minted. A credential limited to some projects can't create one.
- **A write tool needs its own scope by name.** The REST rule that `items:write` stands in for
  `planning:write` is for old keys; here a person was shown the two separately.
- **The egress gate is the assistant's own**, not a per-row variant: if any project in the org is
  marked, results carry ids, statuses and dates only. Stricter than §4.5, and one rule to keep.
- **No handles in "keep text private" mode**, and no 403 step-up: tools a token can't use aren't
  listed, and `whoami` says how to get more.
- **Settings use `SECURITY_MANAGE`**, as the API key policy does, rather than a new permission.
- **The migration freeze is checked in the pipeline**: the proxy reads the org from the URL, and
  this URL has none.

## 5. Clients other than Claude Code

Date: 2027-01-01. Signed in, and tools listed, against a running app: Codex 0.155.1, Gemini CLI
0.74.1 and Claude Code 2.1.358. Cursor and VS Code: their published redirect addresses, in
`flow.db.test.ts`; neither app itself has been run against Cosmos yet.

- **One desktop app's own link is allowed as a redirect** (`cursor://`), where §4.2 says https or
  loopback only. Cursor lists it when it registers itself and uses it in some versions. Allowed by
  its whole address (`cursor://anysphere.cursor-mcp/oauth/callback`), not by scheme: Cursor's
  other links do other things, such as install a server. Another app on
  the computer could claim the scheme; the code is no use to an app that didn't start the request,
  for want of the PKCE verifier. PKCE protects only a flow the real app started.
- **A registration keeps the addresses Cosmos supports** and leaves the rest out (RFC 7591 §3.2.1),
  rather than being refused for one of them.
- Every client tested sends `resource` exactly as the metadata gives it, so audience matching stays
  exact.
- **The single 30-second repeat (§3) is enough for many sessions on one credential.** Claude Code
  and Codex each take a lock on theirs before renewing. With an expired token and 12 processes at
  once the server saw one renewal per round and no repeat: Claude Code starting (3 rounds), Claude
  Code already running and reconnecting (4), Codex starting (3). Not tried: a token expiring in
  the middle of a tool call.

## 6. Everyday work: meetings, notes, documents, people, boards and registers

- **Everything here is behind four new scopes**: `notes:read` (meetings, notes, documents and
  searching them by meaning), `notes:write`, `program:read` (people, boards, ceremonies, registers,
  compliance) and `program:write`. Nothing was added to a scope someone may already have granted.
- **They count only at `/api/mcp`.** On the REST API most routes check a permission alone, and the
  ones these need open more than their names say (`MEETING_READ` sends Outlook invites;
  `BOARD_UPDATE` deletes a status). An API key may carry them and gets nothing for them on
  `/api/v1` (`MCP_MASK` in `api-key-scopes.ts`).
- **What was left unticked is not granted.** A change scope carries no reading: it needs its see scope
  beside it, the forms tick the two together where the person can see it, and the server refuses one
  without the other (`scope-pairs.ts`). A tool is offered only for its own scope by name.
- **A tool runs with its own scope only**, not everything the app holds (`actorFor`).
- **Three new tools, for MCP only**: `get_note`, `get_meeting` and `get_document`. The lists never
  returned a body, so a title was all an app could read. Each asks its REST route's own rule. They
  are not in `cosmosTools`, which would have handed them to Cosmo and to channel bots too.
- **Every record in a result is judged whole** (`lib/ai/whole-record.server.ts`), inside `executeTool`, so
  for the assistant and bots too. A title, a snippet or one page says nothing about a banner in the part left behind. A
  marked record keeps its ids, numbers and dates; the rest of a list is unaffected (§4.5 step 3).
- **Within some projects, there is nothing that belongs to none**: no notes, compliance controls,
  org-wide documents, or meetings under no project, whether the app or the agent policy sets the
  limit. The meeting rule is in `meeting-reader.ts`, so it now holds project-limited API keys and
  Cosmo under a project allowlist too.
- **An app never writes to anyone's Outlook or Teams.** `create_meeting` has no attendees or Teams
  option, and a meeting that is in someone's calendar can't be moved, renamed or cancelled.
  Cosmos's own notices (a ticket assigned, a comment) go out as for any edit.
- **Searching by meaning follows the agent policy domain by domain.**
- **An app doesn't sign anything off** (`_sign-off.ts`). Scope and role would let it, as it acts for
  someone who could, but others read those statuses as a person's judgement. Refused: a change
  request approved, rejected or implemented; a deliverable accepted, rejected or sent back; a risk
  mitigated or closed; any compliance status, which is stored with an assessor's name. A change
  request or deliverable once decided, or a closed risk, can't be edited by an app at all. Left
  alone, as progress or plain facts: tickets, sprints, milestones, objectives, key results and their
  check-ins, goals, KPIs, blockers (resolved can be reopened by anyone), meetings, and draft time.
  Not offered at all: completing a sprint, closing a ceremony, feedback status, submitting or
  approving time. `sign-off.db.test.ts` lists every write tool with its reason, and a new one fails
  until it has one.
- **The audit log keeps how long a note's, meeting's or ceremony's words were, not the words**, for
  the assistant as well: people who read the log can't all open those.
- **Edits to work-item and register comments are recorded from 2.599.0** (`editedAt`). Earlier ones were not.
- Opening and closing a ceremony stay in Cosmos: they are the facilitator's, in the room.

## 7. What an app can only ask for (§4.6, BROWSER mode)

- **Two scopes, `destructive:ask` and `access:ask`, that no API key can hold**: a key on a server
  has nobody to ask, and the REST API has no approval step. They replace `items:delete` here.
- **Bulk edits always ask**, whatever their size, rather than only past 25 items. One rule.
- **What is approved is ids.** A bulk change's query is resolved when the app asks; if it finds
  other items when the person approves, it is refused, and what runs is the ids, not the query.
- **A request is read once, by the executor's own parser** (`approval-args.ts`), and that reading is
  what is stored, shown, hashed and run. The executor takes "me", "None" and an id in capitals; a
  page that read them its own way would have people approve words that aren't what happens. What
  the page can't name, it can't approve. A table test works the words out from the database.
- **The page hashes what it shows**, and the answer carries the hash, so a title edited while the
  person was reading sends them back to read again.
- **Targets are resolved as the app and named as the person.** What they can't open is listed as
  something they can't open.
- **A person's sign-in address is on its own line, apart from the name**: a display name is whatever
  its owner typed, someone else's address included. Addresses, unseen characters and ones that turn
  text around are taken out of the name, and names that read the same are said to be shared
  (`person-name.ts`). Cosmo's own confirmations use the same lookup and rows. A role change shows the role as it is, and a smaller one reads as a loss.
- **A label is made one way** (`label` in `person-name.ts`), which cleans each part before joining them;
  what shows a name takes only that type. A part with nothing to see leaves the whole unnamed, and
  what is unnamed can't be approved or confirmed.
- **A project's key is on its own line too**, apart from names that could hold another's. Those labelled
  lines are the protection; the checks on names only help, and a full table of lookalikes isn't worth it.
- **Each thing says where it is**, a note shows how it starts (all of it is hashed), and a delete says
  what goes with it. A test reads the cascades from the schema.
- **"Done" means something changed.** None changed is a failure; some skipped is "Partly done".
- **Approve wakes half a second after the page appears, changes or regains focus**, so a click or Enter meant
  for something else can't land on it.
- **Any app's call sweeps everyone's old requests**; there is no scheduler to hang it on.
- **BROWSER mode only.** No ELICIT or NONE, so no setting for it.
- **At most 10 requests wait at once and 20 an hour**, because a flood is how a bad one gets
  waved through. Requests are kept 7 days, sealed.
- **The app is told counts and ids, never text**: what it may read can change after an action runs.
- A meeting in someone's calendar can't be deleted this way either (§6).
