// src/lib/ai/executors/nango-read-allowlist.ts
//
// The endpoints `nango_proxy_read` may call, per Nango PROVIDER TYPE (e.g. "hubspot",
// the `provider` field of the org's connection — not the admin-chosen integration id).
// Anything not listed here is refused. Some provider APIs change data on a GET, so
// every entry is reviewed by hand before it is added.
//
// Rules for adding a provider:
//   - each path is a documented read-only GET in the provider's API reference
//     (cite the page next to the entry);
//   - the provider's Nango proxy base URL is fixed (no value taken from the
//     connection config, such as a user-typed subdomain), so the upstream host is
//     never chosen by the person who connected it;
//   - check whether the listed endpoints send redirects; the broker follows them and
//     the app cannot turn that off;
//   - Nango must not be turned on in a deployment until the broker acceptance in
//     scripts/acceptance/nango-acceptance.mts passes for that provider.
//
// Rules are data, not regexes: a path is a list of segments, each a literal, a
// bounded id, or one of a fixed set. Query params are listed by name with a type.

/** One path segment: a literal, a bounded id, or one of a fixed set. */
export type Seg = string | { id: "numeric" | "slug" } | { oneOf: readonly string[] };

/** The type of one query parameter. Every kind is size-bounded. */
export type ParamSpec =
  | { kind: "int"; min: number; max: number }
  | { kind: "bool" }
  | { kind: "token"; max: number }
  | { kind: "tokenList"; maxItems: number; itemMax: number }
  | { kind: "cursor"; max: number };

export interface ReadRule {
  path: readonly Seg[];
  params?: Readonly<Record<string, ParamSpec>>;
}

export type ReadAllowlist = Readonly<Record<string, readonly ReadRule[]>>;

/** Build a null-prototype record, so lookups never hit Object.prototype keys. */
function table<T>(entries: Record<string, T>): Readonly<Record<string, T>> {
  return Object.freeze(Object.assign(Object.create(null) as Record<string, T>, entries));
}

const HUBSPOT_OBJECTS = { oneOf: ["contacts", "companies", "deals", "tickets"] } as const;
const PAGE = { kind: "int", min: 1, max: 100 } as const;
const AFTER = { kind: "cursor", max: 128 } as const;
const ARCHIVED = { kind: "bool" } as const;
const PROPERTIES = { kind: "tokenList", maxItems: 50, itemMax: 64 } as const;
const ASSOCIATIONS = { kind: "tokenList", maxItems: 10, itemMax: 64 } as const;

export const NANGO_READ_ALLOWLIST: ReadAllowlist = table<readonly ReadRule[]>({
  // HubSpot CRM v3. Base URL is fixed (api.hubapi.com). All read-only GETs:
  // https://developers.hubspot.com/docs/api-reference/legacy/crm/objects/contacts/guide
  // (and the companies / deals / tickets / owners / properties guides alongside it).
  hubspot: [
    {
      path: ["crm", "v3", "objects", HUBSPOT_OBJECTS],
      params: table({ limit: PAGE, after: AFTER, properties: PROPERTIES, archived: ARCHIVED }),
    },
    {
      path: ["crm", "v3", "objects", HUBSPOT_OBJECTS, { id: "numeric" }],
      params: table({ properties: PROPERTIES, associations: ASSOCIATIONS, archived: ARCHIVED }),
    },
    {
      path: ["crm", "v3", "owners"],
      params: table({ limit: PAGE, after: AFTER, archived: ARCHIVED }),
    },
    { path: ["crm", "v3", "owners", { id: "numeric" }] },
    {
      path: ["crm", "v3", "properties", HUBSPOT_OBJECTS],
      params: table({ archived: ARCHIVED }),
    },
  ],
});

/**
 * Read endpoint grammar: one or more `/segment`, each of unreserved URL characters
 * only. No `?`, `#`, `;`, `%`, `+`, spaces, empty segments or a trailing slash, so
 * nothing is left for the broker or provider to decode differently.
 */
const STRICT_ENDPOINT = /^(\/[A-Za-z0-9._~-]+)+$/;

export function isStrictReadEndpoint(endpoint: string): boolean {
  if (!STRICT_ENDPOINT.test(endpoint)) return false;
  return endpoint
    .slice(1)
    .split("/")
    .every((seg) => seg !== "." && seg !== "..");
}

const NUMERIC = /^[0-9]{1,20}$/;
const SLUG = /^[A-Za-z0-9_-]{1,64}$/;

function segMatches(rule: Seg, seg: string): boolean {
  if (typeof rule === "string") return rule === seg;
  if ("id" in rule) return rule.id === "numeric" ? NUMERIC.test(seg) : SLUG.test(seg);
  return rule.oneOf.includes(seg);
}

/** The first rule of `rules` whose path matches `endpoint` exactly, or undefined. */
export function matchRule(rules: readonly ReadRule[], endpoint: string): ReadRule | undefined {
  const segs = endpoint.slice(1).split("/");
  return rules.find(
    (r) => r.path.length === segs.length && r.path.every((s, i) => segMatches(s, segs[i])),
  );
}

/** The rules for a provider type, own keys only. */
export function rulesFor(list: ReadAllowlist, providerType: string): readonly ReadRule[] | undefined {
  return Object.hasOwn(list, providerType) ? list[providerType] : undefined;
}

/** Does `endpoint` match a rule of any provider in `list`? (cheap pre-check, no I/O) */
export function matchesAnyProvider(list: ReadAllowlist, endpoint: string): boolean {
  return Object.keys(list).some((p) => matchRule(list[p], endpoint) !== undefined);
}

const TOKEN_CHARS = /^[A-Za-z0-9_-]+$/;
const CURSOR_CHARS = /^[A-Za-z0-9_=-]+$/;
const DIGITS = /^[0-9]{1,15}$/;

function checkValue(spec: ParamSpec, v: unknown): string | null {
  switch (spec.kind) {
    case "int": {
      let n: number;
      if (typeof v === "number") n = v;
      else if (typeof v === "string" && DIGITS.test(v)) n = Number(v);
      else return null;
      if (!Number.isInteger(n) || n < spec.min || n > spec.max) return null;
      return String(n);
    }
    case "bool":
      if (v === true || v === "true") return "true";
      if (v === false || v === "false") return "false";
      return null;
    case "token":
      return typeof v === "string" && v.length <= spec.max && TOKEN_CHARS.test(v) ? v : null;
    case "tokenList": {
      if (!Array.isArray(v) || v.length === 0 || v.length > spec.maxItems) return null;
      for (const item of v) {
        if (typeof item !== "string" || item.length > spec.itemMax || !TOKEN_CHARS.test(item)) return null;
      }
      return v.join(",");
    }
    case "cursor": {
      if (typeof v !== "string") return null;
      // Paging cursors are often shown URL-encoded (`...%3D%3D`); accept exactly
      // that escape for '=' and refuse any other '%'.
      const decoded = v.replace(/%3D/gi, "=");
      if (decoded.length > spec.max || !CURSOR_CHARS.test(decoded)) return null;
      return decoded;
    }
    default:
      return null;
  }
}

export type ParamsCheck = { ok: true; params: Record<string, string> } | { ok: false; reason: "shape" | "override" | "unknown" | "value" };

/**
 * Validate the model's `params` against a rule and rebuild them as a fresh record of
 * strings. Any key naming an HTTP method (e.g. `_method`, `x-http-method-override`)
 * is refused even if a rule lists it.
 */
export function checkReadParams(rule: ReadRule, raw: unknown): ParamsCheck {
  if (raw === undefined || raw === null) return { ok: true, params: {} };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "shape" };
  const out: Record<string, string> = {};
  const allowed = rule.params;
  for (const key of Object.keys(raw)) {
    if (/method/i.test(key)) return { ok: false, reason: "override" };
    if (!allowed || !Object.hasOwn(allowed, key)) return { ok: false, reason: "unknown" };
    const value = checkValue(allowed[key], (raw as Record<string, unknown>)[key]);
    if (value === null) return { ok: false, reason: "value" };
    out[key] = value;
  }
  return { ok: true, params: out };
}
