"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MicrosoftLogo, GoogleLogo } from "@/components/brand/provider-logos";
import { notifyError } from "@/lib/errors/notify";
import { FetchError } from "@/lib/query/json-fetcher";

interface ProviderStatus {
  configured: boolean;
  enabled: boolean;
  /** Non-secret, returned so the form can prefill. The secret never comes back. */
  clientId: string | null;
  tenant: string | null;
  /** Microsoft only: the domains saved here, and the ones the server's
   *  environment adds (read-only in this form). */
  trustedDomains?: string[];
  envTrustedDomains?: string[];
  /** Microsoft only: partner directories and their email domains. */
  partnerTenants?: string[];
  partnerDomains?: string[];
  /** Microsoft only: the stored settings' revision, sent back with a save so
   *  a stale form can't overwrite someone else's change. */
  revision?: string | null;
  /** Microsoft only: setup warnings for what is stored now. */
  warnings?: string[];
}

/** "example.com, example.org" → ["example.com", "example.org"]. The server
 *  checks each one and says which it rejects. */
function parseDomains(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((d) => d.trim())
    .filter(Boolean);
}

const CARD = "rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5";
const REDIRECT_HINT = "/api/auth/microsoft/callback";
const GOOGLE_REDIRECT_HINT = "/api/auth/google/callback";

export function SignInProvidersManager() {
  const [status, setStatus] = useState<Record<string, ProviderStatus>>({});
  const [loading, setLoading] = useState(true);

  // Microsoft form
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [tenant, setTenant] = useState("");
  const [trustedDomains, setTrustedDomains] = useState("");
  // Whether the stored list reached the form. Until it has, an empty field
  // means "unknown", and saving must not send [] (which clears the list).
  const [domainsLoaded, setDomainsLoaded] = useState(false);
  const [partnerTenants, setPartnerTenants] = useState("");
  const [partnerDomains, setPartnerDomains] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  // Google form (FR 8a162fe7)
  const [gClientId, setGClientId] = useState("");
  const [gClientSecret, setGClientSecret] = useState("");
  const [gEnabled, setGEnabled] = useState(true);
  const [gSaving, setGSaving] = useState(false);
  const [gCopied, setGCopied] = useState(false);

  async function load() {
    try {
      const r = await fetch("/api/admin/auth-providers");
      if (r.ok) {
        const j = (await r.json()) as { providers: Record<string, ProviderStatus> };
        setStatus(j.providers ?? {});
        // Default to enabled for first-time setup; once configured, reflect the
        // stored value.
        const m = j.providers?.microsoft;
        setEnabled(m?.configured ? (m.enabled ?? true) : true);
        // Prefill the non-secret fields. Without this the inputs render blank on
        // every visit and Save stays disabled (it requires a valid clientId), so
        // editing just the tenant silently sent nothing at all.
        setClientId(m?.clientId ?? "");
        setTenant(m?.tenant ?? "");
        setTrustedDomains((m?.trustedDomains ?? []).join(", "));
        setPartnerTenants((m?.partnerTenants ?? []).join(", "));
        setPartnerDomains((m?.partnerDomains ?? []).join(", "));
        setDomainsLoaded(true);
        const g = j.providers?.google;
        setGEnabled(g?.configured ? (g.enabled ?? true) : true);
        setGClientId(g?.clientId ?? "");
      }
    } finally {
      setLoading(false);
    }
  }

  async function saveGoogle() {
    setGSaving(true);
    try {
      const r = await fetch("/api/admin/auth-providers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "google",
          clientId: gClientId.trim(),
          clientSecret: gClientSecret.trim() || undefined,
          enabled: gEnabled,
        }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => ({}))) as { error?: string };
        throw new FetchError(r.status, j, j.error ?? "Couldn't save the provider.");
      }
      toast.success("Google sign-in saved.");
      setGClientSecret("");
      await load();
    } catch (err) {
      notifyError(err, "Couldn't save the provider.");
    } finally {
      setGSaving(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);

  const ms = status.microsoft;
  const clientIdValid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    clientId.trim(),
  );
  // First-time setup requires a secret; once configured a blank secret keeps the
  // stored one. A tenant is REQUIRED: blank falls back to the /common endpoint,
  // which single-tenant app registrations reject with AADSTS50194.
  const missingReason = !clientId.trim().length
    ? "Enter the Application (client) ID."
    : !clientIdValid
      ? "The Application (client) ID must be a GUID."
      : !tenant.trim().length
        ? "Enter the Tenant (Directory ID, a domain, or \"common\" for a multi-tenant app)."
        : !ms?.configured && !clientSecret.trim().length
          ? "Enter the client secret Value."
          : null;
  const canSave = !saving && missingReason === null;
  const envDomains = ms?.envTrustedDomains ?? [];
  // Saved state, not the input: the warning says what sign-in does right now.
  const noTrustedDomains =
    !!ms?.configured && ms.enabled && (ms.trustedDomains ?? []).length === 0 && envDomains.length === 0;

  async function save() {
    setSaving(true);
    try {
      const r = await fetch("/api/admin/auth-providers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "microsoft",
          clientId: clientId.trim(),
          clientSecret: clientSecret.trim() || undefined,
          tenant: tenant.trim() || null,
          // Lists go only once the stored ones reached the form: an empty field
          // before that means "unknown", and [] would clear the stored list.
          ...(domainsLoaded && {
            trustedDomains: parseDomains(trustedDomains),
            partnerTenants: parseDomains(partnerTenants),
            partnerDomains: parseDomains(partnerDomains),
          }),
          revision: ms?.revision ?? null,
          enabled,
        }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => ({}))) as { error?: string };
        throw new FetchError(r.status, j, j.error ?? "Couldn't save the provider.");
      }
      toast.success("Microsoft sign-in saved.");
      setClientSecret(""); // never keep the secret in the form
      await load();
    } catch (err) {
      notifyError(err, "Couldn't save the provider.");
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <p className="text-sm text-[var(--text-muted)]">Loading…</p>;
  }

  return (
    <div className="space-y-4">
      <section className={CARD}>
        <div className="mb-3 flex items-center gap-2">
          <MicrosoftLogo className="h-4 w-4" />
          <h3 className="text-sm font-semibold">Microsoft (Entra ID)</h3>
          {ms?.configured && (
            <span
              className={`ml-auto inline-flex items-center gap-1 text-xs ${ms.enabled ? "text-[var(--status-success-text,green)]" : "text-[var(--text-muted)]"}`}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {ms.enabled ? "Configured · enabled" : "Configured · disabled"}
            </span>
          )}
        </div>

        <div className="grid max-w-lg gap-3">
          <div className="space-y-1">
            <Label htmlFor="ms-client-id">Application (client) ID</Label>
            <Input
              id="ms-client-id"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="00000000-0000-0000-0000-000000000000"
              aria-invalid={clientId.trim().length > 0 && !clientIdValid}
            />
            {clientId.trim().length > 0 && !clientIdValid && (
              <p className="text-[11px] text-[var(--status-critical)]">
                Should be a GUID — the Application (client) ID from the app&apos;s
                Overview page (not the secret, not the tenant ID).
              </p>
            )}
          </div>

          <div className="space-y-1">
            <Label htmlFor="ms-secret">
              Client secret <span className="text-[var(--text-muted)]">(Value)</span>
            </Label>
            <Input
              id="ms-secret"
              type="password"
              autoComplete="off"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder={ms?.configured ? "•••••••• (leave blank to keep current)" : "Secret Value from Certificates & secrets"}
            />
            <p className="text-[11px] text-[var(--text-muted)]">
              The secret <b>Value</b> (e.g. <span className="font-mono">abc8Q~…</span>),
              not the Secret ID. Stored encrypted; never shown again.
            </p>
          </div>

          <div className="space-y-1">
            <Label htmlFor="ms-tenant">Tenant</Label>
            <Input
              id="ms-tenant"
              value={tenant}
              onChange={(e) => setTenant(e.target.value)}
              placeholder="Directory (tenant) ID · a domain (example.com) · or common"
            />
            <p className="text-[11px] text-[var(--text-muted)]">
              Normally the <b>Directory (tenant) ID</b> from the app&apos;s Overview page,
              which locks sign-in to that directory (plus any partner directories below). Use{" "}
              <span className="font-mono">common</span> only if the app registration is
              multi-tenant — a single-tenant app rejects it with{" "}
              <span className="font-mono">AADSTS50194</span>.
            </p>
            <p className="text-[11px] text-[var(--text-muted)]">
              If everyone signs in from one organization, set its tenant here, and sign-in
              refuses accounts from any other tenant. A first Microsoft sign-in finds or
              creates an account by address only when Microsoft vouches for it: add the{" "}
              <span className="font-mono">email</span> and{" "}
              <span className="font-mono">xms_edov</span> optional claims under Token
              configuration, or list your own domains under Trusted email domains. Without
              either, people connect Microsoft from their profile instead.
            </p>
          </div>

          <div className="space-y-1">
            <Label htmlFor="ms-trusted-domains">Trusted email domains</Label>
            <Input
              id="ms-trusted-domains"
              value={trustedDomains}
              onChange={(e) => setTrustedDomains(e.target.value)}
              placeholder="example.com, example.org"
              aria-describedby="ms-trusted-domains-help"
            />
            <p id="ms-trusted-domains-help" className="text-[11px] text-[var(--text-muted)]">
              Your organization&apos;s own email domains, separated by commas. When a member
              of your tenant signs in with Microsoft for the first time, sign-in matches them
              to the existing account with the same address on one of these domains. A
              domain matches exactly, so list each one people sign in with:{" "}
              <span className="font-mono">example.com</span> doesn&apos;t cover{" "}
              <span className="font-mono">corp.example.com</span>. Leave out any domain where
              people outside your organization can hold addresses.
            </p>
            {envDomains.length > 0 && (
              <p className="text-[11px] text-[var(--text-muted)]">
                The server also trusts{" "}
                <span className="font-mono">{envDomains.join(", ")}</span>, set in{" "}
                <span className="font-mono">MICROSOFT_TRUSTED_DOMAINS</span>.
              </p>
            )}
            {noTrustedDomains && (
              <p role="status" className="text-[11px] font-medium text-[var(--status-warning-text,#b45309)]">
                No trusted domains are set. Unless your app registration sends the{" "}
                <span className="font-mono">xms_edov</span> claim, people who already have
                an account here can&apos;t sign in with Microsoft until they connect it from
                their profile.
              </p>
            )}
          </div>

          <div className="space-y-1">
            <Label htmlFor="ms-partner-tenants">Partner directories (tenant IDs)</Label>
            <Input
              id="ms-partner-tenants"
              value={partnerTenants}
              onChange={(e) => setPartnerTenants(e.target.value)}
              placeholder="00000000-0000-0000-0000-000000000000"
              aria-describedby="ms-partner-tenants-help"
            />
            <p id="ms-partner-tenants-help" className="text-[11px] text-[var(--text-muted)]">
              Directories, besides this tenant, whose accounts may sign up with an invite.
              Their people can only create a new account for an invited address; someone who
              already has an account here connects Microsoft from their profile. Listing one
              moves all Microsoft sign-in to the multi-organization endpoint, so the app
              registration must accept accounts in any organizational directory (multi-tenant);
              a single-tenant one stops every Microsoft sign-in. Guests of this tenant whose home
              directory isn&apos;t listed are refused.
            </p>
          </div>

          <div className="space-y-1">
            <Label htmlFor="ms-partner-domains">Partner email domains</Label>
            <Input
              id="ms-partner-domains"
              value={partnerDomains}
              onChange={(e) => setPartnerDomains(e.target.value)}
              placeholder="partner.example"
              aria-describedby="ms-partner-domains-help"
            />
            <p id="ms-partner-domains-help" className="text-[11px] text-[var(--text-muted)]">
              Sign-in names on these domains count only for partner directories, never for
              this tenant. Never list them under Trusted email domains too.
            </p>
          </div>

          {(ms?.warnings ?? []).length > 0 && (
            <ul role="status" className="space-y-1 text-[11px] font-medium text-[var(--status-warning-text,#b45309)]">
              {(ms?.warnings ?? []).map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            Show the &ldquo;Sign in with Microsoft&rdquo; button
          </label>

          <div className="space-y-1">
            <Button onClick={save} disabled={!canSave} className="w-fit">
              {saving ? "Saving…" : "Save Microsoft sign-in"}
            </Button>
            {/* Say WHY the button is disabled — an inert button with no explanation
                reads as "saved" and silently discards the edit. */}
            {missingReason && !saving && (
              <p className="text-[11px] text-[var(--text-muted)]">{missingReason}</p>
            )}
          </div>
        </div>

        <div className="mt-4 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text-muted)]">
          In the Entra app, register this <b>redirect URI</b> (Authentication →
          Add a platform → Web):
          <button
            type="button"
            onClick={() => {
              try {
                void navigator.clipboard?.writeText(
                  `${window.location.origin}${REDIRECT_HINT}`,
                );
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              } catch {
                /* clipboard unavailable */
              }
            }}
            className="mt-1 flex items-center gap-1.5 font-mono text-[var(--text)] hover:text-[var(--primary)]"
          >
            {typeof window !== "undefined" ? window.location.origin : ""}
            {REDIRECT_HINT}
            {copied ? (
              <CheckCircle2 className="h-3 w-3 text-[var(--status-success-text,green)]" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </button>
        </div>
      </section>

      <section className={CARD}>
        <div className="mb-3 flex items-center gap-2">
          <GoogleLogo className="h-4 w-4" />
          <h3 className="text-sm font-semibold">Google</h3>
          {status.google?.configured && (
            <span
              className={`ml-auto inline-flex items-center gap-1 text-xs ${status.google.enabled ? "text-[var(--status-success-text,green)]" : "text-[var(--text-muted)]"}`}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {status.google.enabled ? "Configured · enabled" : "Configured · disabled"}
            </span>
          )}
        </div>

        <div className="grid max-w-lg gap-3">
          <div className="space-y-1">
            <Label htmlFor="g-client-id">OAuth client ID</Label>
            <Input
              id="g-client-id"
              value={gClientId}
              onChange={(e) => setGClientId(e.target.value)}
              placeholder="000000000000-xxxx.apps.googleusercontent.com"
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="g-secret">Client secret</Label>
            <Input
              id="g-secret"
              type="password"
              autoComplete="off"
              value={gClientSecret}
              onChange={(e) => setGClientSecret(e.target.value)}
              placeholder={
                status.google?.configured
                  ? "•••••••• (leave blank to keep current)"
                  : "Client secret from the Google Cloud OAuth client"
              }
            />
            <p className="text-[11px] text-[var(--text-muted)]">
              From the OAuth 2.0 Client (Google Cloud → APIs &amp; Services →
              Credentials). Stored encrypted; never shown again. This same client
              powers Google sign-in and the Gmail/Calendar/Drive integrations.
            </p>
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={gEnabled}
              onChange={(e) => setGEnabled(e.target.checked)}
            />
            Show the &ldquo;Sign in with Google&rdquo; button
          </label>

          <div>
            <Button
              onClick={saveGoogle}
              disabled={gSaving || gClientId.trim().length === 0 || (!status.google?.configured && gClientSecret.trim().length === 0)}
              className="w-fit"
            >
              {gSaving ? "Saving…" : "Save Google sign-in"}
            </Button>
          </div>
        </div>

        <div className="mt-4 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text-muted)]">
          In the Google Cloud OAuth client, add this <b>Authorized redirect URI</b>:
          <button
            type="button"
            onClick={() => {
              try {
                void navigator.clipboard?.writeText(
                  `${window.location.origin}${GOOGLE_REDIRECT_HINT}`,
                );
                setGCopied(true);
                setTimeout(() => setGCopied(false), 1500);
              } catch {
                /* clipboard unavailable */
              }
            }}
            className="mt-1 flex items-center gap-1.5 font-mono text-[var(--text)] hover:text-[var(--primary)]"
          >
            {typeof window !== "undefined" ? window.location.origin : ""}
            {GOOGLE_REDIRECT_HINT}
            {gCopied ? (
              <CheckCircle2 className="h-3 w-3 text-[var(--status-success-text,green)]" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
          </button>
        </div>
      </section>
    </div>
  );
}
