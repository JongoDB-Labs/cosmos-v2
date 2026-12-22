"use client";

import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Mail } from "lucide-react";
import { SectionCard } from "@/components/ui/section-card";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { jsonFetch } from "@/lib/query/json-fetcher";
import { useOrgQueryKey } from "@/lib/query/keys";
import { useOrgMutation } from "@/lib/query/use-org-mutation";
import { notifyError } from "@/lib/errors/notify";

/**
 * For every member, on Profile: which of their notifications in this
 * organization are also emailed to them. Off until they turn it on. Hidden
 * unless an admin turned notification email on, or they still have a type on
 * (then shown as paused, so they can turn it off).
 */

type NotifyType = "assigned" | "mentioned";

interface MyEmailNotify {
  available: boolean;
  email: string;
  eligible: boolean;
  notifyTypes: NotifyType[];
  addressChanged: boolean;
}

const CHOICES: { type: NotifyType; label: string }[] = [
  { type: "assigned", label: "An item is assigned to me" },
  { type: "mentioned", label: "I'm mentioned in a comment" },
];

export function EmailNotificationsSection({ orgId }: { orgId: string }) {
  const url = `/api/v1/orgs/${orgId}/email-notifications/me`;
  const { data, isError } = useQuery({
    queryKey: useOrgQueryKey("email-notify-me"),
    queryFn: () => jsonFetch<MyEmailNotify>(url),
    retry: false,
  });
  const save = useOrgMutation({
    mutationFn: (v: { type: NotifyType; on: boolean; email: string }) =>
      jsonFetch<MyEmailNotify>(url, { method: "PUT", body: JSON.stringify(v) }),
    invalidate: [["email-notify-me"]],
    onSuccess: () => toast.success("Email notifications saved"),
    onError: (e) => notifyError(e, "Couldn't save email notifications."),
  });

  if (data && !data.available && data.notifyTypes.length === 0) return null;
  const chosen = new Set(data?.notifyTypes ?? []);

  return (
    <SectionCard icon={Mail} title="Email notifications" description="Get COSMOS notifications as emails.">
      {isError ? (
        <p className="text-sm text-muted-foreground">Couldn&apos;t load your email notification settings. Reload the page to try again.</p>
      ) : !data ? (
        <p className="text-sm text-muted-foreground" aria-busy="true">
          Loading…
        </p>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          {!data.available ? (
            <p role="status">Paused: your organization turned notification email off. You can still turn yours off.</p>
          ) : !data.eligible ? (
            <p role="status">Your account&apos;s email address ({data.email}) can&apos;t receive notification email.</p>
          ) : data.addressChanged ? (
            <p role="status">Your email address changed. Turn on again to use {data.email}.</p>
          ) : (
            <p role="status">Emails go to {data.email}.</p>
          )}
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 font-medium">Send by email</legend>
            {CHOICES.map((c) => {
              const on = chosen.has(c.type);
              return (
                <label key={c.type} className="flex items-center justify-between gap-3">
                  <span>{c.label}</span>
                  <ToggleSwitch
                    aria-label={`Email: ${c.label}`}
                    checked={on}
                    disabled={save.isPending || (!on && (!data.available || !data.eligible))}
                    onCheckedChange={(v) => save.mutate({ type: c.type, on: v, email: data.email })}
                  />
                </label>
              );
            })}
          </fieldset>
          {chosen.size === 0 && <p className="text-muted-foreground">Both are off, so nothing is emailed.</p>}
          <p className="text-xs text-muted-foreground">
            Each email has the item&apos;s key and a link, and its title where your organization allows. Never its
            description or the comment. Not sent during your quiet hours, and at most 20 an hour.
          </p>
        </div>
      )}
    </SectionCard>
  );
}
