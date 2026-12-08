// scripts/acceptance/nango-acceptance.mts
//
// Docker acceptance for the Nango commercial-only connector breadth phase. Run with
// the `nango` profile UP and NANGO_HOST/NANGO_SECRET_KEY pointed at the live server:
//   NANGO_HOST=http://localhost:3013 NANGO_SECRET_KEY=<dev secret> \
//     node_modules/.bin/tsx scripts/acceptance/nango-acceptance.mts
//
// It exercises the REAL app-side code (the wrapper + the executor + the connector
// registry gov-block) against the LIVE in-boundary Nango server — no mocks. It proves:
//   1. the wrapper REACHES Nango (a real listConnections round-trip succeeds);
//   2. the 4-layer gov-block (tool-list L1, dispatch L2, executor L3 — L4 is the HTTP
//      route, proved separately by curl in the acceptance shell);
//   3. the commercial path gets the tools + dispatch routes to the executor;
//   4. the read path against a real connection, when one is given (step 6).
// Exits NON-ZERO on any failure (no fake-green).
//
// ACTIVATION GATE: do not turn Nango on in a deployment until step 6 has passed for
// each provider on the read allowlist (src/lib/ai/executors/nango-read-allowlist.ts).
// Step 6 needs a real test account connected through the app's Connect flow:
//   NANGO_ACCEPT_ORG_ID=<org uuid that connected it>  NANGO_ACCEPT_KEY=<integration id>
//   NANGO_ACCEPT_OTHER_ORG_ID=<a second org uuid with NO connection under that key>
// Without them step 6 reports SKIPPED, which does NOT satisfy the gate.

import { listConnections, nangoEnabled, resolveOrgConnection } from "@/lib/integrations/nango";
import { executeNangoTool } from "@/lib/ai/executors/nango";
import { connectorToolDefs, connectorToolNames, executeConnectorTool } from "@/lib/ai/connectors/index";
import { Permission } from "@/lib/rbac/permissions";
import type { AuthContext } from "@/lib/rbac/check";

// Dispatch needs the caller (a member with CHAT_USE) and the offered tool names.
const caller = (orgId: string, userId: string) =>
  ({ orgId, userId, orgRole: "MEMBER", permissions: Permission.CHAT_USE, basePermissions: Permission.CHAT_USE, abacRules: [] }) as unknown as AuthContext;

let failures = 0;
// Set when step 6 (the activation gate) did not run.
let gateSkipped = false;
function check(name: string, cond: boolean, detail = "") {
  const ok = cond ? "PASS" : "FAIL";
  if (!cond) failures++;
  console.log(`  [${ok}] ${name}${detail ? ` — ${detail}` : ""}`);
}

async function main() {
  console.log("\n=== Nango Docker acceptance (live server, real app code) ===\n");
  console.log(`NANGO_HOST=${process.env.NANGO_HOST}  NANGO_SECRET_KEY=${process.env.NANGO_SECRET_KEY ? "<set, not printed>" : "<UNSET>"}`);
  check("nangoEnabled() is true (host + key configured)", nangoEnabled());

  // ── 1. The wrapper REACHES the live Nango server ──────────────────────────────
  console.log("\n[1] Wrapper reaches Nango (real round-trip):");
  const list = await listConnections("acceptance-commercial-org");
  const reached = list !== null && typeof list === "object" && !("error" in (list as Record<string, unknown>));
  check("listConnections() returned a real (non-error) response from Nango", reached,
    reached ? `connections payload received` : `got: ${JSON.stringify(list)}`);

  // ── 2. gov-block LAYER 1: a gov tenant's tool list has NO nango_* tool ─────────
  console.log("\n[2] L1 — tool-list filter (the model never sees a commercial-only tool):");
  const govToolNames = connectorToolDefs("gov").map((t) => t.name);
  const commToolNames = connectorToolDefs("commercial").map((t) => t.name);
  const govHasNango = govToolNames.some((n) => n.startsWith("nango_"));
  const commHasNango = commToolNames.some((n) => n.startsWith("nango_"));
  check("gov connectorToolDefs('gov') has NO nango_* tool", !govHasNango, `gov tools: ${govToolNames.filter(n=>n.startsWith("nango_")).join(",") || "(none)"}`);
  check("commercial connectorToolDefs('commercial') HAS nango_* tools", commHasNango,
    `nango tools: ${commToolNames.filter((n) => n.startsWith("nango_")).join(", ")}`);
  check("gov connectorToolNames('gov') excludes nango_proxy_write", !connectorToolNames("gov").has("nango_proxy_write"));
  check("commercial connectorToolNames('commercial') includes nango_proxy_write", connectorToolNames("commercial").has("nango_proxy_write"));

  // ── 3. gov-block LAYER 2: dispatch hard-refuses a commercial-only tool for gov ─
  console.log("\n[3] L2 — dispatch refusal (executeConnectorTool):");
  let l2Refused = false;
  try {
    await executeConnectorTool("nango_proxy_write", { provider: "x", endpoint: "/y" }, { orgId: "o", userId: "u", tenantClass: "gov", auth: caller("o", "u"), offered: new Set(["nango_proxy_write"]) });
  } catch (e) {
    l2Refused = /commercial-only|not available to a gov tenant|D5/i.test((e as Error).message);
  }
  check("direct executeConnectorTool(nango_proxy_write, GOV ctx) THROWS", l2Refused);

  // ── 4. gov-block LAYER 3: the executor itself hard-refuses gov ─────────────────
  console.log("\n[4] L3 — executor hard-gate (executeNangoTool):");
  const l3 = (await executeNangoTool("nango_list_connections", {}, { orgId: "o", userId: "u", tenantClass: "gov" })) as { error?: string };
  check("executeNangoTool(..., GOV ctx) returns a commercial-only refusal", /commercial-only|not available/i.test(l3.error ?? ""), l3.error ?? "");
  const l3absent = (await executeNangoTool("nango_list_connections", {}, { orgId: "o", userId: "u" })) as { error?: string };
  check("executeNangoTool(..., class-ABSENT) fail-closes (refused)", /commercial-only|not available/i.test(l3absent.error ?? ""));

  // ── 5. commercial path: dispatch routes to the executor + reaches Nango ────────
  console.log("\n[5] Commercial path — dispatch routes to the executor (real Nango):");
  const commList = (await executeConnectorTool("nango_list_connections", {}, { orgId: "acceptance-commercial-org", userId: "u", tenantClass: "commercial", auth: caller("acceptance-commercial-org", "u"), offered: new Set(["nango_list_connections"]) }));
  const commReached = commList !== null && typeof commList === "object" && !("error" in (commList as Record<string, unknown>));
  check("commercial executeConnectorTool(nango_list_connections) reaches Nango (non-error)", commReached,
    commReached ? "ok" : JSON.stringify(commList));

  // ── 6. Read path against a real connection (the activation gate) ──────────────
  console.log("\n[6] Read path against a real connection (activation gate):");
  const acceptOrg = process.env.NANGO_ACCEPT_ORG_ID;
  const acceptKey = process.env.NANGO_ACCEPT_KEY;
  const otherOrg = process.env.NANGO_ACCEPT_OTHER_ORG_ID;
  if (!acceptOrg || !acceptKey || !otherOrg) {
    console.log("    SKIPPED: set NANGO_ACCEPT_ORG_ID, NANGO_ACCEPT_KEY and NANGO_ACCEPT_OTHER_ORG_ID.");
    console.log("    A skipped step 6 does not satisfy the activation gate.");
    gateSkipped = true;
  } else {
    // The pinned server accepts the end-user / integration / limit filters and
    // returns end_user on each row, so the org's own connection resolves.
    const conn = await resolveOrgConnection(acceptOrg, acceptKey);
    check("resolveOrgConnection finds the org's own Connect-flow connection", conn !== null, conn ? `provider type ${conn.provider}` : "no match");
    // Another org never resolves this org's connection under the same key.
    check("a second org resolves nothing under the same integration key", (await resolveOrgConnection(otherOrg, acceptKey)) === null);
    // A listed read reaches the provider (record the status; a provider redirect,
    // if any, shows up in the Nango server log for this request).
    const res = (await executeNangoTool(
      "nango_proxy_read",
      { provider: acceptKey, endpoint: "/crm/v3/owners", params: { limit: 1 } },
      { orgId: acceptOrg, userId: "acceptance", tenantClass: "commercial" },
    )) as { success?: boolean; status?: number; error?: string };
    check("a listed read returns a real response", res?.success === true, res?.error ?? `HTTP ${res?.status}`);
    // An unlisted read is refused before reaching the provider.
    const refused = (await executeNangoTool(
      "nango_proxy_read",
      { provider: acceptKey, endpoint: "/crm/v3/objects/contacts/batch/read" },
      { orgId: acceptOrg, userId: "acceptance", tenantClass: "commercial" },
    )) as { error?: string };
    check("an unlisted read is refused", /approved read list/.test(refused?.error ?? ""), refused?.error ?? "");
  }

  if (failures > 0) {
    console.log(`\n=== RESULT: ${failures} CHECK(S) FAILED ===\n`);
    process.exit(1);
  }
  if (gateSkipped) {
    // Exit 2: the checks that ran passed, but the activation gate was not met.
    console.log("\n=== RESULT: CHECKS PASSED, ACTIVATION GATE NOT MET (step 6 skipped) ===\n");
    process.exit(2);
  }
  console.log("\n=== RESULT: ALL CHECKS PASSED, ACTIVATION GATE MET ===\n");
  process.exit(0);
}

main().catch((e) => {
  console.error("acceptance script crashed:", e);
  process.exit(1);
});
