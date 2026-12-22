"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Mail } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LocalTimestamp } from "@/components/ui/local-timestamp";
import { SectionCard } from "@/components/ui/section-card";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { useOrgQueryKey, useOrgSlug } from "@/lib/query/keys";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import { notifyError } from "@/lib/errors/notify";

/**
 * For admins, on Integrations: turn notification email on for the org, and
 * see whether it is getting through. It goes only through the org's own email
 * sender (an owner sets that up in Settings > Organization). Members choose
 * for themselves on Profile; everyone starts opted out.
 */

interface EmailNotifySetup {
  enabled: boolean;
  senderConfigured: boolean;
  from: string | null;
  linkOrigin: string | null;
  queued: number;
  lastSentAt: string | null;
  lastErrorAt: string | null;
  lastErrorCode: string | null;
  heldUntil: string | null;
}

export function EmailNotificationsSetup({ orgId, isOwner }: { orgId: string; isOwner: boolean }) {
  const url = `/api/v1/orgs/${orgId}/email-notifications`;
  const orgSlug = useOrgSlug();
  const { data, isError, refetch } = useQuery({
    queryKey: useOrgQueryKey("email-notify-setup"),
    queryFn: () => jsonFetch<EmailNotifySetup>(url),
    retry: false,
  });
  const toggle = useOrgMutation({
    mutationFn: (enabled: boolean) => jsonFetch<EmailNotifySetup>(url, { method: "PUT", body: JSON.stringify({ enabled }) }),
    invalidate: [["email-notify-setup"], ["email-notify-me"]],
    onSuccess: (r) => toast.success(r.enabled ? "Email notifications turned on" : "Email notifications turned off"),
    onError: (e) => notifyError(e, "Couldn't change email notifications."),
  });

  return (
    <SectionCard
      icon={Mail}
      title="Email notifications"
      description="Emails assignments and @mentions to members who turn it on, from your organization's own email sender."
    >
      <div className="flex flex-col gap-4 text-sm">
        {isError ? (
          <p className="text-muted-foreground">
            Couldn&apos;t load email notification settings.{" "}
            <Button variant="link" size="sm" onClick={() => void refetch()}>
              Try again
            </Button>
          </p>
        ) : !data ? (
          <p className="text-muted-foreground" aria-busy="true">
            Loading…
          </p>
        ) : (
          <>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              <dt className="text-muted-foreground">Sender</dt>
              <dd>
                {data.senderConfigured ? (
                  <>
                    <Badge variant="done">Set up</Badge> <span className="text-muted-foreground">from {data.from}</span>
                  </>
                ) : (
                  <span>
                    Not set up. An owner sets up email delivery in{" "}
                    {isOwner && orgSlug ? (
                      <Link className="underline" href={`/${orgSlug}/settings/organization`}>
                        Settings &gt; Organization
                      </Link>
                    ) : (
                      "Settings > Organization"
                    )}
                    .
                  </span>
                )}
              </dd>
              {data.linkOrigin && (
                <>
                  <dt className="text-muted-foreground">Links go to</dt>
                  <dd>
                    <code className="rounded bg-muted px-1 text-xs">{data.linkOrigin}</code>
                  </dd>
                </>
              )}
              <dt className="text-muted-foreground">Waiting to send</dt>
              <dd>{data.queued}</dd>
              <dt className="text-muted-foreground">Last email sent</dt>
              <dd>
                <LocalTimestamp value={data.lastSentAt} fallback="None yet" />
              </dd>
              <dt className="text-muted-foreground">Last problem</dt>
              <dd>
                {data.lastErrorCode ? (
                  <>
                    <code className="rounded bg-muted px-1 text-xs">{data.lastErrorCode}</code>{" "}
                    <span className="text-muted-foreground">
                      <LocalTimestamp value={data.lastErrorAt} />
                    </span>
                  </>
                ) : (
                  "None"
                )}
              </dd>
              {data.heldUntil && (
                <>
                  <dt className="text-muted-foreground">Paused until</dt>
                  <dd>
                    <LocalTimestamp value={data.heldUntil} />{" "}
                    <span className="text-muted-foreground">(the sender refused or didn&apos;t answer; saving the sender settings resumes it)</span>
                  </dd>
                </>
              )}
            </dl>
            <label className="flex items-center justify-between gap-3">
              <span className="font-medium">Send notification emails</span>
              <ToggleSwitch
                aria-label="Send notification emails"
                checked={data.enabled}
                disabled={toggle.isPending || (!data.enabled && !data.senderConfigured)}
                onCheckedChange={(on) => toggle.mutate(on)}
              />
            </label>
            <p className="text-xs text-muted-foreground">
              Each email has the item&apos;s key and a link, and its title where your organization allows titles by email.
              Never its description or the comment. Members turn it on for themselves on their Profile.
            </p>
          </>
        )}
      </div>
    </SectionCard>
  );
}
