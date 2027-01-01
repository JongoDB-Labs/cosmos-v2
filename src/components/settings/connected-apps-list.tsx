"use client";

import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { LoadError } from "@/components/ui/load-error";
import { LocalTimestamp } from "@/components/ui/local-timestamp";
import { notifyError } from "@/lib/errors/notify";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { useOrgQueryKey } from "@/lib/query/keys";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import { grantable, SCOPE_LABEL } from "@/lib/auth/oauth/scopes";
import type { ConnectedApp } from "@/lib/auth/oauth/manage.server";

export function ConnectedAppsList({ orgId, currentUserId, seesEveryone }: { orgId: string; currentUserId: string; seesEveryone: boolean }) {
  const queryKey = useOrgQueryKey("connected-apps");
  const { data: apps = [], error, refetch } = useQuery({
    queryKey, queryFn: () => jsonFetch<ConnectedApp[]>(`/api/v1/orgs/${orgId}/connected-apps`),
  });
  const disconnect = useOrgMutation<unknown, Error, string>({
    mutationFn: (id) => jsonFetch(`/api/v1/orgs/${orgId}/connected-apps/${id}`, { method: "DELETE" }),
    invalidate: [["connected-apps"]],
    onSuccess: () => toast.success("App disconnected"),
    onError: (e) => notifyError(e, "Couldn't disconnect the app."),
  });

  return (
    <section aria-labelledby="connected-apps-heading" className="space-y-3">
      <h2 id="connected-apps-heading" className="text-base font-semibold">
        {seesEveryone ? "Apps connected by everyone" : "Apps you connected"}
      </h2>
      {error ? (
        <LoadError title="Couldn't load connected apps" onRetry={() => void refetch()} />
      ) : apps.length === 0 ? (
        <p className="text-sm text-muted-foreground">No apps are connected.</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {apps.map((app) => (
            <li key={app.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
              <div className="min-w-0 space-y-0.5 text-sm">
                <p className="font-medium break-words">
                  {app.clientName}
                  {app.clientHost && <span className="font-normal text-muted-foreground"> from {app.clientHost}</span>}
                </p>
                <p className="text-muted-foreground">
                  {app.userId === currentUserId ? "You" : app.userName}
                  {" · "}
                  {grantable(app.scopes).map((s) => SCOPE_LABEL[s].title).join(", ")}
                  {app.projectCount > 0 && ` · ${app.projectCount} ${app.projectCount === 1 ? "project" : "projects"} only`}
                </p>
                <p className="text-xs text-muted-foreground">
                  {app.lastUsedAt ? <>Last used <LocalTimestamp value={app.lastUsedAt} /></> : "Never used"}
                  {" · "}Ends <LocalTimestamp value={app.expiresAt} />
                </p>
              </div>
              <ConfirmButton onConfirm={() => disconnect.mutate(app.id)} disabled={disconnect.isPending}>
                Disconnect<span className="sr-only"> {app.clientName}</span>
              </ConfirmButton>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
