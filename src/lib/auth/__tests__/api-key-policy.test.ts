import { describe, it, expect } from "vitest";
import { Permission, RolePermissions } from "@/lib/rbac/permissions";
import { API_KEY_SCOPES } from "@/lib/auth/api-key-scopes";
import {
  API_KEY_LIMITS,
  expiryRefusal,
  latestExpiryWithoutManage,
  defaultExpiryDate,
  effectiveExpiry,
  keyInactiveReason,
  keyLapsedFor,
  KEY_INACTIVE_TEXT,
  MINT_REFUSAL_TEXT,
  mayHoldApiKeys,
  mayManageOwnApiKeys,
  managesAllApiKeys,
  refusedScopes,
  scopeGrantable,
  scopeRefusal,
  scopeVerdicts,
  BLOCKABLE_KEY_ROLES,
  roleBlockedFromKeys,
} from "@/lib/auth/api-key-policy";
import { BLOCKABLE_ROLES, updateApiKeyPolicy } from "@/app/api/v1/orgs/[orgId]/api-keys/policy/route.contract";

const ROLES = ["OWNER", "ADMIN", "BILLING_ADMIN", "MEMBER", "VIEWER", "GUEST"] as const;
const perms = (role: (typeof ROLES)[number]) => RolePermissions[role];

describe("API_KEY_CREATE", () => {
  it("is bit 129 and no other permission shares it", () => {
    expect(Permission.API_KEY_CREATE).toBe(1n << 129n);
    const sharing = Object.entries(Permission).filter(([, bit]) => bit === Permission.API_KEY_CREATE);
    expect(sharing.map(([k]) => k)).toEqual(["API_KEY_CREATE"]);
  });

  it("every role but GUEST holds it; only OWNER and ADMIN also manage every key", () => {
    const holds = Object.fromEntries(ROLES.map((r) => [r, [
      (perms(r) & Permission.API_KEY_CREATE) !== 0n,
      managesAllApiKeys(perms(r)),
    ]]));
    expect(holds).toEqual({
      OWNER: [true, true],
      ADMIN: [true, true],
      BILLING_ADMIN: [true, false],
      MEMBER: [true, false],
      VIEWER: [true, false],
      GUEST: [false, false],
    });
  });
});

type Role = (typeof ROLES)[number];
/** A creator holding exactly their role's permissions. */
const as = (role: Role, permissions: bigint = perms(role)) => ({ permissions, role });
const policy = (o: { on?: boolean; blocked?: Role[] } = {}) => ({ memberApiKeysEnabled: o.on ?? true, blockedRoles: o.blocked ?? [] });
/** Every subset of the blockable roles, the empty one first. */
const BLOCKED_SETS: (typeof BLOCKABLE_KEY_ROLES)[number][][] = BLOCKABLE_KEY_ROLES.reduce<(typeof BLOCKABLE_KEY_ROLES)[number][][]>(
  (sets, r) => [...sets, ...sets.map((s) => [...s, r])],
  [[]],
);

describe("mayHoldApiKeys: the one rule for minting AND for a key authenticating", () => {
  const on = policy();
  const off = policy({ on: false });

  it("with the switch on and no role blocked, anyone holding CREATE or MANAGE", () => {
    expect(ROLES.filter((r) => mayHoldApiKeys(as(r), on))).toEqual(["OWNER", "ADMIN", "BILLING_ADMIN", "MEMBER", "VIEWER"]);
  });

  it("with the switch off, only MANAGE holders", () => {
    expect(ROLES.filter((r) => mayHoldApiKeys(as(r), off))).toEqual(["OWNER", "ADMIN"]);
  });

  it("MANAGE alone is enough, and CREATE alone only while the switch is on", () => {
    expect(mayHoldApiKeys(as("MEMBER", Permission.API_KEY_MANAGE), off)).toBe(true);
    expect(mayHoldApiKeys(as("MEMBER", Permission.API_KEY_CREATE), on)).toBe(true);
    expect(mayHoldApiKeys(as("MEMBER", Permission.API_KEY_CREATE), off)).toBe(false);
    expect(mayHoldApiKeys(as("MEMBER", 0n), on)).toBe(false);
  });

  it("a blocked role may not hold keys; the others are untouched", () => {
    expect(ROLES.filter((r) => mayHoldApiKeys(as(r), policy({ blocked: ["VIEWER"] })))).toEqual(["OWNER", "ADMIN", "BILLING_ADMIN", "MEMBER"]);
    expect(ROLES.filter((r) => mayHoldApiKeys(as(r), policy({ blocked: ["BILLING_ADMIN", "MEMBER", "VIEWER", "GUEST"] })))).toEqual(["OWNER", "ADMIN"]);
  });

  it("a key's masked permissions never qualify: no scope carries an API_KEY bit", async () => {
    const { scopeMask } = await import("@/lib/auth/api-key-scopes");
    const all = scopeMask([...API_KEY_SCOPES]);
    expect(all & (Permission.API_KEY_CREATE | Permission.API_KEY_MANAGE)).toBe(0n);
  });

  it("listing and revoking your own keys doesn't depend on the switch", () => {
    expect(ROLES.filter((r) => mayManageOwnApiKeys(perms(r)))).toEqual(["OWNER", "ADMIN", "BILLING_ADMIN", "MEMBER", "VIEWER"]);
  });
});

describe("keyInactiveReason: the one rule the verifier, the key list and minting share", () => {
  const now = new Date("2026-11-13T12:00:00Z");
  const made = new Date("2026-11-01T12:00:00Z");
  const IDP = "00000000-0000-4000-8000-0000000000aa";
  const OTHER_IDP = "00000000-0000-4000-8000-0000000000bb";
  const standing = (
    creator: { permissions: bigint; role: Role } | null,
    o: { on?: boolean; idp?: string | null; blocked?: Role[] } = {},
  ) => ({
    creator,
    policy: policy(o),
    requiredIdpConnId: o.idp ?? null,
  });
  const key = (o: { createdAt?: Date; expiresAt?: Date | null; idpConnId?: string | null } = {}) => ({
    createdAt: o.createdAt ?? made,
    expiresAt: o.expiresAt ?? null,
    idpConnId: o.idpConnId ?? null,
  });

  it("agrees with mayHoldApiKeys for every role, every set of blocked roles, switch on and off, with no single sign-on", () => {
    let checked = 0;
    for (const role of ROLES) {
      for (const on of [true, false]) {
        for (const blocked of BLOCKED_SETS) {
          const works = keyInactiveReason(standing(as(role), { on, blocked }), key(), now) === null;
          expect(works, `${role} on=${on} blocked=${blocked.join("+")}`).toBe(mayHoldApiKeys(as(role), policy({ on, blocked })));
          checked++;
        }
      }
    }
    expect(checked).toBe(ROLES.length * 2 * 16);
  });

  it("names why: creator gone, expired, role, switch off, role blocked, lapsed", () => {
    expect(keyInactiveReason(standing(null), key(), now)).toBe("creator_gone");
    expect(keyInactiveReason(standing(as("MEMBER")), key({ expiresAt: new Date("2026-11-12T00:00:00Z") }), now)).toBe("expired");
    expect(keyInactiveReason(standing(as("GUEST")), key(), now)).toBe("role");
    expect(keyInactiveReason(standing(as("MEMBER"), { on: false }), key(), now)).toBe("switch_off");
    expect(keyInactiveReason(standing(as("MEMBER"), { blocked: ["MEMBER"] }), key(), now)).toBe("role_blocked");
    expect(keyInactiveReason(standing(as("MEMBER")), key({ createdAt: new Date("2025-10-01T00:00:00Z") }), now)).toBe("lapsed");
    // Control: the same member's fresh key works.
    expect(keyInactiveReason(standing(as("MEMBER")), key(), now)).toBeNull();
  });

  it("each blockable role is role_blocked when listed, and works with an empty list", () => {
    const withCreate = (r: Role) => as(r, perms(r) | Permission.API_KEY_CREATE); // GUEST via a work role
    for (const role of BLOCKABLE_KEY_ROLES) {
      expect(keyInactiveReason(standing(withCreate(role), { blocked: [role] }), key(), now), role).toBe("role_blocked");
      expect(keyInactiveReason(standing(withCreate(role), { blocked: [] }), key(), now), role).toBeNull();
      // Blocking another role leaves this one alone.
      const others = BLOCKABLE_KEY_ROLES.filter((r) => r !== role);
      expect(keyInactiveReason(standing(withCreate(role), { blocked: others }), key(), now), role).toBeNull();
    }
  });

  it("checks in order: role, then switch off, then role blocked, then lapsed", () => {
    const old = key({ createdAt: new Date("2025-10-01T00:00:00Z") });
    expect(keyInactiveReason(standing(as("GUEST"), { on: false, blocked: ["GUEST"] }), old, now)).toBe("role");
    expect(keyInactiveReason(standing(as("MEMBER"), { on: false, blocked: ["MEMBER"] }), old, now)).toBe("switch_off");
    expect(keyInactiveReason(standing(as("MEMBER"), { blocked: ["MEMBER"] }), old, now)).toBe("role_blocked");
    expect(keyInactiveReason(standing(as("MEMBER"), { blocked: ["MEMBER"], idp: IDP }), key(), now)).toBe("role_blocked");
  });

  it("a block beats a work role's API_KEY_CREATE: a blocked viewer given it is still blocked", () => {
    const viewerWithGrant = as("VIEWER", perms("VIEWER") | Permission.API_KEY_CREATE);
    expect(keyInactiveReason(standing(viewerWithGrant, { blocked: ["VIEWER"] }), key(), now)).toBe("role_blocked");
    const guestWithGrant = as("GUEST", perms("GUEST") | Permission.API_KEY_CREATE);
    expect(keyInactiveReason(standing(guestWithGrant, { blocked: ["GUEST"] }), key(), now)).toBe("role_blocked");
    // Control: unblocked, the guest's grant is what lets their key work.
    expect(keyInactiveReason(standing(guestWithGrant), key(), now)).toBeNull();
  });

  it("a key admin (API_KEY_MANAGE) is never role_blocked, even when their role is listed", () => {
    for (const role of BLOCKABLE_KEY_ROLES) {
      const keyAdmin = as(role, perms(role) | Permission.API_KEY_MANAGE); // a work role made them one
      expect(keyInactiveReason(standing(keyAdmin, { blocked: [role] }), key(), now), role).toBeNull();
    }
  });

  it("OWNER and ADMIN can't be blocked, even written into the list and without API_KEY_MANAGE", () => {
    for (const role of ["OWNER", "ADMIN"] as const) {
      // An org deny rule removed their API_KEY_MANAGE, so they are judged as a member would be.
      const restricted = as(role, perms(role) & ~Permission.API_KEY_MANAGE);
      expect(keyInactiveReason(standing(restricted, { blocked: [role] }), key(), now), role).toBeNull();
      expect(roleBlockedFromKeys(role, policy({ blocked: [role] })), role).toBe(false);
    }
  });

  it("where single sign-on is required, a member's key works only if made through that IdP", () => {
    const sso = standing(as("MEMBER"), { idp: IDP });
    expect(keyInactiveReason(sso, key({ idpConnId: IDP }), now)).toBeNull();
    // No recorded IdP fails closed, and so does another IdP's.
    expect(keyInactiveReason(sso, key({ idpConnId: null }), now)).toBe("sso");
    expect(keyInactiveReason(sso, key({ idpConnId: OTHER_IDP }), now)).toBe("sso");
    // Control: the same key with no requirement works, so turning it off restores it.
    expect(keyInactiveReason(standing(as("MEMBER")), key({ idpConnId: null }), now)).toBeNull();
  });

  it("a creator who manages keys is not held to single sign-on, the switch or the 366 days", () => {
    for (const role of ["OWNER", "ADMIN"] as const) {
      expect(keyInactiveReason(standing(as(role), { idp: IDP, on: false }), key({ createdAt: new Date("2024-01-01T00:00:00Z") }), now)).toBeNull();
    }
    // But expiry and membership still bind them.
    expect(keyInactiveReason(standing(as("ADMIN")), key({ expiresAt: new Date("2026-11-12T00:00:00Z") }), now)).toBe("expired");
    expect(keyInactiveReason(standing(null, { idp: IDP }), key({ idpConnId: IDP }), now)).toBe("creator_gone");
  });

  it("an owner whose API_KEY_MANAGE a restriction removes is held to the member rules", () => {
    const restricted = as("OWNER", perms("OWNER") & ~Permission.API_KEY_MANAGE);
    expect(keyInactiveReason(standing(restricted, { idp: IDP }), key(), now)).toBe("sso");
    expect(keyInactiveReason(standing(restricted), key({ createdAt: new Date("2025-10-01T00:00:00Z") }), now)).toBe("lapsed");
  });

  it("every reason has words for the key list and for the create form", () => {
    for (const r of ["creator_gone", "expired", "role", "switch_off", "role_blocked", "lapsed", "sso"] as const) {
      expect(KEY_INACTIVE_TEXT[r]).toMatch(/^Not active: /);
      expect(MINT_REFUSAL_TEXT[r].length).toBeGreaterThan(10);
    }
  });
});

describe("the policy route's body", () => {
  const body = updateApiKeyPolicy.request.body;

  it("offers exactly the roles the rules can block", () => {
    expect([...BLOCKABLE_ROLES]).toEqual([...BLOCKABLE_KEY_ROLES]);
  });

  const expected = { memberApiKeysEnabled: true, blockedRoles: [] };

  it("takes the switch and any set of the four blockable roles", () => {
    expect(body.safeParse({ memberApiKeysEnabled: true, blockedRoles: [], expected }).success).toBe(true);
    expect(body.safeParse({ memberApiKeysEnabled: false, blockedRoles: ["BILLING_ADMIN", "MEMBER", "VIEWER", "GUEST"], expected }).success).toBe(true);
  });

  it("refuses OWNER, ADMIN, unknown roles, duplicates, and a missing field", () => {
    for (const blockedRoles of [["OWNER"], ["ADMIN"], ["VIEWER", "ADMIN"], ["NOBODY"], ["viewer"], ["VIEWER", "VIEWER"]]) {
      expect(body.safeParse({ memberApiKeysEnabled: true, blockedRoles, expected }).success, blockedRoles.join()).toBe(false);
    }
    expect(body.safeParse({ memberApiKeysEnabled: true, expected }).success).toBe(false);
    expect(body.safeParse({ blockedRoles: [], expected }).success).toBe(false);
    // The policy the form was built on is required: without it a stale form could undo a newer save.
    expect(body.safeParse({ memberApiKeysEnabled: true, blockedRoles: [] }).success).toBe(false);
  });
});

describe("scopeGrantable, against the real role masks", () => {
  // The whole table, so any change to a role or a scope mask shows up here as
  // a reviewed diff rather than silently widening what a key may carry.
  const Y = true, N = false;
  const expected: Record<(typeof ROLES)[number], Record<(typeof API_KEY_SCOPES)[number], boolean>> = {
    OWNER:         { read: Y, "items:write": Y, "items:delete": Y, "planning:write": Y, "documents:write": Y, "time:read": Y, "time:write": Y, "members:read": Y, "webhooks:manage": Y, "audit:read": Y, "rules:run": Y, "projects:create": Y, "notes:read": Y, "notes:write": Y, "program:read": Y, "program:write": Y, mcp: Y },
    ADMIN:         { read: Y, "items:write": Y, "items:delete": Y, "planning:write": Y, "documents:write": Y, "time:read": Y, "time:write": Y, "members:read": Y, "webhooks:manage": Y, "audit:read": Y, "rules:run": Y, "projects:create": Y, "notes:read": Y, "notes:write": Y, "program:read": Y, "program:write": Y, mcp: Y },
    BILLING_ADMIN: { read: Y, "items:write": N, "items:delete": N, "planning:write": N, "documents:write": N, "time:read": Y, "time:write": N, "members:read": Y, "webhooks:manage": N, "audit:read": N, "rules:run": N, "projects:create": N, "notes:read": N, "notes:write": N, "program:read": N, "program:write": N, mcp: Y },
    MEMBER:        { read: Y, "items:write": Y, "items:delete": N, "planning:write": Y, "documents:write": Y, "time:read": Y, "time:write": Y, "members:read": Y, "webhooks:manage": N, "audit:read": N, "rules:run": N, "projects:create": N, "notes:read": Y, "notes:write": Y, "program:read": Y, "program:write": Y, mcp: Y },
    VIEWER:        { read: Y, "items:write": N, "items:delete": N, "planning:write": N, "documents:write": N, "time:read": Y, "time:write": N, "members:read": Y, "webhooks:manage": N, "audit:read": N, "rules:run": N, "projects:create": N, "notes:read": Y, "notes:write": N, "program:read": Y, "program:write": N, mcp: Y },
    // GUEST can't mint at all (no API_KEY_CREATE); the row is here so a future
    // grant of the bit is reviewed against what it would let a key carry.
    GUEST:         { read: Y, "items:write": Y, "items:delete": N, "planning:write": N, "documents:write": N, "time:read": N, "time:write": N, "members:read": Y, "webhooks:manage": N, "audit:read": N, "rules:run": N, "projects:create": N, "notes:read": N, "notes:write": N, "program:read": N, "program:write": N, mcp: Y },
  };

  it.each(ROLES)("%s", (role) => {
    const actual = Object.fromEntries(API_KEY_SCOPES.map((s) => [s, scopeGrantable(perms(role), s)]));
    expect(actual).toEqual(expected[role]);
  });

  it("the brief's member example holds", () => {
    const m = perms("MEMBER");
    for (const s of ["read", "items:write", "planning:write", "time:read", "time:write", "documents:write"] as const) {
      expect(scopeGrantable(m, s)).toBe(true);
    }
    expect(refusedScopes(m, ["read", "items:delete", "webhooks:manage", "audit:read", "rules:run"])).toEqual([
      "items:delete", "webhooks:manage", "audit:read", "rules:run",
    ]);
  });

  it("a scope whose only overlap with the person is a READ bit is refused", () => {
    // items:write includes PROJECT_READ, which every role holds; a VIEWER holds
    // nothing else of it, so the scope would give their key nothing it's named for.
    expect(perms("VIEWER") & Permission.PROJECT_READ).not.toBe(0n);
    expect(scopeGrantable(perms("VIEWER"), "items:write")).toBe(false);
  });

  it("time:write needs a bit that logs time: TIME_READ, which it also carries, is not enough", () => {
    expect(scopeGrantable(Permission.TIME_READ, "time:write")).toBe(false);
    expect(scopeGrantable(Permission.TIME_READ, "time:read")).toBe(true);
    expect(scopeGrantable(Permission.TIME_READ | Permission.TIME_CREATE, "time:write")).toBe(true);
    expect(scopeGrantable(Permission.TIME_READ | Permission.TIME_UPDATE, "time:write")).toBe(true);
  });

  it("`read` needs only one of its bits; nothing at all is refused", () => {
    expect(scopeGrantable(Permission.PROJECT_READ, "read")).toBe(true);
    expect(scopeGrantable(0n, "read")).toBe(false);
  });

  it("refusals give a short reason, and the form's verdicts come from the same function", () => {
    expect(scopeRefusal(perms("MEMBER"), "items:delete")).toBe("Your role can't delete work items.");
    expect(scopeRefusal(perms("MEMBER"), "items:write")).toBeNull();
    const verdicts = scopeVerdicts(perms("MEMBER"));
    expect(verdicts.map((v) => v.scope)).toEqual([...API_KEY_SCOPES]);
    for (const v of verdicts) expect(v.refusal).toBe(scopeRefusal(perms("MEMBER"), v.scope));
  });
});

describe("expiry", () => {
  const now = new Date("2026-03-01T12:00:00Z");
  const days = (n: number) => new Date(now.getTime() + n * 86_400_000);

  it("someone without MANAGE must choose a date, in the future, at most 366 days ahead", () => {
    expect(expiryRefusal(null, false, now)).toBe("Choose when this key expires.");
    expect(expiryRefusal(days(-1), false, now)).toBe("Choose an expiry date in the future.");
    expect(expiryRefusal(now, false, now)).toBe("Choose an expiry date in the future.");
    expect(expiryRefusal(days(366), false, now)).toBeNull();
    expect(expiryRefusal(latestExpiryWithoutManage(now), false, now)).toBeNull();
    expect(expiryRefusal(new Date(latestExpiryWithoutManage(now).getTime() + 1), false, now)).toMatch(/at most 366 days/);
    expect(expiryRefusal(days(368), false, now)).toMatch(/at most 366 days/);
  });

  it("a MANAGE holder may choose no expiry or a later one, but not a past one", () => {
    expect(expiryRefusal(null, true, now)).toBeNull();
    expect(expiryRefusal(days(800), true, now)).toBeNull();
    expect(expiryRefusal(days(-1), true, now)).toBe("Choose an expiry date in the future.");
  });

  it("an unparseable date is refused", () => {
    expect(expiryRefusal(new Date("nope"), true, now)).toBe("That expiry date isn't valid.");
  });

  it("a key outlives its creator once they can't manage keys: at the end of the UTC day 366 days after it was made", () => {
    const member = RolePermissions.MEMBER;
    const admin = RolePermissions.ADMIN;
    const made = new Date("2025-03-01T12:00:00Z");
    expect(keyLapsedFor(member, made, new Date("2026-03-02T23:59:59.999Z"))).toBe(false);
    expect(keyLapsedFor(member, made, new Date("2026-03-03T00:00:00.000Z"))).toBe(true);
    // Someone who manages keys may hold one of any age.
    expect(keyLapsedFor(admin, made, new Date("2030-01-01T00:00:00Z"))).toBe(false);
    // A key made today is never cut short by the rule.
    expect(keyLapsedFor(member, now, days(366))).toBe(false);
  });

  it("the key list's expiry is when the key really stops, the same instant keyLapsedFor switches it off", () => {
    const member = RolePermissions.MEMBER;
    const admin = RolePermissions.ADMIN;
    const made = new Date("2025-03-01T10:00:00Z");
    const cap = effectiveExpiry(member, made, null)!;
    expect(cap.toISOString()).toBe("2026-03-02T23:59:59.999Z");
    // The list and the rule agree on the very instant.
    expect(keyLapsedFor(member, made, cap)).toBe(false);
    expect(keyLapsedFor(member, made, new Date(cap.getTime() + 1))).toBe(true);
    // An earlier expiry of its own stands; a later one is cut to the cap.
    const soon = new Date("2025-06-01T00:00:00Z");
    expect(effectiveExpiry(member, made, soon)).toEqual(soon);
    expect(effectiveExpiry(member, made, new Date("2027-01-01T00:00:00Z"))).toEqual(cap);
    // Someone who manages keys: exactly what was set, never-expiring included.
    expect(effectiveExpiry(admin, made, null)).toBeNull();
    expect(effectiveExpiry(admin, made, soon)).toEqual(soon);
  });

  it("the latest date is the end of the UTC day 366 days on; the form starts at 90 days", () => {
    expect(latestExpiryWithoutManage(now).toISOString()).toBe("2027-03-02T23:59:59.999Z");
    expect(defaultExpiryDate(now)).toBe("2026-05-30");
    expect(API_KEY_LIMITS).toEqual({ maxActivePerCreator: 20, maxDaysWithoutManage: 366, defaultDays: 90 });
  });
});
