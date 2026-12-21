import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { sealSecret, openSecret } from "@/lib/crypto/vault";
import {
  isPinnedDirectoryTenant,
  microsoftTrustedDomains,
  normalizePartnerDomains,
  normalizePartnerTenants,
  resolveMicrosoftTenantPolicy,
} from "@/lib/auth/microsoft";

/**
 * Instance-level OAuth sign-in provider configuration, stored vault-sealed in
 * `AuthProviderConfig` and managed from the /admin UI — NOT from env vars. The
 * sign-in flow reads this at request time so an admin can rotate creds without
 * a redeploy, and nothing sensitive lives in plaintext.
 */
export type AuthProvider = "microsoft" | "google";

export interface ProviderCreds {
  clientId: string;
  clientSecret: string;
  /** Microsoft only: tenant segment of the authority ("common", a domain, or a
   *  directory id). Ignored for providers that don't use it. */
  tenant?: string | null;
  /** Microsoft only: domains whose member accounts' sign-in names may link an
   *  existing account (lib/auth/microsoft microsoftTrustedDomains). */
  trustedDomains?: string[] | null;
  /** Microsoft only: partner directory ids that may sign up with an invite
   *  besides the pinned tenant. Older code ignores (and on save, drops) it, which
   *  leaves sign-in pinned: the list can only widen, never be needed. */
  partnerTenants?: unknown;
  /** Microsoft only: domains whose addresses count for partner tokens only. */
  partnerDomains?: unknown;
}

export interface ProviderConfig {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  tenant: string | null;
  trustedDomains: string[];
  /** Read-normalized: a bad stored value reads as [] (fail closed). */
  partnerTenants: string[];
  partnerDomains: string[];
}

/** A save refused because the stored settings changed since the form loaded
 *  them (or the request carried no revision). The admin reloads and retries. */
export class StaleProviderConfigError extends Error {
  constructor() {
    super("The sign-in settings changed since this page loaded them. Reload the page and try again.");
    this.name = "StaleProviderConfigError";
  }
}

/** The revision a save must name: SHA-256 of the stored sealed value. Raw, so
 *  it exists even when the bundle can't be opened; changes on every save. */
export function providerRevision(secretEnc: string): string {
  return crypto.createHash("sha256").update(secretEnc).digest("hex");
}

/** Open a stored row into a config, or null when it can't be opened or lacks
 *  creds. Shared by the plain read and the sign-in's locked re-read. */
export function providerConfigFromRow(row: { enabled: boolean; secretEnc: string }): ProviderConfig | null {
  let bundle: ProviderCreds;
  try {
    bundle = JSON.parse(openSecret(row.secretEnc)) as ProviderCreds;
  } catch {
    return null;
  }
  if (!bundle.clientId || !bundle.clientSecret) return null;
  return {
    enabled: row.enabled,
    clientId: bundle.clientId,
    clientSecret: bundle.clientSecret,
    tenant: bundle.tenant ?? null,
    trustedDomains: bundle.trustedDomains ?? [],
    partnerTenants: normalizePartnerTenants(bundle.partnerTenants) ?? [],
    partnerDomains: normalizePartnerDomains(bundle.partnerDomains) ?? [],
  };
}

/** Read + unseal a provider's config, or null if unset/disabled-shaped/corrupt. */
export async function getProviderConfig(
  provider: AuthProvider,
): Promise<ProviderConfig | null> {
  const row = await prisma.authProviderConfig.findUnique({
    where: { provider },
    select: { enabled: true, secretEnc: true },
  });
  return row ? providerConfigFromRow(row) : null;
}

/** What a Microsoft save changed, non-secret only, for the audit log line. */
export interface MicrosoftBoundarySnapshot {
  tenant: string | null;
  partnerTenants: string[];
  partnerDomains: string[];
}

export interface SetProviderConfigInput {
  clientId: string;
  clientSecret?: string;
  tenant?: string | null;
  enabled?: boolean;
  /** Omitted keeps the stored list, like a blank secret; [] clears it. */
  trustedDomains?: string[];
  /** Microsoft only. Omitted keeps the stored list; [] clears it. */
  partnerTenants?: string[];
  partnerDomains?: string[];
  /** Microsoft only: the revision the form loaded (getProviderStatus). Required
   *  once a row exists; a missing or different one is refused as stale. */
  revision?: string | null;
}

const isUniqueViolation = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

/** The partner rules, checked on the MERGED settings a save would store. */
async function checkPartnerRules(merged: {
  tenant: string | null;
  trustedDomains: string[];
  partnerTenants: string[];
  partnerDomains: string[];
}): Promise<void> {
  const { tenant, partnerTenants, partnerDomains } = merged;
  if ((partnerTenants.length > 0 || partnerDomains.length > 0) && !isPinnedDirectoryTenant(tenant)) {
    throw new Error(
      "Partner directories and partner email domains need Tenant set to one directory (its ID or domain), not common, organizations or consumers.",
    );
  }
  if (partnerTenants.length > 0) {
    let pinnedId: string;
    try {
      const policy = await resolveMicrosoftTenantPolicy(tenant);
      if (policy.kind !== "pinned") throw new Error("not pinned");
      pinnedId = policy.tenantId;
    } catch {
      throw new Error("Couldn't look up the Tenant's directory ID, so the partner list can't be checked. Try again, or enter the Tenant as its directory ID.");
    }
    if (partnerTenants.includes(pinnedId)) {
      throw new Error("A partner directory can't be this site's own Tenant.");
    }
  }
  const trusted = microsoftTrustedDomains(merged.trustedDomains);
  const overlap = partnerDomains.filter((d) => trusted.includes(d));
  if (overlap.length > 0) {
    throw new Error(
      `${overlap.join(", ")} is a trusted email domain, so it can't also be a partner email domain.`,
    );
  }
}

/** Seal + save a provider's creds. Empty clientSecret PRESERVES the existing
 *  one (so an admin can toggle enabled / change clientId without re-typing the
 *  secret) — mirrors the connector-credential "blank means unchanged" rule.
 *  Likewise, omitting `enabled` preserves the stored value (doesn't silently
 *  re-enable a disabled provider).
 *
 *  Microsoft saves are guarded against stale forms: once a row exists, the
 *  caller names the revision it loaded, and the write is conditional on the row
 *  still holding that exact value (merged and validated against it). Returns
 *  the boundary before and after, for the caller's audit line. */
export async function setProviderConfig(
  provider: AuthProvider,
  input: SetProviderConfigInput,
  updatedBy?: string,
): Promise<{ before: MicrosoftBoundarySnapshot | null; after: MicrosoftBoundarySnapshot } | void> {
  const row = await prisma.authProviderConfig.findUnique({
    where: { provider },
    select: { enabled: true, secretEnc: true },
  });
  if (provider === "microsoft" && row && (!input.revision || input.revision !== providerRevision(row.secretEnc))) {
    throw new StaleProviderConfigError();
  }
  // An unreadable stored bundle merges nothing: the save must be complete.
  const existing = row ? providerConfigFromRow(row) : null;
  const clientSecret =
    input.clientSecret && input.clientSecret.trim().length > 0
      ? input.clientSecret.trim()
      : existing?.clientSecret;
  if (!clientSecret) {
    throw new Error("A client secret is required the first time you configure this provider.");
  }
  const enabled = input.enabled ?? existing?.enabled ?? true;
  const tenant = input.tenant?.trim() || null;
  const trustedDomains = input.trustedDomains ?? existing?.trustedDomains ?? [];
  const bundle: Record<string, unknown> = { clientId: input.clientId.trim(), clientSecret, tenant, trustedDomains };

  let before: MicrosoftBoundarySnapshot | null = null;
  let after: MicrosoftBoundarySnapshot | null = null;
  if (provider === "microsoft") {
    const partnerTenants =
      input.partnerTenants !== undefined ? normalizePartnerTenants(input.partnerTenants) : (existing?.partnerTenants ?? []);
    if (partnerTenants === null) {
      throw new Error("Partner directories must be directory (tenant) IDs, at most 20, and not the personal-account tenant.");
    }
    const partnerDomains =
      input.partnerDomains !== undefined ? normalizePartnerDomains(input.partnerDomains) : (existing?.partnerDomains ?? []);
    if (partnerDomains === null) {
      throw new Error("Partner email domains must be domains like example.com, at most 20.");
    }
    await checkPartnerRules({ tenant, trustedDomains, partnerTenants, partnerDomains });
    bundle.partnerTenants = partnerTenants;
    bundle.partnerDomains = partnerDomains;
    before = existing
      ? { tenant: existing.tenant, partnerTenants: existing.partnerTenants, partnerDomains: existing.partnerDomains }
      : null;
    after = { tenant, partnerTenants, partnerDomains };
  }

  const secretEnc = sealSecret(JSON.stringify(bundle));
  if (provider !== "microsoft") {
    await prisma.authProviderConfig.upsert({
      where: { provider },
      update: { secretEnc, enabled, updatedBy: updatedBy ?? null },
      create: { provider, secretEnc, enabled, updatedBy: updatedBy ?? null },
    });
    return;
  }
  if (!row) {
    try {
      await prisma.authProviderConfig.create({ data: { provider, secretEnc, enabled, updatedBy: updatedBy ?? null } });
    } catch (err) {
      // Another first save won the race.
      if (isUniqueViolation(err)) throw new StaleProviderConfigError();
      throw err;
    }
  } else {
    const won = await prisma.authProviderConfig.updateMany({
      where: { provider, secretEnc: row.secretEnc },
      data: { secretEnc, enabled, updatedBy: updatedBy ?? null },
    });
    if (won.count !== 1) throw new StaleProviderConfigError();
  }
  return { before, after: after! };
}

/** Non-secret status for the admin UI / login probe. Derived from
 *  getProviderConfig so a row whose secret can't be unsealed (or lacks creds)
 *  reports configured:false — consistent with what the sign-in routes actually
 *  accept (no status-vs-initiate divergence). */
export async function getProviderStatus(
  provider: AuthProvider,
): Promise<{
  configured: boolean;
  enabled: boolean;
  clientId: string | null;
  tenant: string | null;
  trustedDomains: string[];
  partnerTenants: string[];
  partnerDomains: string[];
  /** The stored row's revision (null: no row yet), sent back with a save. */
  revision: string | null;
}> {
  const row = await prisma.authProviderConfig.findUnique({
    where: { provider },
    select: { enabled: true, secretEnc: true },
  });
  const cfg = row ? providerConfigFromRow(row) : null;
  return {
    configured: cfg != null,
    enabled: cfg?.enabled ?? false,
    // NON-SECRET identifiers, returned so the /admin form can prefill them. The
    // clientSecret is deliberately NOT included and never leaves the vault.
    // Without these the form re-rendered blank on every visit, which silently
    // disabled its own Save button (canSave requires a valid clientId) — an edit
    // to any other field then appeared to save but sent nothing.
    clientId: cfg?.clientId ?? null,
    tenant: cfg?.tenant ?? null,
    trustedDomains: cfg?.trustedDomains ?? [],
    partnerTenants: cfg?.partnerTenants ?? [],
    partnerDomains: cfg?.partnerDomains ?? [],
    revision: row ? providerRevision(row.secretEnc) : null,
  };
}
