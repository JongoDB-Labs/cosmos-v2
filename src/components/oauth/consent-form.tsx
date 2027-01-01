"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { SearchableMultiSelect } from "@/components/ui/searchable-multi-select";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { isReadScope, SCOPE_LABEL, type GrantableScope } from "@/lib/auth/oauth/scopes";
import { withScope } from "@/lib/auth/scope-pairs";
import type { ConsentDescription, ConsentOrg } from "@/lib/auth/oauth/consent.server";

/** Replaced in tests: jsdom can't navigate. */
const leaveTo = (url: string) => window.location.assign(url);

export function ConsentForm({
  request, orgs, signedInAs, navigate = leaveTo,
}: {
  request: ConsentDescription;
  orgs: ConsentOrg[];
  signedInAs: string;
  navigate?: (url: string) => void;
}) {
  const [orgId, setOrgId] = useState(orgs[0]?.id ?? "");
  const [chosen, setChosen] = useState<ReadonlySet<GrantableScope>>(() =>
    // An app that asks only to change something is shown asking to see it too.
    request.requested.reduce<Set<GrantableScope>>((all, scope) => withScope(all, scope, true), new Set<GrantableScope>(["read"])));
  const [limited, setLimited] = useState(false);
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [offline, setOffline] = useState(true);
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<"approve" | "deny" | null>(null);
  const org = orgs.find((o) => o.id === orgId);

  const { data: projects = [] } = useQuery({
    queryKey: ["oauth-consent", orgId, "projects"],
    queryFn: () => jsonFetch<{ id: string; key: string; name: string }[]>(`/api/v1/orgs/${orgId}/projects`),
    enabled: limited && orgId !== "",
  });

  const destination = request.redirectsToApp
    ? `the app that opens ${request.redirectsToApp} links on this computer`
    : request.redirectsToThisComputer ? "an app on this computer" : request.redirectHost;


  async function answer(decision: "approve" | "deny") {
    if (decision === "approve" && limited && projectIds.length === 0) {
      setError("Choose at least one project, or allow all projects.");
      return;
    }
    setBusy(decision);
    setError(null);
    try {
      const scopes = org?.scopes.filter((s) => !s.refusal && chosen.has(s.scope)).map((s) => s.scope) ?? [];
      const { redirectTo } = await jsonFetch<{ redirectTo: string }>(`/api/oauth/requests/${request.id}`, {
        method: "POST",
        body: JSON.stringify(
          decision === "deny" ? { decision } : { decision, orgId, scopes, projectIds: limited ? projectIds : [], offline },
        ),
      });
      navigate(redirectTo);
      // An app's own link opens the app and leaves this page where it is.
      if (request.redirectsToApp) setDone(decision);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");
      setBusy(null);
    }
  }

  if (done) {
    return (
      <div role="status">
        <h1 className="text-lg font-semibold">{done === "approve" ? `Approved. Finish in ${request.redirectsToApp}.` : "Not connected"}</h1>
        <p className="mt-2 text-sm text-[var(--text-muted)]">
          {done === "approve" ? `If it didn't open, start again from ${request.redirectsToApp}.` : `Nothing was shared with ${request.redirectsToApp}.`} You can close this page.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold break-words">Connect {request.clientName} to Cosmos?</h1>
        <p className="mt-1 text-sm text-[var(--text-muted)]">
          Access goes to <span className="font-medium text-[var(--text)] break-all">{destination}</span>. Signed in as {signedInAs}.
        </p>
        <p className="mt-1 text-xs text-[var(--text-muted)] break-all">
          {request.clientAddress ? `App details from ${request.clientAddress}` : "This app registered itself. Nobody has checked its name."}
        </p>
      </div>

      {(request.redirectsToThisComputer || request.redirectsToApp) && (
        <p className="flex gap-2 rounded-md border border-[var(--border)] p-3 text-sm">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>Only continue if you just started this from an app on this computer. Cosmos can&apos;t check which app is asking.</span>
        </p>
      )}

      {!org ? (
        <p role="status" className="text-sm">
          None of your organizations lets you connect this app. An organization admin can turn on Connected Apps in
          Settings, and your sign-in may need to meet your organization&apos;s rules.
        </p>
      ) : (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="consent-org">Organization</Label>
            {orgs.length === 1 ? (
              <p id="consent-org" className="text-sm font-medium">{org.name}</p>
            ) : (
              <Select value={orgId} onValueChange={(v) => { setOrgId(v ?? ""); setProjectIds([]); }}>
                <SelectTrigger id="consent-org"><SelectValue>{org.name}</SelectValue></SelectTrigger>
                <SelectContent>
                  {orgs.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
          </div>

          {(["see", "change"] as const).map((group) => (
            <fieldset key={group} className="space-y-3">
              <legend className="text-sm font-medium">{group === "see" ? "It will be able to see, as you:" : "And to change, as you:"}</legend>
              {org.scopes.filter(({ scope }) => isReadScope(scope) === (group === "see")).map(({ scope, refusal }) => {
                const fixed = scope === "read";
                return (
                  <label key={scope} className="flex items-start gap-3 text-sm">
                    <Checkbox
                      className="mt-0.5"
                      checked={refusal === null && chosen.has(scope)}
                      disabled={fixed || refusal !== null || busy !== null}
                      onChange={(e) => setChosen(withScope(chosen, scope, e.target.checked))}
                    />
                    <span>
                      <span className="block font-medium">{SCOPE_LABEL[scope].title}</span>
                      <span className="block text-[var(--text-muted)]">{refusal ?? SCOPE_LABEL[scope].detail}</span>
                    </span>
                  </label>
                );
              })}
            </fieldset>
          ))}

          <div className="space-y-2">
            <label className="flex items-start gap-3 text-sm">
              <Checkbox className="mt-0.5" checked={limited} disabled={busy !== null} onChange={(e) => setLimited(e.target.checked)} />
              <span>
                <span className="block font-medium">Only some projects</span>
                <span className="block text-[var(--text-muted)]">Otherwise it can use every project you can.</span>
              </span>
            </label>
            {limited && (
              <SearchableMultiSelect
                aria-label="Projects this app can use"
                value={projectIds}
                onValueChange={setProjectIds}
                options={projects.map((p) => ({ value: p.id, label: `${p.key} · ${p.name}` }))}
                placeholder="Choose projects…"
                longLabels
              />
            )}
          </div>

          <label className="flex items-start gap-3 text-sm">
            <Checkbox className="mt-0.5" checked={offline} disabled={busy !== null} onChange={(e) => setOffline(e.target.checked)} />
            <span>
              <span className="block font-medium">Stay connected for {org.maxDays} days</span>
              <span className="block text-[var(--text-muted)]">Otherwise you&apos;ll be asked again after an hour.</span>
            </span>
          </label>

          <p className="text-xs text-[var(--text-muted)]">
            What it reads goes to that app and the AI model it uses. Disconnect it any time in Settings, under Connected Apps.
          </p>
        </>
      )}

      {error && <p role="alert" className="text-sm text-danger">{error}</p>}

      <div className="flex justify-end gap-2">
        <Button variant="outline" disabled={busy !== null} onClick={() => answer("deny")}>Cancel</Button>
        {org && (
          <Button disabled={busy !== null} onClick={() => answer("approve")}>
            {busy === "approve" ? "Connecting…" : "Connect"}
          </Button>
        )}
      </div>
    </div>
  );
}
