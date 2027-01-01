"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SectionCard } from "@/components/ui/section-card";
import { Textarea } from "@/components/ui/textarea";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { notifyError } from "@/lib/errors/notify";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import type { ApiAccessSettings } from "@/lib/auth/oauth/settings.server";

function Row({ label, hint, checked, disabled, onChange }: {
  label: string; hint: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <ToggleSwitch aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

/** Whether outside apps may connect, and what they may do. Shown only to SECURITY_MANAGE. */
export function ConnectedAppsPolicy({ orgId, initial, gov }: { orgId: string; initial: ApiAccessSettings; gov: boolean }) {
  const router = useRouter();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [clients, setClients] = useState(initial.allowedClients.join("\n"));
  const [days, setDays] = useState(String(initial.oauthGrantMaxDays));
  const set = (patch: Partial<ApiAccessSettings>) => setDraft((d) => ({ ...d, ...patch }));

  const wanted: ApiAccessSettings = {
    ...draft, oauthGrantMaxDays: Number(days), allowedClients: clients.split(/\s+/).filter(Boolean),
  };
  const daysOk = Number.isInteger(wanted.oauthGrantMaxDays) && wanted.oauthGrantMaxDays >= 1 && wanted.oauthGrantMaxDays <= 365;
  const dirty = JSON.stringify(wanted) !== JSON.stringify(saved);

  const save = useOrgMutation<ApiAccessSettings, Error, void>({
    mutationFn: () => jsonFetch(`/api/v1/orgs/${orgId}/connected-apps/settings`, { method: "PUT", body: JSON.stringify(wanted) }),
    invalidate: [],
    onSuccess: (data) => {
      const next = data ?? wanted;
      setSaved(next); setDraft(next); setClients(next.allowedClients.join("\n")); setDays(String(next.oauthGrantMaxDays));
      router.refresh();
      toast.success("Connected app settings saved");
    },
    onError: (e) => notifyError(e, "Couldn't save the connected app settings."),
  });

  if (gov) {
    return (
      <SectionCard icon={ShieldCheck} title="Who can connect apps" description="Off for this organization">
        <p className="text-sm">
          A connected app sends what it reads to an AI model outside Cosmos, so government-class organizations can&apos;t turn this on.
        </p>
      </SectionCard>
    );
  }
  const off = !draft.mcpServerEnabled;
  return (
    <SectionCard icon={ShieldCheck} title="Who can connect apps" description="Each app acts as the person who connected it, within what they allow">
      <div className="flex flex-col gap-5">
        <Row
          label="Allow connected apps"
          hint="Members can connect AI apps to this organization. What an app reads goes to that app and the AI model it uses. Turning this off stops every app at once."
          checked={draft.mcpServerEnabled} onChange={(v) => set({ mcpServerEnabled: v })}
        />
        <Row
          label="Let apps make changes"
          hint="Off: apps can only read, whatever a person allowed."
          checked={draft.mcpWritesEnabled} disabled={off} onChange={(v) => set({ mcpWritesEnabled: v })}
        />
        <Row
          label="Keep text private"
          hint="Apps see ids, statuses and dates, but no titles, descriptions or comments."
          checked={draft.mcpContentMode === "STRUCTURAL"} disabled={off} onChange={(v) => set({ mcpContentMode: v ? "STRUCTURAL" : "FULL" })}
        />
        <Row
          label="Only allow listed apps"
          hint="API keys can't be used by AI apps while this is on."
          checked={draft.clientAllowlistOnly} disabled={off} onChange={(v) => set({ clientAllowlistOnly: v })}
        />
        {draft.clientAllowlistOnly && (
          <div className="space-y-1.5">
            <Label htmlFor="allowed-clients">Allowed apps</Label>
            <Textarea id="allowed-clients" rows={3} value={clients} disabled={off} onChange={(e) => setClients(e.target.value)} aria-describedby="allowed-clients-hint" />
            <p id="allowed-clients-hint" className="text-xs text-muted-foreground">One per line: a host, such as claude.ai, or an app&apos;s client id.</p>
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="grant-days">Days before an app must be approved again</Label>
          <Input
            id="grant-days" type="number" min={1} max={365} className="w-28" value={days} disabled={off}
            aria-invalid={!daysOk} aria-describedby="grant-days-hint" onChange={(e) => setDays(e.target.value)}
          />
          <p id="grant-days-hint" className="text-xs text-muted-foreground">1 to 365. Applies to apps connected from now on.</p>
        </div>
        <div className="flex justify-end">
          <Button disabled={!dirty || !daysOk || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving..." : "Save"}
          </Button>
        </div>
      </div>
    </SectionCard>
  );
}
