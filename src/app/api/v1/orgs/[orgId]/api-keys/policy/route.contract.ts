import { z } from "zod";
import { defineRoute } from "@/lib/openapi/contract";
import { Uuid } from "@/lib/openapi/schemas/common";

/**
 * The roles an org may stop from holding API keys. The same list as
 * `BLOCKABLE_KEY_ROLES` in src/lib/auth/api-key-policy.ts, written out here
 * because contract files stay pure (zod and lib/openapi only); a test holds
 * the two equal. OWNER and ADMIN are not on it: they manage keys.
 */
export const BLOCKABLE_ROLES = ["BILLING_ADMIN", "MEMBER", "VIEWER", "GUEST"] as const;

const KeyPolicyBody = z.object({
  /** "Members can create their own API keys": off, only key admins' keys work. */
  memberApiKeysEnabled: z.boolean(),
  /** The roles whose people may not hold keys. Empty: none. */
  blockedRoles: z
    .array(z.enum(BLOCKABLE_ROLES))
    .max(BLOCKABLE_ROLES.length)
    .refine((roles) => new Set(roles).size === roles.length, "List each role at most once"),
});

export const updateApiKeyPolicy = defineRoute({
  method: "put",
  path: "/orgs/{orgId}/api-keys/policy",
  operationId: "updateApiKeyPolicy",
  summary: "Choose who may hold API keys",
  description:
    "Replaces the org's API key policy: whether members may make their own keys, and which roles may not. "
    + "A blocked role's existing keys stop working until it is allowed again. Needs the security-manage "
    + "permission, from a browser session: no API key may call it.",
  tags: ["API keys"],
  stability: "internal",
  // No scope: every API key is refused at the gate.
  scopes: [],
  request: { params: z.object({ orgId: Uuid }), body: KeyPolicyBody },
  responses: { 200: KeyPolicyBody },
  errors: [400, 401, 403, 404],
});
