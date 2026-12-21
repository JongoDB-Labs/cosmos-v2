import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  getProviderConfig,
  getProviderStatus,
  setProviderConfig,
  StaleProviderConfigError,
  type AuthProvider,
} from "@/lib/auth/provider-config";
import { microsoftSetupWarnings } from "@/lib/auth/microsoft-setup-check";
import { requireSystemAdmin } from "@/lib/internal/require-system-admin";
import { readJsonBody } from "@/lib/api-helpers";
import { microsoftTrustedDomains, normalizeTrustedDomain } from "@/lib/auth/microsoft";

const PROVIDERS: AuthProvider[] = ["microsoft", "google"];

export async function GET() {
  const me = await requireSystemAdmin();
  if (!me) return new Response("Forbidden", { status: 403 });
  // Includes the NON-SECRET clientId/tenant/trusted domains so the admin form
  // can prefill; the sealed clientSecret is never returned. Admin-gated by
  // requireSystemAdmin above.
  const providers: Record<
    string,
    Awaited<ReturnType<typeof getProviderStatus>> & { envTrustedDomains?: string[]; warnings?: string[] }
  > = {};
  for (const p of PROVIDERS) providers[p] = await getProviderStatus(p);
  // The domains the server's environment adds (MICROSOFT_TRUSTED_DOMAINS), shown
  // apart because the form can't change them.
  providers.microsoft.envTrustedDomains = microsoftTrustedDomains();
  providers.microsoft.warnings = await currentMicrosoftWarnings();
  return NextResponse.json({ providers });
}

/** The setup warnings for what is stored now (also logged at server start). */
async function currentMicrosoftWarnings(): Promise<string[]> {
  const cfg = await getProviderConfig("microsoft");
  return microsoftSetupWarnings(cfg, microsoftTrustedDomains(cfg?.trustedDomains));
}

const putSchema = z
  .object({
    provider: z.enum(["microsoft", "google"]),
    clientId: z.string().min(1).max(200),
    // Optional: blank means "keep the existing secret" (so you can edit clientId
    // or toggle enabled without re-typing it).
    clientSecret: z.string().max(500).optional(),
    tenant: z.string().max(200).nullable().optional(),
    enabled: z.boolean().optional(),
    // Microsoft only. Omitted keeps the stored list; [] clears it.
    trustedDomains: z.array(z.string().max(253)).max(50).optional(),
    // Microsoft only. Omitted keeps the stored list; [] clears it. Checked in
    // setProviderConfig (one rule for save and read).
    partnerTenants: z.array(z.string().max(100)).max(50).optional(),
    partnerDomains: z.array(z.string().max(253)).max(50).optional(),
    // Microsoft only: the revision the form loaded; a stale one is refused.
    revision: z.string().max(100).nullable().optional(),
  })
  // Microsoft REQUIRES a tenant. A blank one falls back to the /common endpoint
  // (see microsoftTenant in lib/auth/microsoft), which single-tenant app
  // registrations reject at the authorize step with AADSTS50194, most likely on
  // Microsoft's own error page. If Microsoft does redirect back, the callback
  // shows "Microsoft refused the sign-in" and logs the AADSTS number.
  // Google has no tenant concept, so this is conditional rather than a plain
  // required field.
  .refine((v) => v.provider !== "microsoft" || (v.tenant?.trim().length ?? 0) > 0, {
    path: ["tenant"],
    message:
      "A tenant is required for Microsoft — use the Directory (tenant) ID, a domain, or \"common\" only if the app registration is multi-tenant.",
  });

export async function PUT(request: NextRequest) {
  const me = await requireSystemAdmin();
  if (!me) return new Response("Forbidden", { status: 403 });

  const parsed = putSchema.safeParse(await readJsonBody(request, { orElse: null }));
  if (!parsed.success) {
    // Surface WHICH field failed. A bare "Invalid request." made a missing tenant
    // indistinguishable from a malformed body during setup.
    const first = parsed.error.issues[0];
    return NextResponse.json(
      { error: first?.message ?? "Invalid request." },
      { status: 400 },
    );
  }
  const { provider, clientId, clientSecret, tenant, enabled } = parsed.data;
  let trustedDomains: string[] | undefined;
  if (provider === "microsoft" && parsed.data.trustedDomains) {
    trustedDomains = [];
    for (const raw of parsed.data.trustedDomains) {
      const domain = normalizeTrustedDomain(raw);
      if (!domain) {
        return NextResponse.json(
          { error: `"${raw}" isn't a domain. Enter domains like example.com, without wildcards or addresses.` },
          { status: 400 },
        );
      }
      if (!trustedDomains.includes(domain)) trustedDomains.push(domain);
    }
  }
  const microsoftOnly =
    provider === "microsoft"
      ? {
          ...(parsed.data.partnerTenants && { partnerTenants: parsed.data.partnerTenants }),
          ...(parsed.data.partnerDomains && { partnerDomains: parsed.data.partnerDomains }),
          revision: parsed.data.revision ?? null,
        }
      : {};
  let saved: Awaited<ReturnType<typeof setProviderConfig>>;
  try {
    saved = await setProviderConfig(
      provider,
      { clientId, clientSecret, tenant, enabled, ...(trustedDomains && { trustedDomains }), ...microsoftOnly },
      me.id,
    );
  } catch (e) {
    if (e instanceof StaleProviderConfigError) {
      return NextResponse.json({ error: e.message }, { status: 409 });
    }
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Couldn't save provider." },
      { status: 400 },
    );
  }
  if (provider !== "microsoft") return NextResponse.json({ ok: true });
  // Who changed the sign-in boundary, and how: the partner lists decide which
  // directories may sign in. A log line, not an audit_logs row: that table is
  // per org and this setting is instance-wide. Non-secret values only.
  if (saved) {
    console.info("[audit:auth-provider]", JSON.stringify({ provider, actorUserId: me.id, before: saved.before, after: saved.after }));
  }
  return NextResponse.json({ ok: true, warnings: await currentMicrosoftWarnings() });
}
